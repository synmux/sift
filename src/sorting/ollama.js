import { log } from "../core/loggers.js";
import { answerSchema, readAnswer } from "./categories.js";
import { createDecider } from "./decision.js";
import { conversationAbout, localChat, roomFor } from "./local-chat.js";
import { isSortingError, sortingError } from "./problem.js";

export const ollamaAddress = "http://127.0.0.1:11434";

/** Ollama adds `:latest` to a name without a tag. */
const fullName = (model) =>
  model.split("/").at(-1)?.includes(":") ? model : `${model}:latest`;

/**
 * How Ollama refuses a request that it cannot take, such as one longer than
 * the model's context window.
 */
const refusals = new Set([400, 413]);

/** What to tell the user when a model cannot do what is asked of it. */
const unfitCodes = /** @type {const} */ ({
  completion: "model_not_chat",
  decision: "model_not_decision",
});

/**
 * What makes Muse Glimmer 1.5 answer at once. Told not to think, Ollama only
 * asks it to think less. But a model that has finished thinking goes on to its
 * answer, so this is a thought for it to have had.
 */
const finishedThought = {
  role: "assistant",
  content: "",
  thinking: "I know the category of each email.",
};

/**
 * Whether a model needs `finishedThought` to stop it thinking. Others that
 * Ollama can't stop, such as gpt-oss, aren't known to understand it, so they
 * think as little as Ollama can make them.
 *
 * @param {any} shown What Ollama says about the model, if it does.
 */
const needsFinishedThought = (shown) =>
  /^glimmer/.test(shown?.renderer) &&
  shown.thinking?.values?.includes(false) === false;

/**
 * What every way of sorting with Ollama needs.
 *
 * @param {{ fetcher: Pick<import("../core/http.js").Fetcher, "tracedFetch"> }} dependencies
 */
export function createOllamaCalls({ fetcher }) {
  /**
   * @param {string} path
   * @param {AbortSignal} signal
   * @param {object} [body] Sent with a POST. Without one, this is a GET.
   * @param {object} [options]
   * @param {string} [options.about] What the request is about, for the logs,
   *   if the run can go on without its answer. If so, a refusal of the request
   *   itself, or a body that isn't JSON, gives null instead of stopping the run.
   */
  async function call(path, signal, body, { about } = {}) {
    try {
      const response = await fetcher.tracedFetch(
        `${ollamaAddress}${path}`,
        {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(localChat.patienceMs),
          ]),
          redirect: "error",
          ...(body && {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        },
        { logger: log.sorting, target: `Ollama ${path}` },
      );
      // An error's body can repeat what it was sent, so it is never read.
      if (!response.ok) await response.body?.cancel().catch(() => {});
      if (about && refusals.has(response.status)) {
        log.sorting.warning("Ollama refused {about}: {status}", {
          about,
          status: response.status,
        });
        return null;
      }
      if (response.status === 404) throw sortingError("model_missing");
      if (!response.ok) throw sortingError("ollama_failed");
      return await response.json().catch((error) => {
        if (!about || !(error instanceof SyntaxError)) throw error;
        log.sorting.warning("Ollama's answer about {about} was unreadable", {
          about,
        });
        return null;
      });
    } catch (error) {
      if (isSortingError(error)) throw error;
      // How Node's fetch reports every network failure.
      throw sortingError(
        error instanceof TypeError ? "ollama_offline" : "ollama_failed",
      );
    }
  }

  /**
   * Ollama can also pass prompts to its cloud, so check before each use.
   *
   * @param {string} model
   * @param {keyof typeof unfitCodes} capability What the model must be able
   *   to do. Older Ollama versions don't say, so their models are trusted.
   * @param {AbortSignal} signal
   */
  async function requireLocal(model, capability, signal) {
    const { models = [] } = await call("/api/tags", signal);
    const installed = models.find(({ name }) => name === fullName(model));
    if (installed?.remote_host || installed?.remote_model)
      throw sortingError("model_remote");
    if (!installed) throw sortingError("model_missing");
    if (
      Array.isArray(installed.capabilities) &&
      !installed.capabilities.includes(capability)
    )
      throw sortingError(unfitCodes[capability]);
  }

  return { call, requireLocal };
}

/**
 * Sorts mail with a language model that Ollama runs on this computer.
 *
 * @param {{ fetcher: Pick<import("../core/http.js").Fetcher, "tracedFetch"> }} dependencies
 * @returns {import("./sorter.js").Provider}
 */
export function createOllamaChat({ fetcher }) {
  const { call, requireLocal } = createOllamaCalls({ fetcher });
  return {
    batchSize: localChat.batchSize,
    async ask(messages, { model, preferences, thinking, signal }) {
      await requireLocal(model, "completion", signal);
      const shown =
        !thinking &&
        (await call(
          "/api/show",
          signal,
          { model },
          { about: "a question about the model" },
        ));
      const { contextLength, maxAnswerTokens } = roomFor(thinking);
      const request = {
        model,
        stream: false,
        // Ollama refuses to make a model think that can't. Those that can do so
        // unless told not to.
        ...(!thinking && { think: false }),
        format: answerSchema(messages.length),
        options: {
          temperature: localChat.temperature,
          num_ctx: contextLength,
          num_predict: maxAnswerTokens,
        },
        messages: [
          ...conversationAbout(messages, preferences),
          ...(needsFinishedThought(shown) ? [finishedThought] : []),
        ],
      };
      // Together, long emails can exceed the context window. Without an answer,
      // the sorter asks about each alone, and gives up if none gets one.
      const reply = await call("/api/chat", signal, request, {
        about: messages.length > 1 ? "several emails" : "one email",
      });
      return readAnswer(reply?.message?.content ?? "", messages.length);
    },
  };
}

/**
 * Sorts mail with a decision model that Ollama runs on this computer, one
 * email per request.
 *
 * @param {{ fetcher: Pick<import("../core/http.js").Fetcher, "tracedFetch"> }} dependencies
 * @returns {import("./sorter.js").Provider}
 */
export function createOllamaDecision({ fetcher }) {
  const { call, requireLocal } = createOllamaCalls({ fetcher });
  // Ollama answers one request at a time anyway.
  const concurrency = 1;
  const decide = createDecider({
    send: (request, signal) =>
      call("/v1/systemone", signal, request, { about: "one email" }),
    concurrency,
  });
  return {
    batchSize: 10,
    concurrency,
    async ask(messages, { model, preferences, signal }) {
      await requireLocal(model, "decision", signal);
      return decide(messages, { model, preferences, signal });
    },
  };
}
