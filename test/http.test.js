import { test } from "node:test";
import assert from "node:assert/strict";
import { getLogger } from "@logtape/logtape";
import { createFetcher } from "../src/core/http.js";

const trace = { logger: getLogger("test"), target: "test" };

/** Ask a server that is always busy, recording each wait. */
async function askBusyServer(retryAfter, policy) {
  const waits = [];
  const { fetchWithBackoff } = createFetcher({
    fetch: async () =>
      new Response(null, {
        status: 429,
        headers: retryAfter === null ? {} : { "Retry-After": retryAfter },
      }),
    sleep: async (milliseconds) => waits.push(milliseconds),
  });
  const { status } = await fetchWithBackoff("", {}, trace, policy);
  assert.equal(status, 429);
  return waits;
}

test("a server is never asked again before it allows", async () => {
  assert.deepEqual(await askBusyServer("30"), [30_000, 30_000, 30_000]);
  // Longer than anyone would wait, so there is no use in trying again.
  assert.deepEqual(await askBusyServer("31"), []);
  // Too large for a number to hold.
  assert.deepEqual(await askBusyServer("9".repeat(400)), []);
  const later = new Date(Date.now() + 120_000).toUTCString();
  assert.deepEqual(await askBusyServer(later), []);
});

test("a call that nobody is waiting for can wait for longer", async () => {
  const policy = { maxRetries: 2, longestDelayMs: 300_000 };
  assert.deepEqual(await askBusyServer("120", policy), [120_000, 120_000]);
  assert.deepEqual(await askBusyServer("301", policy), []);
});

test("without a time to wait for, the waits grow to a limit", async () => {
  assert.ok((await askBusyServer(" "))[0] >= 1000);
  const waits = await askBusyServer(null, {
    maxRetries: 8,
    longestDelayMs: 300_000,
  });
  assert.equal(waits.length, 8);
  assert.ok(waits[0] >= 1000 && waits[0] <= 1250);
  assert.equal(waits.at(-1), 30_000);
});
