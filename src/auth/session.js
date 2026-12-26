import { randomBytes } from "node:crypto";
import { createActions } from "../core/actions.js";
import { statusError } from "../core/errors.js";
import { createGmailClient, GmailError } from "../core/gmail-client.js";
import { createFetcher } from "../core/http.js";
import { log } from "../core/loggers.js";
import { createGmailMailbox } from "../core/mailbox-gmail.js";
import { createMockMailbox } from "../core/mailbox-mock.js";
import { createPublicFetch } from "../core/public-fetch.js";
import { createQuota } from "../core/quota.js";
import { parseClientFile } from "./client-config.js";
import {
  createGoogleOAuth,
  createPkce,
  gmailScope,
  OAuthError,
} from "./google-oauth.js";
import { listenForCallback } from "./loopback.js";
import { isSignInError, signInError, signInNotice } from "./sign-in-error.js";
import { createTokenSource } from "./token-source.js";

const apiDisabledReasons = ["SERVICE_DISABLED", "accessNotConfigured"];
const refusedClientCodes = [
  "invalid_client",
  "unauthorized_client",
  "deleted_client",
];

/** Express any failure during sign-in as one the user can act on. */
function explain(error) {
  if (isSignInError(error)) return error;
  if (
    error instanceof GmailError &&
    apiDisabledReasons.includes(error.reason ?? "")
  )
    return signInError("gmail_api_disabled");
  if (refusedClientCodes.includes(error.code))
    return signInError("client_refused");
  if (
    error instanceof OAuthError ||
    error instanceof GmailError ||
    error.code === "signed_out"
  )
    return signInError("google_refused");
  // How Node's fetch reports every network failure.
  if (error instanceof TypeError && error.message === "fetch failed")
    return signInError("offline");
  log.oauth.error("Unexpected error while signing in: {error}", { error });
  return signInError("unexpected");
}

/**
 * @typedef {object} SessionState What the page needs to know.
 * @property {"signed_out" | "signing_in" | "signed_in" | "demo"} status
 * @property {string | null} account
 * @property {"own" | "built_in" | null} client
 * @property {string | null} projectId The user's Google project, for links.
 * @property {boolean} persistent Whether the sign-in outlives the app.
 * @property {{ code: string, message: string } | null} notice
 */

/**
 * Who is signed in, and the mailbox that goes with it.
 *
 * @param {object} dependencies
 * @param {import("./credential-store.js").CredentialStore} dependencies.store
 * @param {import("../core/http.js").Fetcher} dependencies.fetcher
 * @param {(url: string) => Promise<void>} dependencies.openBrowser
 * @param {import("./google-oauth.js").GoogleClient | null} [dependencies.builtInClient]
 *   Used when the user has not added a client of their own.
 */
export function createSession({
  store,
  fetcher,
  openBrowser,
  builtInClient = null,
}) {
  const oauth = createGoogleOAuth({ fetcher });
  // Not the fetcher above, which can reach this computer. Ollama and LM Studio
  // run on it.
  const publicFetcher = createFetcher({
    fetch: /** @type {typeof fetch} */ (createPublicFetch()),
  });
  /** @type {import("./credential-store.js").Credentials} */
  let credentials = {};
  let persistent = false;
  /** @type {SessionState["notice"]} */
  let notice = null;
  /** @type {import("../core/api.js").Workspace | null} */
  let workspace = null;
  /**
   * The sign-in under way, if any. Aborting it is how it is cancelled.
   *
   * @type {AbortController | null}
   */
  let attempt = null;

  const activeClient = () => credentials.client ?? builtInClient;

  /**
   * Worked out from what is open, so that the two can never disagree.
   *
   * @returns {SessionState["status"]}
   */
  function currentStatus() {
    if (attempt) return "signing_in";
    if (!workspace) return "signed_out";
    return workspace.mailbox.kind === "mock" ? "demo" : "signed_in";
  }

  /** @returns {SessionState} */
  const state = () => ({
    status: currentStatus(),
    account: (currentStatus() === "signed_in" && credentials.account) || null,
    client: credentials.client ? "own" : builtInClient ? "built_in" : null,
    projectId: credentials.client?.projectId ?? null,
    persistent,
    notice,
  });

  function createWorkspace(mailbox) {
    return { mailbox, actions: createActions({ mailbox, publicFetcher }) };
  }

  /** @param {Pick<Parameters<typeof createTokenSource>[0], "client" | "refreshToken" | "initial">} grant */
  function openGmail(grant) {
    const auth = createTokenSource({
      oauth,
      ...grant,
      async onEnded(code) {
        // A load can outlast the session it belongs to.
        if (workspace !== opened) return;
        log.oauth.warning("Google ended the session: {code}", { code });
        const leaving = leave();
        // Now, as a new sign-in could start while the change is being saved.
        notice = signInNotice(
          refusedClientCodes.includes(code)
            ? "client_refused"
            : "session_expired",
        );
        try {
          await leaving;
        } catch (error) {
          // The session is over even so. The token left on disk is refused
          // again at the next start.
          log.oauth.error("Could not save that the session ended: {code}", {
            code: error.code ?? error.name,
          });
        }
      },
    });
    const opened = createWorkspace(
      createGmailMailbox({
        client: createGmailClient({ auth, fetcher, quota: createQuota() }),
      }),
    );
    return opened;
  }

  function closeWorkspace() {
    workspace?.mailbox.close();
    workspace = null;
  }

  /** Drop the account but keep the user's client. */
  async function leave() {
    closeWorkspace();
    notice = null;
    const { client } = credentials;
    credentials = client ? { client } : {};
    if (client) await store.save(credentials);
    else await store.clear();
  }

  function cancel() {
    attempt?.abort();
    attempt = null;
  }

  async function signIn() {
    const client = activeClient();
    if (!client) throw signInError("client_missing");
    cancel();
    const mine = new AbortController();
    attempt = mine;
    notice = null;
    const stopIfCancelled = () => {
      if (mine.signal.aborted) throw signInError("sign_in_cancelled");
    };
    let callback;
    let opened;
    try {
      const { verifier, challenge } = createPkce();
      const oauthState = randomBytes(32).toString("base64url");
      callback = await listenForCallback({ state: oauthState });
      stopIfCancelled();
      mine.signal.addEventListener("abort", callback.close);
      const { redirectUri } = callback;
      await openBrowser(
        oauth.authorisationUrl({
          client,
          redirectUri,
          state: oauthState,
          challenge,
        }),
      );
      const code = await callback.code;
      const tokens = await oauth.exchangeCode({
        client,
        code,
        verifier,
        redirectUri,
      });
      stopIfCancelled();
      const { refreshToken } = tokens;
      if (!refreshToken || !tokens.scope?.split(" ").includes(gmailScope))
        throw signInError("scope_missing");
      opened = openGmail({ client, refreshToken, initial: tokens });
      const account = await opened.mailbox.account();
      stopIfCancelled();
      // The sign-in stands from here. Nothing may wait until it is recorded.
      attempt = null;
      closeWorkspace();
      workspace = opened;
      credentials = {
        ...credentials,
        refreshToken,
        account: account ?? undefined,
      };
      await store.save(credentials);
      return state();
    } catch (error) {
      // Whatever stopped it, a cancelled sign-in has nothing to report.
      const problem = mine.signal.aborted
        ? signInError("sign_in_cancelled")
        : explain(error);
      opened?.mailbox.close();
      if (opened && workspace === opened) {
        workspace = null;
        credentials = credentials.client ? { client: credentials.client } : {};
      }
      if (attempt === mine) attempt = null;
      if (problem.code !== "sign_in_cancelled")
        notice = signInNotice(problem.code);
      log.oauth.warning("Sign-in did not finish: {code}", {
        code: problem.code,
      });
      // Leave any grant alone. Nobody holds its token now, and revoking it would
      // end Sift's access everywhere else that uses the same Google project.
      throw problem;
    } finally {
      callback?.close();
    }
  }

  return {
    state,

    /** Pick up where the last run of the app left off. */
    async restore() {
      persistent = await store.isPersistent();
      const saved = await store.load();
      credentials = saved.credentials;
      if (saved.unreadable) {
        notice = signInNotice("credentials_unreadable");
        log.oauth.warning("Saved credentials could not be read");
      }
      const client = activeClient();
      const { refreshToken } = credentials;
      if (refreshToken && client) {
        workspace = openGmail({ client, refreshToken });
      }
    },

    /**
     * Use the client in a file downloaded from Google.
     *
     * @param {string} text
     */
    async setClient(text) {
      const client = parseClientFile(text);
      cancel();
      credentials = { client };
      await leave();
      return state();
    },

    signIn,
    cancel,

    /**
     * End Google's grant and forget the account.
     *
     * @param {{ forgetClient?: boolean }} [options]
     */
    async signOut({ forgetClient = false } = {}) {
      cancel();
      const { refreshToken } = credentials;
      if (forgetClient) credentials = {};
      try {
        await leave();
      } finally {
        if (refreshToken)
          try {
            await oauth.revoke(refreshToken);
          } catch {
            notice = signInNotice("revoke_failed");
          }
      }
      return state();
    },

    /** Open the sample inbox, which needs no account. */
    startDemo() {
      cancel();
      closeWorkspace();
      workspace = createWorkspace(createMockMailbox());
      notice = null;
      return state();
    },

    /** The mailbox in use. Throws when nobody is signed in. */
    workspace() {
      if (!workspace)
        throw statusError("Sign in to see your mail", 401, "signed_out");
      return workspace;
    },
  };
}
