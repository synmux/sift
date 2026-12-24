import test from "node:test";
import assert from "node:assert/strict";
import { createGmailClient } from "../src/core/gmail-client.js";
import { createFetcher } from "../src/core/http.js";
import { captureLogs } from "./log-capture.js";

const auth = { accessToken: async () => "token", invalidate() {} };

/** A client answering from `responses` in turn, recording waits and spending. */
function scriptedClient(responses) {
  const waits = [];
  const spent = [];
  const client = createGmailClient({
    auth,
    fetcher: createFetcher({
      fetch: async () => responses.shift()(),
      sleep: async (milliseconds) => waits.push(milliseconds),
    }),
    quota: {
      spend: async (units, { background = false } = {}) =>
        spent.push([units, background]),
    },
  });
  return { client, waits, spent };
}

const reply =
  (data, status = 200) =>
  () =>
    Response.json(data, { status });
const refusal = (reason, status = 403) =>
  reply({ error: { code: status, errors: [{ reason }] } }, status);

test("Gmail's 403 rate limits are retried after at least a second", async () => {
  const { client, waits } = scriptedClient([
    refusal("rateLimitExceeded"),
    refusal("userRateLimitExceeded"),
    reply({ id: "m1" }),
  ]);
  assert.deepEqual(await client.request("messages/m1?format=metadata"), {
    id: "m1",
  });
  assert.equal(waits.length, 2);
  assert.ok(waits[0] >= 1000 && waits[1] >= 2000, String(waits));
});

test("other refusals fail at once and keep Gmail's reason", async () => {
  const { client, waits } = scriptedClient([
    refusal("insufficientPermissions"),
  ]);
  await assert.rejects(client.request("labels"), {
    message: "Gmail request failed (403)",
    gmailStatus: 403,
    reason: "insufficientPermissions",
  });
  assert.deepEqual(waits, []);
});

test("the newer error format's reason is understood", async () => {
  const { client } = scriptedClient([
    reply(
      { error: { code: 403, details: [{ reason: "SERVICE_DISABLED" }] } },
      403,
    ),
  ]);
  await assert.rejects(client.request("labels"), {
    reason: "SERVICE_DISABLED",
  });
});

test("background loading is more patient than the user", async () => {
  const limited = () =>
    Array.from({ length: 10 }, () => refusal("rateLimitExceeded"));
  const interactive = scriptedClient(limited());
  await assert.rejects(interactive.client.request("labels"));
  assert.equal(interactive.waits.length, 3);
  const background = scriptedClient(limited());
  await assert.rejects(
    background.client.request("messages/m1?format=metadata", {
      background: true,
    }),
  );
  assert.equal(background.waits.length, 6);
});

test("every call is paid for in its own lane", async () => {
  const { client, spent } = scriptedClient([reply({}), reply({})]);
  await client.request("messages/m1?format=full");
  await client.request("messages/m1?format=metadata", { background: true });
  assert.deepEqual(spent, [
    [60, false],
    [20, true],
  ]);
});

test("a background read given up while waiting for quota is never sent", async () => {
  const giveUp = new AbortController();
  const client = createGmailClient({
    auth,
    fetcher: createFetcher({ fetch: () => assert.fail("sent") }),
    quota: { spend: async () => giveUp.abort() },
  });
  await assert.rejects(
    client.request("messages/m1?format=metadata", {
      background: true,
      signal: giveUp.signal,
    }),
    { name: "AbortError" },
  );
});

test("every attempt is paid for last, and has a token that is still good", async () => {
  const steps = [];
  const answers = [reply({}, 503), reply({})];
  let token = 1;
  // The first wait for quota outlasts the token, and so does the one between
  // attempts. There is a new token after each.
  let isLongWait = true;
  const client = createGmailClient({
    auth: {
      async accessToken() {
        steps.push("token");
        return `token-${token}`;
      },
      invalidate() {},
    },
    fetcher: createFetcher({
      fetch: async (_url, options) => {
        steps.push(/** @type {any} */ (options).headers.Authorization);
        return answers.shift()();
      },
      sleep: async () => token++,
    }),
    quota: {
      async spend() {
        steps.push("pay");
        if (isLongWait) token++;
        isLongWait = false;
        return async () => steps.push("count from now");
      },
    },
  });
  await client.request("labels");
  assert.deepEqual(steps, [
    ...["token", "pay", "token", "count from now", "Bearer token-2"],
    ...["token", "pay", "token", "Bearer token-3"],
  ]);
});

test("a call that is already given up asks for no token", async () => {
  const client = createGmailClient({
    auth: { accessToken: () => assert.fail("asked"), invalidate() {} },
    fetcher: createFetcher({ fetch: () => assert.fail("sent") }),
    quota: { spend: () => assert.fail("paid for") },
  });
  await assert.rejects(
    client.request("labels", { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
});

test("every retry is paid for in the lane of the first attempt", async () => {
  const { client, spent } = scriptedClient([
    reply({}, 503),
    refusal("rateLimitExceeded"),
    reply({ id: "m1" }),
    reply({}, 503),
    reply({}),
  ]);
  await client.request("messages/m1?format=metadata", { background: true });
  await client.request("labels");
  assert.deepEqual(spent, [
    [20, true],
    [20, true],
    [20, true],
    [1, false],
    [1, false],
  ]);
});

test("a background read given up on its way, or before a retry, ends there", async () => {
  for (const stage of ["on its way", "before a retry"]) {
    const giveUp = new AbortController();
    let sent = 0;
    const client = createGmailClient({
      auth,
      fetcher: createFetcher({
        async fetch(_address, { signal }) {
          sent++;
          if (stage === "before a retry") {
            setImmediate(() => giveUp.abort());
            return Response.json({}, { status: 503 });
          }
          giveUp.abort();
          signal.throwIfAborted();
          return Response.json({});
        },
      }),
      quota: { spend: async () => {} },
    });
    const started = performance.now();
    await assert.rejects(
      client.request("messages/m1?format=metadata", {
        background: true,
        signal: giveUp.signal,
      }),
      { name: "AbortError" },
      stage,
    );
    assert.equal(sent, 1, stage);
    assert.ok(performance.now() - started < 900, "it does not wait to retry");
  }
});

test("giving up on purpose is not logged as a failure", async () => {
  const logs = await captureLogs();
  try {
    const giveUp = new AbortController();
    const client = createGmailClient({
      auth,
      fetcher: createFetcher({
        async fetch(_address, { signal }) {
          giveUp.abort();
          signal.throwIfAborted();
          return Response.json({});
        },
      }),
      quota: { spend: async () => {} },
    });
    await assert.rejects(client.request("labels", { signal: giveUp.signal }));
    assert.deepEqual(
      logs.find("gmail", ({ level }) => level !== "debug"),
      [],
    );
  } finally {
    await logs.stop();
  }
});
