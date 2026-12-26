import { randomUUID } from "node:crypto";
import { LMStudioClient } from "@lmstudio/sdk";
import { elapsedMs, log } from "../core/loggers.js";
import { answerSchema, readAnswer } from "./categories.js";
import { conversationAbout, localChat } from "./local-chat.js";
import { isSortingError, sortingError } from "./problem.js";

/**
 * Where LM Studio listens for programs that use its SDK, on this computer only.
 * These are the ports that the SDK tries itself. The server that people turn on
 * in LM Studio has another, 1234 unless they change it, and Sift doesn't need
 * it.
 */
export const lmStudioPorts = [41343, 52993, 16141, 39414, 22931];

/**
 * What LM Studio calls itself, with a window and without one. LM Studio Bionic
 * is another app that answers in the same way, but its models can be in the
 * cloud, so Sift never uses it.
 */
const localApps = ["lmstudio", "daemon"];
/** Whatever has the port would answer at once if it were LM Studio. */
const statusPatienceMs = 2000;
/** As long as Ollama keeps a model that nobody uses. */
const idleSeconds = 5 * 60;

/**
 * LM Studio's count of a prompt can differ from the engine's own. This is more
 * than the difference has been, which was one or two tokens, either way.
 */
const countingError = 10;

/**
 * How the SDK's only sign begins that LM Studio wants an API token, or another
 * one.
 */
const refusedToken = /^Failed to authenticate/;

/**
 * Whether a token has the shape of LM Studio's. The SDK throws at any other as
 * soon as it is given one.
 *
 * @param {unknown} token
 */
export const isLmStudioToken = (token) =>
  typeof token === "string" &&
  /^sk-lm-[a-zA-Z0-9]{8}:[a-zA-Z0-9]{20}$/.test(token);

/**
 * The SDK's messages can list the models that are installed, or repeat what
 * the model said, so none of them may reach the logs.
 */
const silent = { info() {}, warn() {}, error() {}, debug() {} };

/**
 * Connect to LM Studio. Always with an address: when the SDK has to find LM
 * Studio itself and can't, it leaves rejections unhandled, and those stop Sift.
 *
 * @param {string} address
 * @param {string} [apiToken] Only for people who made LM Studio ask for one.
 */
export const connectToLmStudio = (address, apiToken) =>
  new LMStudioClient({
    baseUrl: address,
    logger: silent,
    // Left to itself, the SDK would take a token from `LM_API_TOKEN` in the
    // environment, which the user never gave to Sift. It throws if that has
    // the wrong shape. So be a guest, as it would be without one.
    ...(apiToken
      ? { apiToken }
      : {
          clientIdentifier: `guest:${randomUUID()}`,
          clientPasskey: randomUUID(),
        }),
  });

/**
 * What Sift needs of the SDK, so that tests can stand in for it.
 *
 * @typedef {object} Connection
 * @property {{ listDownloadedModels: () => Promise<DownloadedModel[]> }} system
 * @property {{ model: (key: string, options: object) => Promise<LoadedModel> }} llm
 * @property {() => Promise<void>} [Symbol.asyncDispose]
 */

/**
 * @typedef {object} DownloadedModel
 * @property {string} type `llm`, `embedding` or `decision`.
 * @property {string} modelKey
 * @property {string[]} [variants] The keys of its variants, such as other
 *   quantisations.
 * @property {string | null} deviceIdentifier Null for a model on this computer.
 *   LM Link also lists those on the user's other devices.
 */

/** @typedef {Pick<import("@lmstudio/sdk").LLM, "getModelInfo" | "respond" | "applyPromptTemplate" | "countTokens" | "getContextLength">} LoadedModel */

/**
 * @typedef {object} Usage What one answer took.
 * @property {string} model
 * @property {number} emails
 * @property {number} milliseconds
 * @property {number} input In tokens.
 * @property {number} output In tokens.
 */

/**
 * Make one request of the SDK, and stop waiting for it as soon as the signal is
 * aborted. The SDK would wait until LM Studio answers, if it ever does.
 *
 * The request gets a signal of its own, which nothing aborts once it has ended.
 * The SDK goes on listening to a signal after that. If it is aborted when the
 * connection has closed, the SDK throws where nobody can catch it, and that
 * stops Sift.
 *
 * @template Value
 * @param {(signal: AbortSignal) => PromiseLike<Value>} start
 * @param {AbortSignal} signal
 * @returns {Promise<Value>}
 */
async function request(start, signal) {
  signal.throwIfAborted();
  const own = new AbortController();
  const { promise: aborted, reject } = Promise.withResolvers();
  const stop = () => {
    own.abort(signal.reason);
    reject(signal.reason);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([start(own.signal), aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Sorts mail with a language model that LM Studio runs on this computer.
 *
 * This uses LM Studio's SDK, not its HTTP API. With LM Link, LM Studio passes
 * HTTP requests on to the user's other devices, prefers one of those if they
 * chose one, and never says so. It also lets any loaded model answer for one
 * that isn't. Only the SDK can hold a request to one model on this computer.
 *
 * @param {object} dependencies
 * @param {Pick<import("../core/http.js").Fetcher, "tracedFetch">} dependencies.fetcher
 * @param {(address: string, apiToken?: string) => Connection} [dependencies.connect]
 * @param {(usage: Usage) => void} [dependencies.onAnswer] Told what each answer
 *   took, for scoring. The number of tokens says how long the user's
 *   preferences are, so it must not be logged.
 * @returns {import("./sorter.js").Provider}
 */
export function createLmStudioChat({
  fetcher,
  connect = connectToLmStudio,
  onAnswer = () => {},
}) {
  /**
   * Whether LM Studio is what listens on a port of this computer.
   *
   * @param {number} port
   * @param {AbortSignal} signal
   */
  async function isLmStudio(port, signal) {
    try {
      const response = await fetcher.tracedFetch(
        `http://127.0.0.1:${port}/lms-status`,
        {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(statusPatienceMs),
          ]),
          redirect: "error",
        },
        { logger: log.sorting, target: "LM Studio /lms-status" },
      );
      const status = await response.json();
      return localApps.includes(status?.package);
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  /** @param {AbortSignal} signal */
  async function findAddress(signal) {
    for (const port of lmStudioPorts)
      if (await isLmStudio(port, signal)) return `ws://127.0.0.1:${port}`;
    throw sortingError("lm_studio_offline");
  }

  /**
   * The model, loaded on this computer. If it already is, for whatever reason,
   * it is used as it stands, as a second copy could fill the memory.
   *
   * @param {Connection} connection
   * @param {string} name
   * @param {AbortSignal} signal
   */
  async function loadHere({ system, llm }, name, signal) {
    const downloaded = await request(
      () => system.listDownloadedModels(),
      signal,
    );
    const named = downloaded.filter(
      ({ modelKey, variants }) => modelKey === name || variants?.includes(name),
    );
    if (!named.length) throw sortingError("lm_studio_model_missing");
    const here = named.filter(
      ({ deviceIdentifier }) => deviceIdentifier === null,
    );
    if (!here.length) throw sortingError("lm_studio_model_remote");
    if (!here.some(({ type }) => type === "llm"))
      throw sortingError("lm_studio_model_not_chat");
    const loaded = await request(
      (ownSignal) =>
        llm.model(name, {
          // Only on this computer. Without this, a device on LM Link can win.
          deviceIdentifier: null,
          ttl: idleSeconds,
          config: { contextLength: localChat.contextLength },
          verbose: false,
          signal: ownSignal,
        }),
      signal,
    );
    // LM Studio should have refused. Mail must not depend on that.
    const { deviceIdentifier } = await request(
      () => loaded.getModelInfo(),
      signal,
    );
    if (deviceIdentifier !== null) throw sortingError("lm_studio_model_remote");
    return loaded;
  }

  /**
   * Whether the model refused a conversation for its length. The error says so
   * only in words, which differ between the engines inside LM Studio.
   *
   * @param {LoadedModel} loaded
   * @param {ReturnType<typeof conversationAbout>} conversation
   */
  async function isTooLong(loaded, conversation) {
    const prompt = await loaded.applyPromptTemplate(conversation);
    const tokens = (await loaded.countTokens(prompt)) + countingError;
    return tokens >= (await loaded.getContextLength());
  }

  /**
   * The model's answer, or null if the emails are too long for it.
   *
   * @param {LoadedModel} loaded
   * @param {import("../core/mail.js").Message[]} messages
   * @param {import("./sorter.js").AskOptions} options
   */
  async function answerFrom(loaded, messages, { model, preferences, signal }) {
    const conversation = conversationAbout(messages, preferences);
    const noteTooLong = () =>
      log.sorting.warning("LM Studio refused {about}: too long", {
        about: messages.length > 1 ? "several emails" : "one email",
      });
    const started = performance.now();
    let result;
    try {
      result = await request(
        (ownSignal) =>
          loaded.respond(conversation, {
            structured: {
              type: "json",
              jsonSchema: answerSchema(messages.length),
            },
            temperature: localChat.temperature,
            maxTokens: localChat.maxAnswerTokens,
            // The other policies would drop emails from the middle.
            contextOverflowPolicy: "stopAtLimit",
            // Thinking takes many times as long, for the same answers.
            enableThinking: false,
            signal: ownSignal,
          }),
        signal,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (!(await request(() => isTooLong(loaded, conversation), signal)))
        throw error;
      noteTooLong();
      return null;
    }
    const milliseconds = elapsedMs(started);
    log.sorting.debug("LM Studio answered in {durationMs} ms", {
      durationMs: milliseconds,
    });
    onAnswer({
      model,
      emails: messages.length,
      milliseconds,
      input: result.stats.promptTokensCount ?? 0,
      output: result.stats.predictedTokensCount ?? 0,
    });
    // The emails fitted, but left too little room for a whole answer.
    if (result.stats.stopReason === "contextLengthReached") {
      noteTooLong();
      return null;
    }
    // LM Studio can take an answer without any thinking for the thinking.
    return result.nonReasoningContent || result.content;
  }

  return {
    batchSize: localChat.batchSize,
    async ask(messages, options) {
      const signal = AbortSignal.any([
        options.signal,
        AbortSignal.timeout(localChat.patienceMs),
      ]);
      /** @type {Connection | undefined} */
      let connection;
      let step = "connecting";
      try {
        connection = connect(await findAddress(signal), options.apiKey);
        step = "loading the model";
        const loaded = await loadHere(connection, options.model, signal);
        step = "sorting";
        const answer = await answerFrom(loaded, messages, {
          ...options,
          signal,
        });
        return readAnswer(answer ?? "", messages.length);
      } catch (error) {
        options.signal.throwIfAborted();
        if (isSortingError(error)) throw error;
        if (refusedToken.test(error.message))
          throw sortingError(
            options.apiKey ? "lm_studio_token_refused" : "lm_studio_locked",
          );
        // Not the message, for the reason that the SDK's own logger is silent.
        log.sorting.error("LM Studio failed while {step}", { step });
        throw sortingError("lm_studio_failed");
      } finally {
        // Waits for requests that LM Studio may never answer, so don't.
        connection?.[Symbol.asyncDispose]?.().catch(() => {});
      }
    },
  };
}
