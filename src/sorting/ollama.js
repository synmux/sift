import { log } from "../core/loggers.js";
import {
  answerSchema,
  describeMail,
  instructionsFor,
  readAnswer,
} from "./categories.js";
import { createDecider } from "./decision.js";
import { isSortingError, sortingError } from "./problem.js";

export const ollamaAddress = "http://127.0.0.1:11434";
/** Loading a large model from disk can take minutes. */
const patienceMs = 5 * 60_000;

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
          signal: AbortSignal.any([signal, AbortSignal.timeout(patienceMs)]),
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
    batchSize: 10,
    async ask(messages, { model, preferences, signal }) {
      await requireLocal(model, "completion", signal);
      const request = {
        model,
        stream: false,
        // Thinking takes over ten times as long, for the same answers.
        think: false,
        format: answerSchema(messages.length),
        options: { temperature: 0, num_ctx: 8192, num_predict: 1000 },
        messages: [
          { role: "system", content: instructionsFor(preferences) },
          { role: "user", content: describeMail(messages) },
        ],
      };
      // Together, long emails can exceed the context window. Without an answer,
      // the sorter asks about each alone. One refused alone stops the run, as
      // the fault is then unlikely to be its length.
      const reply = await call(
        "/api/chat",
        signal,
        request,
        messages.length > 1 ? { about: "several emails" } : {},
      );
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
