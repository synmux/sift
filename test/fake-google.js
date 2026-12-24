// Test support only: Google's sign-in, token and Gmail endpoints, in memory.
import { createHash, randomUUID } from "node:crypto";

export const desktopClient = {
  installed: {
    client_id: "1234-test.apps.googleusercontent.com",
    project_id: "personal-mode-app",
    client_secret: "test-client-secret",
    redirect_uris: ["http://localhost"],
  },
};

const json = (data, status = 200) => Response.json(data, { status });
const oauthError = (error) => json({ error }, 400);

/**
 * A Google account whose owner approves every sign-in, unless told otherwise.
 */
export function createFakeGoogle() {
  const codes = new Map();
  /** Which refresh token each access token came from. */
  const origins = new Map();
  let held = null;
  const google = {
    /** Refresh tokens that currently work. */
    grants: new Set(),
    /** Every value that must never reach a log or an unencrypted file. */
    secrets: new Set([desktopClient.installed.client_secret]),
    /** Authorisation pages opened so far. */
    opened: [],
    /** What the user does with the consent page. */
    consent: "approve",
    scope: "https://www.googleapis.com/auth/gmail.modify",
    gmailEnabled: true,
    online: true,
    /** When true, Google rejects every token it has issued. */
    expired: false,
    /** The account's unread messages, as the Gmail API returns them. */
    messages: [],
    /** The user's labels, as Gmail lists them. */
    labels: [],
    /** The end of a Gmail path that is refused, such as "/labels". */
    refused: null,
    /** The message ids of each label change made so far. */
    changes: [],
    /** Every email sent so far. */
    sent: [],
    /** How many times the unread messages have been listed. */
    listings: 0,

    /**
     * Hold back every request to a path matching `pattern`.
     *
     * @param {RegExp} pattern
     */
    hold(pattern) {
      const reached = Promise.withResolvers();
      const released = Promise.withResolvers();
      held = { pattern, reached, released };
      return {
        /** Settles once a request has been held back. */
        reached: reached.promise,
        release() {
          held = null;
          released.resolve();
        },
      };
    },

    /** Stands in for the user's browser: open the page, decide, redirect. */
    async openBrowser(address) {
      const url = new URL(address);
      google.opened.push(url);
      const request = Object.fromEntries(url.searchParams);
      if (google.consent === "ignore") return;
      const redirect = new URL(request.redirect_uri);
      redirect.searchParams.set("state", request.state);
      if (google.consent === "decline")
        redirect.searchParams.set("error", "access_denied");
      else {
        const code = `code-${randomUUID()}`;
        google.secrets.add(code);
        codes.set(code, request);
        redirect.searchParams.set("code", code);
      }
      google.landing = await fetch(redirect);
    },

    async fetch(address, options = {}) {
      if (!google.online) throw new TypeError("fetch failed");
      const url = new URL(address);
      if (held?.pattern.test(url.pathname)) {
        held.reached.resolve();
        await held.released.promise;
      }
      const form = options.body && new URLSearchParams(options.body);
      if (url.pathname === "/token") return google.token(form);
      if (url.pathname === "/revoke") {
        // Google ends everything the user has granted to the same project.
        if (google.grants.has(form.get("token"))) google.grants.clear();
        return json({});
      }
      const access = options.headers.Authorization.replace("Bearer ", "");
      if (google.expired || !google.grants.has(origins.get(access)))
        return json({ error: { code: 401 } }, 401);
      if (!google.gmailEnabled)
        return json(
          { error: { code: 403, details: [{ reason: "SERVICE_DISABLED" }] } },
          403,
        );
      if (google.refused && url.pathname.endsWith(google.refused))
        return json({ error: { code: 400 } }, 400);
      if (url.pathname.endsWith("/messages/batchModify")) {
        google.changes.push(JSON.parse(options.body).ids);
        return json({});
      }
      if (url.pathname.endsWith("/messages/send")) {
        const { raw } = JSON.parse(options.body);
        google.sent.push(Buffer.from(raw, "base64url").toString());
        return json({ id: "sent" });
      }
      if (url.pathname.endsWith("/profile"))
        return json({ emailAddress: "someone@example.com", historyId: "1" });
      if (url.pathname.endsWith("/messages")) {
        google.listings++;
        return json({ messages: google.messages.map(({ id }) => ({ id })) });
      }
      const message = google.messages.find(({ id }) =>
        url.pathname.endsWith(`/messages/${id}`),
      );
      if (message) return json(message);
      return json({ history: [], historyId: "1", labels: google.labels });
    },

    token(form) {
      const { client_id, client_secret } = desktopClient.installed;
      if (
        form.get("client_id") !== client_id ||
        form.get("client_secret") !== client_secret
      )
        return oauthError("invalid_client");
      const access = `access-${randomUUID()}`;
      google.secrets.add(access);
      origins.set(access, form.get("refresh_token"));
      if (form.get("grant_type") === "refresh_token")
        return google.grants.has(form.get("refresh_token")) && !google.expired
          ? json({ access_token: access, expires_in: 3600 })
          : oauthError("invalid_grant");
      const request = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const challenge = createHash("sha256")
        .update(form.get("code_verifier"))
        .digest("base64url");
      if (
        !request ||
        request.code_challenge !== challenge ||
        request.redirect_uri !== form.get("redirect_uri")
      )
        return oauthError("invalid_grant");
      const refresh = `refresh-${randomUUID()}`;
      google.secrets.add(refresh);
      google.grants.add(refresh);
      origins.set(access, refresh);
      return json({
        access_token: access,
        refresh_token: refresh,
        expires_in: 3600,
        scope: google.scope,
      });
    },
  };
  return google;
}
