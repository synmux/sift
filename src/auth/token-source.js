import { statusError } from "../core/errors.js";
import { OAuthError } from "./google-oauth.js";

const expiryMarginSeconds = 60;
/** Answers after which only a new sign-in can help. */
const finalCodes = [
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "deleted_client",
];

/**
 * Access tokens for one signed-in account, renewed shortly before they expire.
 * Concurrent callers share one renewal.
 *
 * @param {object} options
 * @param {ReturnType<typeof import("./google-oauth.js").createGoogleOAuth>} options.oauth
 * @param {import("./google-oauth.js").GoogleClient} options.client
 * @param {string} options.refreshToken
 * @param {{ accessToken: string, expiresInSeconds: number }} [options.initial]
 *   A token already in hand, from signing in.
 * @param {(code: string) => Promise<void> | void} [options.onEnded] Called
 *   when Google ends the grant for good.
 * @returns {import("../core/gmail-client.js").GmailAuth}
 */
export function createTokenSource({
  oauth,
  client,
  refreshToken,
  initial,
  onEnded,
}) {
  const nothing = { token: null, expires: 0 };
  const keep = ({ accessToken, expiresInSeconds }) => ({
    token: accessToken,
    expires: Date.now() + (expiresInSeconds - expiryMarginSeconds) * 1000,
  });
  let current = initial ? keep(initial) : nothing;
  /** @type {Promise<string> | null} */
  let renewal = null;

  async function renew() {
    try {
      current = keep(await oauth.refresh({ client, refreshToken }));
      return current.token;
    } catch (error) {
      if (!onEnded || !(error instanceof OAuthError)) throw error;
      if (!finalCodes.includes(error.code)) throw error;
      await onEnded(error.code);
      throw statusError("Sign in to see your mail", 401, "signed_out");
    }
  }

  return {
    async accessToken() {
      if (current.token && Date.now() <= current.expires) return current.token;
      renewal ??= renew().finally(() => {
        renewal = null;
      });
      return renewal;
    },
    invalidate(token) {
      if (current.token === token) current = nothing;
    },
  };
}
