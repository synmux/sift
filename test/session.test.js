import test from "node:test";
import assert from "node:assert/strict";
import { createSession } from "../src/auth/session.js";
import { createSessionRoutes } from "../src/auth/session-routes.js";
import { createApi } from "../src/core/api.js";
import { createFetcher } from "../src/core/http.js";
import { createFakeGoogle, desktopClient } from "./fake-google.js";
import { captureLogs, recordText } from "./log-capture.js";

const clientFile = JSON.stringify(desktopClient);

/** Credentials kept between sessions, as the encrypted file would. */
function createMemoryStore() {
  let saved = {};
  return {
    unreadable: false,
    saved: () => saved,
    async load() {
      return {
        credentials: this.unreadable ? {} : saved,
        unreadable: this.unreadable,
      };
    },
    save: async (credentials) => void (saved = structuredClone(credentials)),
    clear: async () => void (saved = {}),
    isPersistent: async () => true,
  };
}

/** Sift as one installation sees it: sessions share a store and an account. */
function install(options = {}) {
  const google = createFakeGoogle();
  const store = createMemoryStore();
  return {
    google,
    store,
    async start() {
      const session = createSession({
        store,
        fetcher: createFetcher({ fetch: google.fetch, sleep: async () => {} }),
        openBrowser: google.openBrowser,
        ...options,
      });
      await session.restore();
      const handle = createApi({
        getWorkspace: session.workspace,
        assets: async () => null,
        routes: createSessionRoutes(session),
      });
      return {
        session,
        async call(method, path, data) {
          const response = await handle(
            new Request(`app://sift${path}`, {
              method,
              ...(data && { body: JSON.stringify(data) }),
            }),
          );
          return { status: response.status, data: await response.json() };
        },
      };
    },
  };
}

test("sign in, restart still signed in, sign out", async () => {
  const { google, store, start } = install();
  const first = await start();
  assert.deepEqual((await first.call("GET", "/api/session")).data, {
    status: "signed_out",
    account: null,
    client: null,
    projectId: null,
    persistent: true,
    notice: null,
  });
  assert.deepEqual(await first.call("GET", "/api/unread"), {
    status: 401,
    data: { error: "Sign in to see your mail", code: "signed_out" },
  });
  const configured = await first.call("POST", "/api/session/client", {
    file: clientFile,
  });
  assert.equal(configured.data.client, "own");
  assert.equal(configured.data.projectId, "personal-mode-app");
  const signedIn = await first.call("POST", "/api/session/sign-in");
  assert.equal(signedIn.data.status, "signed_in");
  assert.equal(signedIn.data.account, "someone@example.com");
  assert.equal((await first.call("GET", "/api/unread")).status, 200);

  const [page] = google.opened;
  assert.equal(
    page.origin + page.pathname,
    "https://accounts.google.com/o/oauth2/v2/auth",
  );
  assert.equal(
    page.searchParams.get("scope"),
    "https://www.googleapis.com/auth/gmail.modify",
  );
  assert.equal(page.searchParams.get("code_challenge_method"), "S256");
  assert.equal(page.searchParams.get("access_type"), "offline");
  assert.doesNotMatch(page.href, /test-client-secret/);

  const second = await start();
  assert.equal(
    (await second.call("GET", "/api/session")).data.account,
    "someone@example.com",
  );
  assert.equal((await second.call("GET", "/api/unread")).status, 200);
  const signedOut = await second.call("POST", "/api/session/sign-out", {});
  assert.equal(signedOut.data.status, "signed_out");
  assert.equal(signedOut.data.client, "own", "the client is kept");
  assert.equal(google.grants.size, 0, "Google's grant is revoked");
  assert.equal(store.saved().refreshToken, undefined);
  await second.call("POST", "/api/session/sign-out", { forgetClient: true });
  assert.deepEqual(store.saved(), {});
});

test("a revoked grant returns to sign-in with the client kept", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  const later = await start();
  google.grants.clear();
  const refused = await later.call("GET", "/api/unread");
  assert.equal(refused.status, 401);
  assert.equal(refused.data.code, "signed_out");
  const { data } = await later.call("GET", "/api/session");
  assert.equal(data.status, "signed_out");
  assert.equal(data.notice.code, "session_expired");
  assert.equal(data.client, "own");
  assert.equal(store.saved().refreshToken, undefined);
  await later.session.signIn();
  assert.equal(
    later.session.state().notice,
    null,
    "signing in again clears it",
  );
});

test("a session that ends during a load is reported, though some mail has loaded", async () => {
  const { google, start } = install();
  google.messages.push(
    ...Array.from({ length: 30 }, (_, position) => ({
      id: `m${position}`,
      internalDate: "1700000000000",
      labelIds: ["INBOX", "UNREAD"],
      payload: { headers: [{ name: "From", value: "ada@example.com" }] },
    })),
  );
  const { session, call } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  const { reached, release } = google.hold(/messages\/m2\d$/);
  const loading = call("GET", "/api/unread");
  await reached;
  google.expired = true;
  release();
  const { status, data } = await loading;
  assert.deepEqual([status, data.code], [401, "signed_out"]);
  assert.equal(session.state().notice.code, "session_expired");
});

test("a second sign-in replaces an abandoned one", async () => {
  const { google, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  google.consent = "ignore";
  const abandoned = assert.rejects(session.signIn(), {
    code: "sign_in_cancelled",
  });
  while (!google.opened.length)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.state().status, "signing_in");
  google.consent = "approve";
  await session.signIn();
  await abandoned;
  assert.equal(session.state().status, "signed_in");
  await assert.rejects(
    fetch(google.opened[0].searchParams.get("redirect_uri")),
  );
});

test("cancelling returns quietly to the sign-in screen", async () => {
  const { google, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  google.consent = "ignore";
  const attempt = assert.rejects(session.signIn(), {
    code: "sign_in_cancelled",
  });
  while (!google.opened.length)
    await new Promise((resolve) => setImmediate(resolve));
  session.cancel();
  await attempt;
  assert.equal(session.state().status, "signed_out");
  assert.equal(session.state().notice, null);
});

test("each way sign-in can fail explains itself and stores no token", async () => {
  for (const [change, code] of [
    [{ consent: "decline" }, "consent_declined"],
    [{ scope: "openid" }, "scope_missing"],
    [{ gmailEnabled: false }, "gmail_api_disabled"],
    [{ online: false }, "offline"],
  ]) {
    const { google, store, start } = install();
    const { session, call } = await start();
    await session.setClient(clientFile);
    Object.assign(google, change);
    const { status, data } = await call("POST", "/api/session/sign-in");
    assert.equal(status, 400, code);
    assert.equal(data.code, code);
    assert.equal(session.state().status, "signed_out");
    assert.equal(session.state().notice.code, code);
    assert.equal(store.saved().refreshToken, undefined);
  }
});

test("a fault in Sift is not blamed on the network", async () => {
  const capture = await captureLogs();
  try {
    const { start } = install({
      openBrowser: async () => {
        throw new TypeError("undefined is not a function");
      },
    });
    const { session } = await start();
    await session.setClient(clientFile);
    await assert.rejects(session.signIn(), { code: "unexpected" });
    const [fault] = capture.find("oauth", ({ level }) => level === "error");
    assert.match(fault.properties.error.message, /not a function/);
  } finally {
    await capture.stop();
  }
});

test("signing in without a client is refused", async () => {
  const { start } = install();
  const { call } = await start();
  assert.equal(
    (await call("POST", "/api/session/sign-in")).data.code,
    "client_missing",
  );
});

test("signing out offline still forgets the account, and says what is left", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  google.online = false;
  await session.signOut();
  assert.equal(session.state().status, "signed_out");
  assert.equal(session.state().notice.code, "revoke_failed");
  assert.equal(store.saved().refreshToken, undefined);
});

test("a built-in client works without a file, and the user's own takes over", async () => {
  const { installed } = desktopClient;
  const { start } = install({
    builtInClient: {
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
    },
  });
  const { session } = await start();
  assert.equal(session.state().client, "built_in");
  await session.signIn();
  assert.equal(session.state().status, "signed_in");
  await session.signOut();
  await session.setClient(clientFile);
  assert.equal(session.state().client, "own");
});

test("unreadable credentials start signed out with an explanation", async () => {
  const { store, start } = install();
  store.unreadable = true;
  const { session } = await start();
  assert.equal(session.state().status, "signed_out");
  assert.equal(session.state().notice.code, "credentials_unreadable");
});

test("the sample inbox needs no account and leaves nothing behind", async () => {
  const { google, store, start } = install();
  const { call } = await start();
  assert.equal((await call("POST", "/api/session/demo")).data.status, "demo");
  const inbox = (await call("GET", "/api/unread")).data;
  assert.equal(inbox.mock, true);
  assert.equal(inbox.groups.length, 8);
  assert.equal(
    (await call("POST", "/api/session/sign-out", {})).data.status,
    "signed_out",
  );
  assert.deepEqual(store.saved(), {});
  assert.equal(google.opened.length, 0);
});

test("no secret is ever logged", async () => {
  const capture = await captureLogs();
  try {
    const { google, start } = install();
    const { session, call } = await start();
    await call("POST", "/api/session/client", { file: clientFile });
    await call("POST", "/api/session/sign-in");
    await call("GET", "/api/unread");
    google.grants.clear();
    await (await start()).call("GET", "/api/unread");
    await session.signOut();
    assert.ok(google.secrets.size >= 4);
    assert.ok(capture.find("oauth").length >= 4);
    for (const record of capture.records)
      for (const secret of google.secrets)
        assert.ok(!recordText(record).includes(secret), recordText(record));
  } finally {
    await capture.stop();
  }
});

test("cancelling works at every stage, and leaves nothing behind", async () => {
  for (const stage of [/token$/, /profile$/]) {
    const { google, store, start } = install();
    const { session, call } = await start();
    await session.setClient(clientFile);
    const { reached, release } = google.hold(stage);
    const attempt = session.signIn();
    attempt.catch(() => {});
    await reached;
    await call("POST", "/api/session/cancel");
    assert.equal(session.state().status, "signed_out");
    release();
    await assert.rejects(attempt, { code: "sign_in_cancelled" });
    assert.equal(session.state().status, "signed_out");
    assert.equal(session.state().notice, null);
    assert.equal(store.saved().refreshToken, undefined);
  }
});

test("cancelling before the browser opens stops the sign-in", async () => {
  const { google, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  const attempt = session.signIn();
  attempt.catch(() => {});
  session.cancel();
  await assert.rejects(attempt, { code: "sign_in_cancelled" });
  assert.equal(google.opened.length, 0);
});

test("the sample inbox is not replaced by a sign-in it interrupted", async () => {
  const { google, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  const { reached, release } = google.hold(/token$/);
  const attempt = session.signIn();
  attempt.catch(() => {});
  await reached;
  session.startDemo();
  release();
  await assert.rejects(attempt, { code: "sign_in_cancelled" });
  assert.equal(session.state().status, "demo");
  assert.equal(session.workspace().mailbox.kind, "mock");
});

test("a new client file is never saved with the old client's token", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  const { reached, release } = google.hold(/token$/);
  const attempt = session.signIn();
  attempt.catch(() => {});
  await reached;
  const other = {
    ...desktopClient.installed,
    client_id: "5678-other.apps.googleusercontent.com",
  };
  await session.setClient(JSON.stringify({ installed: other }));
  release();
  await assert.rejects(attempt, { code: "sign_in_cancelled" });
  assert.equal(store.saved().client.clientId, other.client_id);
  assert.equal(store.saved().refreshToken, undefined);
});

test("reads left over from one session cannot end the next", async () => {
  const { google, store, start } = install();
  google.messages.push(
    ...Array.from({ length: 30 }, (_, position) => ({
      id: `m${position}`,
      internalDate: "1700000000000",
      labelIds: ["INBOX", "UNREAD"],
      payload: { headers: [{ name: "From", value: "ada@example.com" }] },
    })),
  );
  const { session } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  const { reached, release } = google.hold(/messages\/m/);
  const { mailbox } = session.workspace();
  await mailbox.unread({ refresh: true, waitMs: 1 });
  await reached;
  await session.signOut();
  await session.signIn();
  release();
  // Settles once the first session's load has given up.
  await mailbox.unread({ waitMs: 1000 }).catch(() => {});
  assert.equal(session.state().status, "signed_in");
  assert.equal(session.state().notice, null);
  assert.ok(store.saved().refreshToken);
});

test("signing out ends the grant even if the saved copy cannot be removed", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  store.save = async () => {
    throw new Error("disk full");
  };
  await assert.rejects(session.signOut(), /disk full/);
  assert.equal(session.state().status, "signed_out");
  assert.deepEqual([...google.grants], []);
});

test("a sign-in that cannot be saved is undone and reported", async () => {
  const { store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  store.save = async () => {
    throw new Error("disk full");
  };
  await assert.rejects(session.signIn(), { code: "unexpected" });
  assert.equal(session.state().status, "signed_out");
  assert.equal(session.state().client, "own");
  assert.throws(() => session.workspace(), { code: "signed_out" });
});

test("a session that Google ends is over even if that cannot be saved", async () => {
  const { google, store, start } = install();
  const { session, call } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  store.save = async () => {
    throw new Error("disk full");
  };
  google.expired = true;
  const { status, data } = await call("GET", "/api/unread");
  assert.equal(status, 401);
  assert.equal(data.code, "signed_out");
  assert.equal(session.state().status, "signed_out");
  assert.equal(session.state().notice?.code, "session_expired");
});

test("an ended session leaves no notice on the sign-in that follows", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  const { save } = store;
  const saving = Promise.withResolvers();
  const saved = Promise.withResolvers();
  store.save = async () => {
    saving.resolve();
    await saved.promise;
  };
  google.expired = true;
  const refused = session.workspace().mailbox.labels();
  refused.catch(() => {});
  await saving.promise;
  assert.equal(session.state().notice?.code, "session_expired");
  // The user is quicker than the disk.
  google.expired = false;
  store.save = save;
  const signingIn = session.signIn();
  saved.resolve();
  await assert.rejects(refused, { code: "signed_out" });
  await signingIn;
  assert.equal(session.state().status, "signed_in");
  assert.equal(session.state().notice, null);
});

test("a sign-in cancelled while Google answers asks Gmail for nothing", async () => {
  const { google, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  const exchange = google.hold(/token$/);
  const attempt = session.signIn();
  attempt.catch(() => {});
  await exchange.reached;
  session.cancel();
  exchange.release();
  const profile = google.hold(/profile$/);
  let asked = false;
  profile.reached.then(() => {
    asked = true;
    profile.release();
  });
  await assert.rejects(attempt, { code: "sign_in_cancelled" });
  assert.equal(asked, false);
});

test("a cancelled sign-in cannot disturb the one that replaced it", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  const { reached, release } = google.hold(/token$/);
  const abandoned = session.signIn();
  abandoned.catch(() => {});
  await reached;
  session.cancel();
  // Only the first exchange is slow.
  const { release: letSecondThrough } = google.hold(/nothing/);
  await session.signIn();
  release();
  letSecondThrough();
  await assert.rejects(abandoned, { code: "sign_in_cancelled" });
  assert.equal(session.state().status, "signed_in");
  assert.ok(google.grants.has(store.saved().refreshToken));
});

test("an answer meant for the last session cannot end this one", async () => {
  const { google, store, start } = install();
  const { session } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  const { reached, release } = google.hold(/labels$/);
  const labels = session.workspace().mailbox.labels();
  labels.catch(() => {});
  await reached;
  await session.signOut();
  await session.signIn();
  release();
  await assert.rejects(labels, { code: "signed_out" });
  assert.equal(session.state().status, "signed_in");
  assert.ok(store.saved().refreshToken);
});

test("an unsubscribe link in real mail can't reach this computer", async () => {
  const { google, start } = install();
  google.messages.push({
    id: "m1",
    internalDate: "1700000000000",
    labelIds: ["INBOX", "UNREAD"],
    payload: {
      headers: [
        { name: "From", value: "ada@example.com" },
        { name: "List-Unsubscribe", value: "<https://localhost/reset>" },
        { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
      ],
    },
  });
  const { session, call } = await start();
  await session.setClient(clientFile);
  await session.signIn();
  const { status, data } = await call("POST", "/api/action", {
    action: "unsubscribe",
    ids: ["m1"],
  });
  assert.equal(status, 400);
  assert.match(data.error, /private address/);
});
