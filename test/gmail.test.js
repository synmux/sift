import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleOAuth } from "../src/auth/google-oauth.js";
import { createTokenSource } from "../src/auth/token-source.js";
import { createActions } from "../src/core/actions.js";
import { createApi } from "../src/core/api.js";
import { createGmailClient } from "../src/core/gmail-client.js";
import { createFetcher } from "../src/core/http.js";
import { createGmailMailbox } from "../src/core/mailbox-gmail.js";
import { createQuota } from "../src/core/quota.js";
import { captureLogs, messageText, recordText } from "./log-capture.js";

/** A Gmail workspace with no cached state, talking to the global `fetch`. */
function connect() {
  const fetcher = createFetcher();
  const auth = createTokenSource({
    oauth: createGoogleOAuth({ fetcher }),
    client: { clientId: "test-client", clientSecret: "test-secret" },
    refreshToken: "test-refresh",
  });
  const mailbox = createGmailMailbox({
    client: createGmailClient({
      auth,
      fetcher,
      quota: createQuota({
        perMinute: Infinity,
        backgroundPerMinute: Infinity,
      }),
    }),
  });
  const actions = createActions({
    mailbox,
    publicFetcher: fetcher,
  });
  const handle = createApi({
    getWorkspace: () => ({ mailbox, actions }),
    assets: async () => null,
  });
  return {
    action: actions.perform,
    /** Read the inbox through the API, throwing the error it reports. */
    async unread() {
      const response = await handle(new Request("http://sift/api/unread"));
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      return data.groups;
    },
  };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Retry-After": "0" },
  });

const secrets = /test-secret|test-refresh|test-access|new-access|Bearer/;

test("Gmail pagination, bounded metadata, cache, retries and token diagnostics", async () => {
  const originalFetch = globalThis.fetch;
  const capture = await captureLogs();
  try {
    const { unread, action } = connect();
    let tokens = 0,
      metadata = 0,
      active = 0,
      peak = 0,
      empty = true;
    let transient = [429, 503];
    const pages = [];
    globalThis.fetch = async (url, options) => {
      if (url.includes("oauth2")) {
        tokens++;
        await new Promise((resolve) => setImmediate(resolve));
        return json({ access_token: "test-access", expires_in: 3600 });
      }
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/messages")) {
        if (empty) return json({});
        assert.equal(parsed.searchParams.get("maxResults"), "500");
        if (transient.length) return json({}, transient.shift());
        const second = parsed.searchParams.has("pageToken");
        pages.push(second ? 2 : 1);
        return json({
          messages: Array.from({ length: 500 }, (_, i) => ({
            id: String(i + (second ? 500 : 0)),
          })),
          nextPageToken: second ? "third-page" : "second-page",
        });
      }
      if (parsed.pathname.endsWith("/batchModify")) return json({});
      if (/\/(profile|history)$/.test(parsed.pathname))
        return json({ historyId: "1" });
      metadata++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      const id = parsed.pathname.split("/").at(-1);
      return json({
        id,
        threadId: id,
        internalDate: "1700000000000",
        labelIds: ["INBOX", "UNREAD"],
        payload: {
          headers: [{ name: "From", value: "Sender <sender@example.com>" }],
        },
      });
    };
    assert.deepEqual(await Promise.all([unread(), unread()]), [[], []]);
    assert.equal(tokens, 1, "concurrent requests share token exchange");
    assert.deepEqual(
      capture
        .find("oauth", (record) => record.level === "info")
        .map((record) => record.properties.expiresInSeconds),
      [3600],
      "one token refresh is logged for concurrent requests",
    );
    empty = false;
    const groups = await unread();
    assert.equal(groups[0].count, 1000);
    assert.deepEqual(pages, [1, 2]);
    assert.equal(metadata, 1000);
    assert.equal(peak, 10);
    assert.deepEqual(
      capture
        .find("gmail", (record) => record.level === "warning")
        .map(({ properties }) => [
          properties.target,
          properties.status,
          properties.attempt,
          properties.delayMs,
        ]),
      [
        ["messages", 429, 1, 0],
        ["messages", 503, 2, 0],
      ],
      "each backoff retry is logged with the status that caused it",
    );
    const metadataCalls = capture.find(
      "gmail",
      ({ level, properties }) =>
        level === "debug" && /^messages\/\d+$/.test(properties.target ?? ""),
    );
    assert.equal(metadataCalls.length, 1000, "every metadata call is logged");
    for (const { properties } of capture.find(
      "gmail",
      (record) => record.level === "debug",
    )) {
      assert.doesNotMatch(properties.target, /\?/, "query strings stay out");
      assert.equal(typeof properties.durationMs, "number");
    }
    const summary = capture.find("inbox").at(-1);
    assert.deepEqual(
      {
        messageCount: summary.properties.messageCount,
        groupCount: summary.properties.groupCount,
        total: summary.properties.total,
        complete: summary.properties.complete,
        truncated: summary.properties.truncated,
      },
      {
        messageCount: 1000,
        groupCount: 1,
        total: 1000,
        complete: true,
        truncated: true,
      },
    );
    await unread();
    assert.equal(metadata, 1000, "a refresh reuses loaded messages");
    await action({ action: "star", ids: ["0"] });
    const [starredGroup] = await unread();
    assert.equal(metadata, 1000, "actions reuse loaded messages");
    assert.ok(
      starredGroup.messages
        .find(({ id }) => id === "0")
        .labelIds.includes("STARRED"),
      "and their label changes show without another read",
    );
    const [starred] = capture.find(
      "actions",
      (record) => record.properties.action === "star",
    );
    assert.equal(starred.level, "info");
    assert.equal(starred.properties.messageCount, 1);
    assert.equal(
      capture.find(
        "gmail",
        ({ properties }) =>
          properties.method === "POST" &&
          properties.target === "messages/batchModify",
      ).length,
      1,
      "label changes are logged as outbound POSTs",
    );

    globalThis.fetch = async (url) =>
      url.includes("oauth2")
        ? json({ access_token: "new-access", expires_in: 3600 })
        : json({}, 401);
    await assert.rejects(unread(), /Gmail request failed \(401\)/);
    assert.equal(
      capture.find("gmail", (record) =>
        /access token/.test(messageText(record)),
      ).length,
      1,
      "a rejected token is logged once before the single retry",
    );

    const fresh = connect();
    let attempts = 0;
    globalThis.fetch = async (url) => {
      if (url.includes("oauth2"))
        return json({ access_token: "test-access", expires_in: 3600 });
      attempts++;
      return json({}, 503);
    };
    await assert.rejects(fresh.unread(), /Gmail request failed \(503\)/);
    assert.equal(attempts, 4);

    globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await assert.rejects(fresh.unread(), /fetch failed/);
    const networkFailures = capture.find(
      "gmail",
      (record) => record.level === "error",
    );
    assert.equal(networkFailures.length, 1);
    assert.equal(networkFailures[0].properties.target, "profile");
    assert.equal(networkFailures[0].properties.reason, "fetch failed");

    const failed = connect();
    globalThis.fetch = async () =>
      json(
        {
          error: "unauthorized_client",
          error_description: "Do not log this description",
        },
        400,
      );
    await assert.rejects(
      failed.unread(),
      /Gmail token exchange failed: unauthorized_client/,
    );
    const tokenErrors = capture.find(
      "oauth",
      (record) => record.level === "error",
    );
    assert.equal(tokenErrors.length, 1);
    assert.equal(tokenErrors[0].properties.error, "unauthorized_client");
    assert.equal(tokenErrors[0].properties.status, 400);
    assert.match(
      messageText(tokenErrors[0]),
      /Gmail token exchange failed: unauthorized_client/,
    );
    for (const record of capture.records) {
      assert.doesNotMatch(recordText(record), /Do not log this description/);
      assert.doesNotMatch(recordText(record), secrets);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await capture.stop();
  }
});

test("unsubscribe logs only the destination host, never per-recipient tokens", async () => {
  const originalFetch = globalThis.fetch;
  const capture = await captureLogs();
  try {
    const { action } = connect();
    const unsubscribeHeaders = {
      "one-click": [
        "<https://news.example/unsubscribe/secret-token-1>",
        "List-Unsubscribe=One-Click",
      ],
      mailto: [
        "<mailto:leave+secret-token-2@lists.example?subject=Unsubscribe>",
        "",
      ],
      "malformed-browser": ["<http://exa mple.example/secret-token-3>", ""],
      "malformed-one-click": [
        "<https://bad host.example/secret-token-4>",
        "List-Unsubscribe=One-Click",
      ],
      // fetch and the browser both refuse a link with a password in it.
      disguised: [
        "<https://user:password@news.example/secret-token-5>",
        "List-Unsubscribe=One-Click",
      ],
    };
    const outbound = [];
    globalThis.fetch = async (url) => {
      if (url.includes("oauth2"))
        return json({ access_token: "test-access", expires_in: 3600 });
      const parsed = new URL(url);
      if (parsed.hostname === "news.example") {
        outbound.push(url);
        return new Response(null, { status: 200 });
      }
      if (parsed.pathname.endsWith("/messages/send")) {
        outbound.push("send");
        return json({ id: "sent" });
      }
      if (parsed.pathname.endsWith("/batchModify")) return json({});
      const id = parsed.pathname.split("/").at(-1);
      const [listUnsubscribe, listUnsubscribePost] = unsubscribeHeaders[id];
      return json({
        id,
        threadId: id,
        internalDate: "1700000000000",
        labelIds: ["INBOX", "UNREAD"],
        payload: {
          headers: [
            { name: "From", value: "News <news@news.example>" },
            { name: "List-Unsubscribe", value: listUnsubscribe },
            { name: "List-Unsubscribe-Post", value: listUnsubscribePost },
          ],
        },
      });
    };
    assert.equal(
      (await action({ action: "unsubscribe", ids: ["one-click"] })).method,
      "one-click",
    );
    assert.equal(
      (await action({ action: "unsubscribe", ids: ["mailto"] })).method,
      "mailto",
    );
    for (const id of ["malformed-browser", "malformed-one-click", "disguised"])
      await assert.rejects(
        action({ action: "unsubscribe", ids: [id] }),
        { message: "This sender has no unsubscribe link", status: 400 },
        id,
      );
    assert.deepEqual(outbound, [
      "https://news.example/unsubscribe/secret-token-1",
      "send",
    ]);
    assert.deepEqual(
      capture
        .find("unsubscribe", (record) => record.level === "info")
        .map(({ properties }) => [properties.method, properties.destination]),
      [
        ["one-click", "news.example"],
        ["mailto", "lists.example"],
      ],
    );
    for (const record of capture.records) {
      assert.doesNotMatch(recordText(record), /secret-token/);
      assert.doesNotMatch(recordText(record), secrets);
    }
  } finally {
    globalThis.fetch = originalFetch;
    await capture.stop();
  }
});
