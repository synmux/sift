import { createHash, randomBytes } from "node:crypto";
import { log } from "../core/loggers.js";

const authorisationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const revocationEndpoint = "https://oauth2.googleapis.com/revoke";

/** Everything Sift asks for: read, label, archive and send, never delete. */
export const gmailScope = "https://www.googleapis.com/auth/gmail.modify";

/**
 * @typedef {object} GoogleClient An OAuth client of the "Desktop app" type.
 *   Google issues these a secret but does not treat it as confidential.
 * @property {string} clientId
 * @property {string} clientSecret
 */

/** Google refused a token request. `code` is its OAuth error code. */
export class OAuthError extends Error {
  /**
   * @param {string} code
   * @param {number} status
   */
  constructor(code, status) {
    super(`Gmail token exchange failed: ${code}`);
    this.name = "OAuthError";
    this.code = code;
    this.httpStatus = status;
  }
}

/** Google's error code, reduced to characters that are safe to log and show. */
const safeErrorCode = (value) =>
  typeof value === "string"
    ? value.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 100)
    : "unknown_error";

/**
 * A single-use proof that the app finishing a sign-in is the one that began it
 * (RFC 7636, method S256).
 *
 * @param {string} [verifier]
 */
export const createPkce = (
  verifier = randomBytes(32).toString("base64url"),
) => ({
  verifier,
  challenge: createHash("sha256").update(verifier).digest("base64url"),
});

/**
 * Google's OAuth endpoints for installed apps.
 *
 * @param {{ fetcher: import("../core/http.js").Fetcher }} dependencies
 */
export function createGoogleOAuth({ fetcher }) {
  /** @param {Record<string, string>} parameters */
  async function requestToken(parameters) {
    const response = await fetcher.fetchWithBackoff(
      tokenEndpoint,
      { method: "POST", body: new URLSearchParams(parameters) },
      { logger: log.oauth, target: "oauth2.googleapis.com/token" },
    );
    // Something between here and Google may answer in its place.
    const data = await response.json().catch((error) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    if (!response.ok) {
      const code = safeErrorCode(data?.error);
      log.oauth.error("Gmail token exchange failed: {error}", {
        error: code,
        status: response.status,
      });
      throw new OAuthError(code, response.status);
    }
    if (
      typeof data?.access_token !== "string" ||
      !data.access_token ||
      !Number.isFinite(data.expires_in) ||
      data.expires_in <= 0
    ) {
      log.oauth.error("Gmail token exchange gave no usable token", {
        status: response.status,
      });
      throw new OAuthError("invalid_response", response.status);
    }
    return {
      accessToken: data.access_token,
      expiresInSeconds: data.expires_in,
      refreshToken: data.refresh_token,
      scope: data.scope,
    };
  }

  return {
    /**
     * The page where the user picks an account and approves access.
     *
     * @param {{ client: GoogleClient, redirectUri: string, state: string, challenge: string }} request
     * @returns {string}
     */
    authorisationUrl({ client, redirectUri, state, challenge }) {
      const url = new URL(authorisationEndpoint);
      url.search = String(
        new URLSearchParams({
          client_id: client.clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: gmailScope,
          state,
          code_challenge: challenge,
          code_challenge_method: "S256",
          access_type: "offline",
          prompt: "select_account consent",
        }),
      );
      return url.href;
    },

    /**
     * Trade an authorisation code for tokens.
     *
     * @param {{ client: GoogleClient, code: string, verifier: string, redirectUri: string }} grant
     */
    async exchangeCode({ client, code, verifier, redirectUri }) {
      const tokens = await requestToken({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      });
      log.oauth.info("Google granted access");
      return tokens;
    },

    /**
     * Get a new access token.
     *
     * @param {{ client: GoogleClient, refreshToken: string }} grant
     */
    async refresh({ client, refreshToken }) {
      log.oauth.debug("Exchanging the refresh token for an access token");
      const tokens = await requestToken({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      });
      log.oauth.info("Access token refreshed; valid for {expiresInSeconds} s", {
        expiresInSeconds: tokens.expiresInSeconds,
      });
      return tokens;
    },

    /**
     * End a grant at Google's side.
     *
     * @param {string} token
     * @returns {Promise<void>}
     */
    async revoke(token) {
      const response = await fetcher.fetchWithBackoff(
        revocationEndpoint,
        { method: "POST", body: new URLSearchParams({ token }) },
        { logger: log.oauth, target: "oauth2.googleapis.com/revoke" },
      );
      // 400 means the token was already dead, which is what we wanted.
      if (!response.ok && response.status !== 400)
        throw new OAuthError("revoke_failed", response.status);
      log.oauth.info("Google access revoked");
    },
  };
}
