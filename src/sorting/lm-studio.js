import { randomUUID } from "node:crypto";
import { LMStudioClient } from "@lmstudio/sdk";
import { elapsedMs, log } from "../core/loggers.js";
import { answerSchema, readAnswer } from "./categories.js";
import { conversationAbout, localChat, roomFor } from "./local-chat.js";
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
/**
 * As long as Ollama keeps a model that nobody uses. LM Studio says how long it
 * keeps each model that it has loaded, so this also shows which Sift loaded.
 */
const idleSeconds = 5 * 60;

/**
 * LM Studio's count of a prompt can differ from the engine's own. This is more
 * than the difference has been, which was one or two tokens, either way.
 */
const countingError = 10;

/**
 * What LM Studio calls the kind of model that gpt-oss is, whichever format it
 * is in. These models sort worse, or give no answer at all, if they have no
 * room to think.
 */
const mustThink = /^gpt[-_]oss$/;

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
 * @property {number} [maxContextLength] The most context that it can be given.
 *   LM Studio always says so of a language model.
 */

/** @typedef {Pick<import("@lmstudio/sdk").LLM, "unload" | "getModelInfo" | "respond" | "applyPromptTemplate" | "countTokens" | "getContextLength">} LoadedModel */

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
   * The copy of each model, by LM Studio's name for the copy, that got less
   * room to think than Sift asked for, as LM Studio couldn't load it with more.
   * Loading it again for every batch would fail each time. LM Studio unloads it
   * once nobody uses it, and Sift asks for all the room again after that.
   *
   * @type {Map<string, string>}
   */
  const crampedCopies = new Map();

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
   * it is used as it stands, as a second copy could fill the memory. The
   * exception is one that Sift loaded before the user let it think. It has too
   * little room for that, so it is loaded again. One that the user loaded isn't
   * Sift's to unload.
   *
   * There may not be enough memory for the room to think. A model still sorts
   * well with less, so it then gets as much as one that doesn't think.
   *
   * @param {Connection} connection
   * @param {import("./sorter.js").AskOptions} options
   * @returns {Promise<{ loaded: LoadedModel, architecture?: string }>}
   */
  async function loadHere({ system, llm }, { model: name, thinking, signal }) {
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
    const chat = here.find(({ type }) => type === "llm");
    if (!chat) throw sortingError("lm_studio_model_not_chat");
    // LM Studio refuses to load a model with more than it can have.
    const contextLength = Math.min(
      roomFor(thinking).contextLength,
      chat.maxContextLength ?? Infinity,
    );
    const leastContext = roomFor(false).contextLength;
    /** @param {number} context In tokens. */
    const loadWith = (context) =>
      request(
        (ownSignal) =>
          llm.model(name, {
            // Only on this computer. Without this, a device on LM Link can win.
            deviceIdentifier: null,
            ttl: idleSeconds,
            config: { contextLength: context },
            verbose: false,
            signal: ownSignal,
          }),
        signal,
      );
    const load = async () => {
      let isCramped = false;
      const loaded = await loadWith(contextLength).catch((error) => {
        if (contextLength <= leastContext) throw error;
        isCramped = true;
        return loadWith(leastContext);
      });
      const info = await request(() => loaded.getModelInfo(), signal);
      // LM Studio should have refused. Mail must not depend on that.
      if (info.deviceIdentifier !== null)
        throw sortingError("lm_studio_model_remote");
      if (isCramped) {
        log.sorting.warning(
          "LM Studio couldn't load the model with room to think, so it got less",
        );
        crampedCopies.set(name, info.instanceReference);
      }
      return {
        loaded,
        architecture: info.architecture,
        isTooSmall:
          thinking &&
          info.contextLength < contextLength &&
          info.ttlMs === idleSeconds * 1000 &&
          info.instanceReference !== crampedCopies.get(name),
      };
    };
    const copy = await load();
    if (!copy.isTooSmall) return copy;
    log.sorting.debug("Loading the model again, with room to think");
    await request(() => copy.loaded.unload(), signal);
    return load();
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
   * @param {Awaited<ReturnType<typeof loadHere>>} here
   * @param {import("../core/mail.js").Message[]} messages
   * @param {import("./sorter.js").AskOptions} options
   */
  async function answerFrom(
    { loaded, architecture = "" },
    messages,
    { model, preferences, thinking, signal },
  ) {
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
            maxTokens: roomFor(thinking).maxAnswerTokens,
            // The other policies would drop emails from the middle.
            contextOverflowPolicy: "stopAtLimit",
            enableThinking: thinking,
            // Some models, such as Muse Glimmer 1.5, think whatever they are
            // told, unless they have no tokens to do it with.
            ...(!thinking &&
              !mustThink.test(architecture) && { reasoningBudget: 0 }),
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
      const patiently = { ...options, signal };
      /** @type {Connection | undefined} */
      let connection;
      let step = "connecting";
      try {
        connection = connect(await findAddress(signal), options.apiKey);
        step = "loading the model";
        const here = await loadHere(connection, patiently);
        step = "sorting";
        const answer = await answerFrom(here, messages, patiently);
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
