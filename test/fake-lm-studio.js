// Test support only: as much of LM Studio as its SDK needs, over a real
// WebSocket. It has one model, on this computer, that calls every email bulk.
import { once } from "node:events";
import { WebSocketServer } from "ws";

/** What LM Studio says about its model, loaded or not. */
const describeModel = (modelKey) => ({
  type: "llm",
  modelKey,
  format: "gguf",
  displayName: "Fake",
  publisher: "fake",
  path: modelKey,
  sizeBytes: 1,
  indexedModelIdentifier: modelKey,
  deviceIdentifier: null,
  vision: false,
  trainedForToolUse: false,
  maxContextLength: 131072,
});

const describeLoaded = (modelKey, { contextLength, copies }) => ({
  ...describeModel(modelKey),
  identifier: modelKey,
  instanceReference: `fake-instance-${copies}`,
  ttlMs: 300_000,
  lastUsedTime: null,
  contextLength,
});

const noConfig = { fields: [] };

/** The answer about the emails in a conversation, as the SDK receives it. */
function* answerTo({ history }, modelInfo) {
  const [{ text }] = history.messages.at(-1).content;
  const content = JSON.stringify(
    Object.fromEntries(JSON.parse(text).map(({ number }) => [number, "bulk"])),
  );
  yield {
    type: "fragment",
    fragment: {
      content,
      tokensCount: 5,
      containsDrafted: false,
      reasoningType: "none",
      isStructural: false,
    },
  };
  yield {
    type: "success",
    stats: {
      stopReason: "eosFound",
      promptTokensCount: 300,
      predictedTokensCount: 5,
    },
    modelInfo,
    loadModelConfig: noConfig,
    predictionConfig: noConfig,
  };
}

/**
 * Start a fake LM Studio. Close it when the test ends.
 *
 * @param {string} modelKey
 */
export async function startFakeLmStudio(modelKey) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (
    server.address()
  );
  const lmStudio = {
    address: `ws://127.0.0.1:${port}`,
    /**
     * What it does with emails: answer, never answer, refuse, lose the
     * connection, or quit.
     */
    behaviour: /** @type {"answer" | "hang" | "refuse" | "drop" | "quit"} */ (
      "answer"
    ),
    /**
     * The API token that it asks for, if it does.
     *
     * @type {string | null}
     */
    token: null,
    /**
     * How much context it loaded its model with, or null if it hasn't.
     *
     * @type {number | null}
     */
    contextLength: null,
    /** The longest context that this computer has the memory for. */
    contextInMemory: Infinity,
    /** How many times it has loaded its model. */
    copies: 0,
    /** Who each connection said it was. */
    callers: [],
    /** Every message that the SDK sent, apart from who it is. */
    received: [],
    /** How many connections are open. */
    connections: () => server.clients.size,
    /** Resolves when the SDK next asks for this. */
    async asked(endpoint) {
      for (;;) {
        const [message] = await once(server, "asked");
        if (message.endpoint === endpoint) return message;
      }
    },
    /** Quit. The SDK can't connect again after this. */
    close() {
      for (const socket of server.clients) socket.terminate();
      server.close();
    },
  };

  server.on("connection", (socket) => {
    const send = (message) => socket.send(JSON.stringify(message));
    const channelSend = (channelId, message) =>
      send({ type: "channelSend", channelId, message });
    const loaded = () => describeLoaded(modelKey, lmStudio);
    const results = {
      listDownloadedModels: () => [describeModel(modelKey)],
      getModelInfo: loaded,
      unloadModel: () => {
        lmStudio.contextLength = null;
      },
    };
    const channels = {
      getOrLoad: (channelId, { loadConfigStack }) => {
        if (lmStudio.contextLength === null) {
          const { value } = loadConfigStack.layers
            .flatMap(({ config }) => config.fields)
            .find(({ key }) => key === "llm.load.contextLength");
          if (value > lmStudio.contextInMemory)
            return send({
              type: "channelError",
              channelId,
              error: { title: "Failed to load model." },
            });
          lmStudio.contextLength = value;
          lmStudio.copies++;
        }
        channelSend(channelId, { type: "alreadyLoaded", info: loaded() });
        send({ type: "channelClose", channelId });
      },
      predict: (channelId, asked) => {
        if (lmStudio.behaviour === "hang") return;
        if (lmStudio.behaviour === "drop") return socket.terminate();
        if (lmStudio.behaviour === "quit") return lmStudio.close();
        if (lmStudio.behaviour === "refuse")
          return send({
            type: "channelError",
            channelId,
            error: { title: "Refused" },
          });
        for (const message of answerTo(asked, loaded()))
          channelSend(channelId, message);
        send({ type: "channelClose", channelId });
      },
    };
    // The first message says who is asking, with the two halves of a token.
    socket.once("message", (greeting) => {
      const { clientIdentifier, clientPasskey } = JSON.parse(String(greeting));
      lmStudio.callers.push(clientIdentifier);
      const token = `sk-lm-${clientIdentifier}:${clientPasskey}`;
      if (lmStudio.token && token !== lmStudio.token)
        return send({ success: false, error: "Invalid passkey" });
      send({ success: true });
      socket.on("message", (data) => {
        const message = JSON.parse(String(data));
        lmStudio.received.push(message);
        if (message.type === "rpcCall") {
          const { callId, endpoint } = message;
          // It knows nothing about the length of a conversation.
          if (endpoint in results)
            send({ type: "rpcResult", callId, result: results[endpoint]() });
          else send({ type: "rpcError", callId, error: { title: "Refused" } });
        }
        if (message.type === "channelCreate")
          channels[message.endpoint](
            message.channelId,
            message.creationParameter,
          );
        if (message.message?.type === "cancel")
          send({ type: "channelClose", channelId: message.channelId });
        server.emit("asked", message);
      });
    });
  });
  return lmStudio;
}
