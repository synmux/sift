import { isTransient } from "./http.js";
import { log } from "./loggers.js";
import { costOf } from "./quota.js";

/**
 * @typedef {object} GmailAuth
 * @property {() => Promise<string>} accessToken
 * @property {(token: string) => void} invalidate Forget `token` if it is
 *   still the current one, so the next `accessToken()` fetches another.
 */

/**
 * @typedef {object} GmailRequestOptions
 * @property {string} [method]
 * @property {string} [body]
 * @property {boolean} [background] Nobody is waiting for this one: it yields
 *   quota to other calls and retries for longer.
 * @property {AbortSignal} [signal] Abandons the call, whether it is waiting for
 *   quota, on its way, or about to be tried again.
 */

const baseUrl = "https://gmail.googleapis.com/gmail/v1/users/me/";
const rateLimitReasons = ["rateLimitExceeded", "userRateLimitExceeded"];
/** Six doubling waits add up to a minute, the length of Gmail's window. */
const backgroundRetries = 6;
/** The longest that a background call waits when Gmail names a time. */
const longestBackgroundDelayMs = 300_000;

/** Gmail refused a request. `reason` is its machine-readable explanation. */
export class GmailError extends Error {
  /**
   * @param {number} status
   * @param {string} [reason]
   */
  constructor(status, reason) {
    super(`Gmail request failed (${status})`);
    this.name = "GmailError";
    this.gmailStatus = status;
    this.reason = reason;
  }
}

/** Gmail's reason for an error response, leaving the body unread. */
async function reasonFor(response) {
  const data = await response
    .clone()
    .json()
    .catch(() => null);
  const error = data?.error;
  return (
    error?.details?.find((detail) => detail.reason)?.reason ??
    error?.errors?.[0]?.reason
  );
}

const isRetryable = async (response) =>
  isTransient(response) ||
  (response.status === 403 &&
    rateLimitReasons.includes(await reasonFor(response)));

/**
 * Authenticated access to the Gmail REST API for one account.
 *
 * @param {object} dependencies
 * @param {GmailAuth} dependencies.auth
 * @param {import("./http.js").Fetcher} dependencies.fetcher
 * @param {ReturnType<typeof import("./quota.js").createQuota>} dependencies.quota
 */
export function createGmailClient({ auth, fetcher, quota }) {
  /**
   * @param {string} path Relative to `users/me/`.
   * @param {GmailRequestOptions} [options]
   * @param {boolean} [retry] Retry once with a new token after a 401.
   * @returns {Promise<any>}
   */
  async function request(
    path,
    { method = "GET", body, background = false, signal } = {},
    retry = true,
  ) {
    const cost = costOf(method, path);
    const headers = { Authorization: "", "Content-Type": "application/json" };
    let usedToken = "";
    const pay = () => quota.spend(cost, { background, signal });
    /** Before each attempt, as Google counts them all. */
    const prepare = async () => {
      signal?.throwIfAborted();
      // Renewed before paying. If that took a minute, the quota would count the
      // call as over before Google had even seen it. Aborting doesn't end this
      // wait: when Google ends the session, closing the mailbox aborts its
      // calls, and that must not hide the reason, which the renewal gives.
      const token = await auth.accessToken();
      const countFromNow = await pay();
      signal?.throwIfAborted();
      // The same one, unless the wait outlasted it. Then the call was held up
      // again after paying, while the token was renewed.
      usedToken = await auth.accessToken();
      if (usedToken !== token) await countFromNow();
      headers.Authorization = `Bearer ${usedToken}`;
    };
    await prepare();
    const target = path.split("?")[0];
    /** @type {[string, RequestInit, import("./http.js").Trace]} */
    const call = [
      `${baseUrl}${path}`,
      {
        method,
        body,
        signal,
        headers,
      },
      { logger: log.gmail, target },
    ];
    // Reads and label changes are safe to repeat; sends and creations are not.
    const response =
      method === "GET" || path === "messages/batchModify"
        ? await fetcher.fetchWithBackoff(...call, {
            isRetryable,
            beforeRetry: prepare,
            ...(background && {
              maxRetries: backgroundRetries,
              longestDelayMs: longestBackgroundDelayMs,
            }),
          })
        : await fetcher.tracedFetch(...call);
    if (response.status === 401 && retry) {
      log.gmail.warning(
        "Gmail rejected the access token for {target}; refreshing it and retrying once",
        { target },
      );
      auth.invalidate(usedToken);
      return request(path, { method, body, background, signal }, false);
    }
    if (!response.ok)
      throw new GmailError(response.status, await reasonFor(response));
    return response.status === 204 ? {} : response.json();
  }
  return { request };
}
