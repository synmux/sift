import { isTransient } from "../core/http.js";
import { log } from "../core/loggers.js";
import { createDecider } from "./decision.js";
import { sortingError } from "./problem.js";

/**
 * TypeSafe's first long-term-support model. Pinned, because `jev-latest`
 * moves.
 */
export const jevModel = "jev-1.16.0";
const jevAddress = "https://api.typesafe.ai/v1/systemone";
/** A decision takes well under a second, so this long means trouble. */
const patienceMs = 30_000;
/** How many emails to ask about at once. */
const concurrency = 4;

/** How TypeSafe refuses a request for what it holds: one email. */
const refusedAlone = new Set([400, 413, 415, 422]);
/** How TypeSafe refuses the key itself. */
const keyRefused = new Set([401, 403]);

/**
 * What to report when a request, or reading its answer, throws. Running out of
 * patience means the service is busy. Stopping on purpose is not a failure of
 * sorting, so that is thrown as it is.
 *
 * @param {Error} error
 * @param {AbortSignal} signal The caller's own.
 */
function failureOf(error, signal) {
  signal.throwIfAborted();
  if (error.name === "TimeoutError") return sortingError("jev_busy");
  // How Node's fetch reports every network failure.
  return sortingError(
    error instanceof TypeError ? "jev_offline" : "jev_failed",
  );
}

/**
 * Sends one decision request to TypeSafe with the user's key.
 *
 * @param {Pick<import("../core/http.js").Fetcher, "fetchWithBackoff">} fetcher
 * @param {string} apiKey
 * @returns {import("./decision.js").Send}
 */
const sendWith = (fetcher, apiKey) => async (request, signal) => {
  let response;
  try {
    response = await fetcher.fetchWithBackoff(
      jevAddress,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(request),
        signal: AbortSignal.any([signal, AbortSignal.timeout(patienceMs)]),
        redirect: "error",
      },
      { logger: log.sorting, target: "Jev" },
      { maxRetries: 2 },
    );
  } catch (error) {
    throw failureOf(error, signal);
  }
  if (response.ok)
    return response.json().catch((error) => {
      throw failureOf(error, signal);
    });
  // An error's body can repeat what it was sent, so it is never read.
  await response.body?.cancel().catch(() => {});
  if (refusedAlone.has(response.status)) {
    log.sorting.warning("Jev refused one email: {status}", {
      status: response.status,
    });
    return null;
  }
  if (keyRefused.has(response.status)) throw sortingError("jev_key_refused");
  // `fetchWithBackoff` has already tried again.
  if (isTransient(response)) throw sortingError("jev_busy");
  throw sortingError("jev_failed");
};

/**
 * Sorts mail with TypeSafe's Jev decision model, using the user's own API key,
 * one email per request.
 *
 * @param {{ fetcher: Pick<import("../core/http.js").Fetcher, "fetchWithBackoff"> }} dependencies
 * @returns {import("./sorter.js").Provider}
 */
export function createJev({ fetcher }) {
  return {
    batchSize: 10,
    // Set, so that the sorter never pays to ask about an email again.
    concurrency,
    // The model is pinned here, whatever the settings or environment say.
    async ask(messages, { apiKey, preferences, signal }) {
      if (!apiKey) throw sortingError("jev_key_missing");
      const decide = createDecider({
        send: sendWith(fetcher, apiKey),
        concurrency,
      });
      return decide(messages, { model: jevModel, preferences, signal });
    },
  };
}
