import { setTimeout as delay } from "node:timers/promises";

/**
 * Wait. Aborting `signal` ends the wait at once, and rejects with the signal's
 * own reason, as `fetch` does.
 *
 * @param {number} milliseconds
 * @param {AbortSignal | null} [signal]
 * @returns {Promise<void>}
 */
export async function pause(milliseconds, signal) {
  try {
    await delay(milliseconds, undefined, { signal: signal ?? undefined });
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

/**
 * Wait for `work`, or until `signal` aborts. Then this rejects with the
 * signal's own reason, though the work itself carries on.
 *
 * @template Result
 * @param {Promise<Result>} work
 * @param {AbortSignal | null} [signal]
 * @returns {Promise<Result>}
 */
export async function unlessAborted(work, signal) {
  if (!signal) return work;
  /** @type {PromiseWithResolvers<never>} */
  const { promise: aborted, reject } = Promise.withResolvers();
  const giveUp = () => reject(signal.reason);
  if (signal.aborted) giveUp();
  else signal.addEventListener("abort", giveUp, { once: true });
  try {
    return await Promise.race([aborted, work]);
  } finally {
    signal.removeEventListener("abort", giveUp);
  }
}
