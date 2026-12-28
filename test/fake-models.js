// Test support only: Ollama, LM Studio, the Claude API and TypeSafe, in memory.
import { isLmStudioToken, lmStudioPorts } from "../src/sorting/lm-studio.js";
import { defaultSettings } from "../src/sorting/settings.js";

const json = (data, status = 200) => Response.json(data, { status });

/** The category for an email, by a word in its subject. */
const bySubject = (subject) =>
  /tea|coffee|urgent/i.test(subject) ? "important" : "bulk";

/** The emails in a conversation, whatever follows them. */
const emailsIn = (conversation) =>
  JSON.parse(conversation.findLast(({ role }) => role === "user").content);

/** One question's answer. */
const answer = (choice) => ({
  type: "choice",
  choice,
  probabilities: { [choice]: 0.9 },
  confidence: 0.88,
});

/**
 * A decision, in the shape Ollama and TypeSafe both answer with.
 *
 * @param {string} model
 * @param {string} choice
 * @param {string} [ruling] The answer about the reader's rules, if any.
 */
const decision = (model, choice, ruling) => ({
  model,
  answers: {
    category: answer(choice),
    ...(ruling && { byRules: answer(ruling) }),
  },
  usage: { input_tokens: 300, output_tokens: 0 },
});

/** Models that sort by a word in the subject, or as `answer` says. */
export function createFakeModels() {
  const models = {
    /** Whether Ollama is running. */
    ollama: false,
    installed: [
      { name: defaultSettings.ollamaChatModel, capabilities: ["completion"] },
      { name: defaultSettings.ollamaDecisionModel, capabilities: ["decision"] },
    ],
    /**
     * What Ollama says about a language model's thinking, as `/api/show` words
     * it. Nothing for a model that doesn't think.
     *
     * @type {{ renderer?: string, thinking?: { values: (string | boolean)[], default: string } }}
     */
    shown: {},
    /** The status Ollama answers with when asked about a model. */
    showStatus: 200,
    /** The status Ollama answers a decision request with. */
    decisionStatus: 200,
    /**
     * The status for a decision request about one email.
     *
     * @type {(state: { subject: string }) => number}
     */
    decisionStatusOf: () => models.decisionStatus,
    /**
     * The status for a request to Ollama's language model about some emails.
     *
     * @type {(emails: { subject: string }[]) => number}
     */
    chatStatusOf: () => 200,
    /** Whether LM Studio is open. */
    lmStudio: false,
    /** The port that LM Studio listens on. */
    lmStudioPort: lmStudioPorts[0],
    /**
     * What LM Studio lists: the models on this computer, and those that LM Link
     * reaches on the user's other devices.
     *
     * @type {{ type: string, modelKey: string, variants?: string[], deviceIdentifier: string | null, maxContextLength: number }[]}
     */
    downloaded: [
      {
        type: "llm",
        modelKey: defaultSettings.lmStudioChatModel,
        variants: [`${defaultSettings.lmStudioChatModel}@q4_0`],
        deviceIdentifier: null,
        maxContextLength: 131072,
      },
    ],
    /**
     * The model that LM Studio has in memory, if it has one. It stays there as
     * it is, whatever the next request for it says. One that the user loaded
     * has a `ttlMs` of null, as it stays until they eject it.
     *
     * @type {{ contextLength: number, ttlMs: number | null, instanceReference?: string } | null}
     */
    loaded: null,
    /** The longest context that this computer has the memory for. */
    contextInMemory: Infinity,
    /** How many times LM Studio was told to unload a model. */
    unloads: 0,
    /**
     * What LM Studio calls the kind of model it loads, if it says.
     *
     * @type {string | undefined}
     */
    architecture: "gemma4",
    /**
     * Where LM Studio loads a model, whatever it was asked.
     *
     * @type {string | null}
     */
    loadedOn: null,
    /** Every request to LM Studio for a model. */
    loads: [],
    /** How many connections to LM Studio nobody has closed. */
    lmStudioConnections: 0,
    /**
     * The API token that LM Studio asks for, if it does.
     *
     * @type {string | null}
     */
    lmStudioToken: null,
    /** The token of each connection to LM Studio, or undefined for none. */
    lmStudioTokens: [],
    /** Which app answers: `lmstudio`, `daemon` or `bionic`. */
    lmStudioApp: "lmstudio",
    /**
     * How LM Studio fails at a conversation about some emails, if it does.
     *
     * @type {(emails: { subject: string }[]) => Error | null}
     */
    lmStudioErrorOf: () => null,
    /**
     * How many tokens a conversation has. LM Studio refuses more than it loaded
     * the model with room for.
     *
     * @type {(emails: { subject: string }[]) => number}
     */
    tokensOf: () => 300,
    /** Whether LM Studio takes the whole of an answer for thinking. */
    answersAsThinking: false,
    /** The status Claude answers with. */
    claudeStatus: 200,
    claudeError: "refused",
    stopReason: "end_turn",
    /** Whether TypeSafe can be reached. */
    typesafe: true,
    /** The status TypeSafe answers with. */
    jevStatus: 200,
    /** What TypeSafe says when it refuses. Its real errors can echo input. */
    jevError: "refused",
    /**
     * When set, TypeSafe holds each request until this settles, then answers
     * even if the request was aborted meanwhile, as an answer can cross an
     * abort on the way.
     *
     * @type {Promise<void> | null}
     */
    hold: null,
    /** Every prompt received so far. */
    prompts: [],
    /** @type {((emails: any[]) => string | Promise<string>) | null} */
    answer: null,
    /**
     * The choice of a decision model about one email.
     *
     * @type {(state: { subject: string }) => string}
     */
    decide: ({ subject }) => bySubject(subject),
    /**
     * When set, a decision model answers the question about the reader's rules
     * too, if asked one.
     *
     * @type {((state: { subject: string }) => string) | null}
     */
    ruling: null,
    /** A decision model's response to one request. */
    decided: (body) =>
      decision(
        body.model,
        models.decide(body.state),
        body.questions.byRules && models.ruling?.(body.state),
      ),

    /** Whether this address belongs to one of them. */
    owns: (address) =>
      [
        "http://127.0.0.1:11434",
        "http://localhost:11434",
        "https://api.anthropic.com",
        "https://api.typesafe.ai",
        ...lmStudioPorts.map((port) => `http://127.0.0.1:${port}`),
      ].includes(new URL(address).origin),

    reply(body) {
      const emails = emailsIn(body.messages);
      if (models.answer) return models.answer(emails);
      return JSON.stringify(
        Object.fromEntries(
          emails.map(({ number, subject }) => [number, bySubject(subject)]),
        ),
      );
    },

    async fetch(address, options = {}) {
      options.signal?.throwIfAborted();
      const url = new URL(address);
      if (url.hostname === "api.typesafe.ai")
        return models.typesafeFetch(url, options);
      if (lmStudioPorts.includes(Number(url.port))) {
        if (!models.lmStudio || Number(url.port) !== models.lmStudioPort)
          throw new TypeError("fetch failed");
        return url.pathname === "/lms-status"
          ? json({ package: models.lmStudioApp, version: "0.4.31" })
          : json({ error: "Unexpected endpoint" });
      }
      if (url.hostname !== "api.anthropic.com") {
        if (!models.ollama) throw new TypeError("fetch failed");
        if (url.pathname === "/api/tags")
          return json({ models: models.installed });
        const body = JSON.parse(options.body);
        if (url.pathname === "/api/show")
          return json(models.shown, models.showStatus);
        if (url.pathname === "/v1/systemone") {
          models.prompts.push({ to: "ollama-decision", body });
          const status = models.decisionStatusOf(body.state);
          if (status !== 200) return json({ error: "refused" }, status);
          return json(models.decided(body));
        }
        models.prompts.push({ to: "ollama", body });
        const status = models.chatStatusOf(emailsIn(body.messages));
        if (status !== 200) return json({ error: "refused" }, status);
        return json({ message: { content: await models.reply(body) } });
      }
      const body = JSON.parse(options.body);
      models.prompts.push({
        to: "claude",
        body,
        headers: Object.fromEntries(new Headers(options.headers)),
      });
      if (models.claudeStatus !== 200)
        return json(
          {
            type: "error",
            error: { type: "error", message: models.claudeError },
          },
          models.claudeStatus,
        );
      return json({
        type: "message",
        role: "assistant",
        stop_reason: models.stopReason,
        content: [{ type: "text", text: await models.reply(body) }],
      });
    },

    /**
     * What LM Studio's SDK does, as far as Sift uses it.
     *
     * @param {string} address
     * @param {string} [apiToken]
     * @returns {import("../src/sorting/lm-studio.js").Connection}
     */
    connectToLmStudio(address, apiToken) {
      if (apiToken !== undefined && !isLmStudioToken(apiToken))
        throw new Error("Not a valid LM Studio API token");
      models.lmStudioConnections++;
      models.lmStudioTokens.push(apiToken);
      return {
        system: {
          async listDownloadedModels() {
            // As SDK 2.1.0 words it, but for the token.
            if (models.lmStudioToken && apiToken !== models.lmStudioToken)
              throw new Error(`Failed to authenticate: not ${apiToken}`);
            return models.downloaded;
          },
        },
        llm: {
          async model(modelKey, options) {
            models.loads.push({ address, modelKey, options });
            const { contextLength } = options.config;
            const { maxContextLength } = models.downloaded.find(
              ({ deviceIdentifier }) => deviceIdentifier === null,
            );
            // As LM Studio 0.4.32 does.
            if (
              !models.loaded &&
              contextLength > Math.min(maxContextLength, models.contextInMemory)
            )
              throw new Error("Failed to load model.");
            models.loaded ??= {
              contextLength,
              ttlMs: options.ttl * 1000,
              instanceReference: `copy-${models.loads.length}`,
            };
            return models.loadedModel(modelKey, {
              ...models.loaded,
              maxContextLength,
            });
          },
        },
        async [Symbol.asyncDispose]() {
          models.lmStudioConnections--;
        },
      };
    },

    /**
     * @param {string} modelKey
     * @param {{ contextLength: number, maxContextLength: number, ttlMs: number | null, instanceReference?: string }} copy
     * @returns {any} A model that LM Studio has loaded.
     */
    loadedModel(modelKey, copy) {
      const { contextLength } = copy;
      const answerTokens = 50;
      return {
        getModelInfo: async () => ({
          deviceIdentifier: models.loadedOn,
          architecture: models.architecture,
          ...copy,
        }),
        async unload() {
          models.unloads++;
          models.loaded = null;
        },
        getContextLength: async () => contextLength,
        applyPromptTemplate: async (conversation) =>
          JSON.stringify(emailsIn(conversation)),
        countTokens: async (prompt) => models.tokensOf(JSON.parse(prompt)),
        async respond(messages, { signal, ...options }) {
          const body = { model: modelKey, messages, ...options };
          models.prompts.push({ to: "lm-studio", body });
          const emails = emailsIn(messages);
          const failure = models.lmStudioErrorOf(emails);
          if (failure) throw failure;
          const tokens = models.tokensOf(emails);
          if (tokens > contextLength)
            throw new Error(
              `The input has ${tokens} tokens: ${messages[0].content}`,
            );
          const answered = await models.reply(body);
          const isCut = contextLength - tokens < answerTokens;
          // The SDK doesn't throw when a request is aborted.
          const content = signal.aborted
            ? ""
            : answered.slice(0, isCut ? 5 : undefined);
          const stopReason = isCut ? "contextLengthReached" : "eosFound";
          return {
            content,
            nonReasoningContent: models.answersAsThinking ? "" : content,
            reasoningContent: models.answersAsThinking ? content : "",
            stats: {
              stopReason: signal.aborted ? "userStopped" : stopReason,
              promptTokensCount: tokens,
              predictedTokensCount: answerTokens,
            },
          };
        },
      };
    },

    /**
     * TypeSafe's decision endpoint.
     *
     * @param {URL} url
     * @param {RequestInit} options
     */
    async typesafeFetch(url, options) {
      if (!models.typesafe) throw new TypeError("fetch failed");
      if (url.pathname !== "/v1/systemone" || options.method !== "POST")
        return json({ detail: "Not Found" }, 404);
      const body = JSON.parse(String(options.body));
      models.prompts.push({
        to: "jev",
        body,
        headers: Object.fromEntries(new Headers(options.headers)),
        signal: options.signal,
      });
      if (models.hold) await models.hold;
      if (models.jevStatus !== 200)
        return json({ detail: { message: models.jevError } }, models.jevStatus);
      return json(models.decided(body));
    },
  };
  return models;
}
