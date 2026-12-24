import { elapsedMs } from "./loggers.js";
import { pause } from "./pause.js";

/**
 * @typedef {object} Trace
 * @property {import("@logtape/logtape").Logger} logger
 * @property {string} target Logged in place of the URL, so each caller decides
 *   how much of the address is safe to record.
 */

/**
 * @typedef {object} RetryPolicy
 * @property {number} [maxRetries]
 * @property {(response: Response) => boolean | Promise<boolean>} [isRetryable]
 *   Must not consume the response's body.
 * @property {number} [longestDelayMs] The longest wait worth making when the
 *   server says how long to wait. If it asks for more, there is no retry.
 * @property {() => Promise<unknown>} [beforeRetry] Awaited after the wait and
 *   before each further attempt, for example to pay for it. It can change the
 *   headers in the options.
 */

/**
 * @typedef {object} Fetcher
 * @property {(url: string, options: RequestInit, trace: Trace) => Promise<Response>} tracedFetch
 *   `fetch` that logs one outbound call: its outcome at debug, or a network
 *   failure at error. Being given up on purpose is not a failure.
 * @property {(url: string, options: RequestInit, trace: Trace, policy?: RetryPolicy) => Promise<Response>} fetchWithBackoff
 *   `tracedFetch` that retries rate limits and server errors. The request's
 *   own `signal` also ends a wait between attempts.
 */

const defaultRetries = 3;
const firstDelayMs = 1000;
/** The longest wait when the server doesn't say how long to wait. */
const longestBackoffMs = 30_000;
/** The longest that a server can ask someone to wait before Sift gives up. */
const defaultLongestDelayMs = 30_000;

/**
 * Whether a status alone says that trying again later could work.
 *
 * @param {Response} response
 */
export const isTransient = (response) =>
  response.status === 429 || response.status >= 500;

/** Milliseconds asked for by a `Retry-After` header, or NaN without a usable one. */
function retryAfterMs(response) {
  const value = response.headers.get("retry-after");
  if (!value?.trim()) return NaN;
  const seconds = Number(value);
  return Number.isNaN(seconds)
    ? Date.parse(value) - Date.now()
    : seconds * 1000;
}

/**
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch] Defaults to the global `fetch`, looked
 *   up on each call.
 * @param {(milliseconds: number, signal?: AbortSignal | null) => Promise<unknown>} [options.sleep]
 * @returns {Fetcher}
 */
export function createFetcher({
  fetch: fetchImplementation = (url, options) => globalThis.fetch(url, options),
  sleep = pause,
} = {}) {
  async function tracedFetch(url, options, { logger, target }) {
    const method = options.method ?? "GET";
    const started = performance.now();
    try {
      const response = await fetchImplementation(url, options);
      logger.debug("{method} {target} {status} in {durationMs} ms", {
        method,
        target,
        status: response.status,
        durationMs: elapsedMs(started),
      });
      return response;
    } catch (error) {
      const level = error.name === "AbortError" ? "debug" : "error";
      logger[level](
        "{method} {target} failed after {durationMs} ms: {reason}",
        {
          method,
          target,
          durationMs: elapsedMs(started),
          reason: error.message,
        },
      );
      throw error;
    }
  }

  /** @type {Fetcher["fetchWithBackoff"]} */
  async function fetchWithBackoff(
    url,
    options,
    trace,
    {
      maxRetries = defaultRetries,
      isRetryable = isTransient,
      longestDelayMs = defaultLongestDelayMs,
      beforeRetry,
    } = {},
  ) {
    for (let attempt = 0; ; attempt++) {
      const response = await tracedFetch(url, options, trace);
      if (attempt >= maxRetries || !(await isRetryable(response)))
        return response;
      const requested = retryAfterMs(response);
      const backoff = (1 + Math.random() / 4) * firstDelayMs * 2 ** attempt;
      const delayMs = Math.round(
        Number.isNaN(requested)
          ? Math.min(longestBackoffMs, backoff)
          : Math.max(0, requested),
      );
      // Asking again any sooner would only be refused again.
      if (delayMs > longestDelayMs) {
        trace.logger.warning(
          "{target} returned {status} and asked for {delayMs} ms, which is too long to wait",
          { target: trace.target, status: response.status, delayMs },
        );
        return response;
      }
      trace.logger.warning(
        "{target} returned {status}; retry {attempt} of {maxRetries} in {delayMs} ms",
        {
          target: trace.target,
          status: response.status,
          attempt: attempt + 1,
          maxRetries,
          delayMs,
        },
      );
      await response.body?.cancel();
      await sleep(delayMs, options.signal);
      options.signal?.throwIfAborted();
      await beforeRetry?.();
    }
  }

  return { tracedFetch, fetchWithBackoff };
}
