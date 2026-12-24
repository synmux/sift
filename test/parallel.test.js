import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { parallel } from "../src/core/parallel.js";

test("results keep their order, whichever finishes first", async () => {
  const results = await parallel(
    [3, 1, 2],
    async (milliseconds) => {
      await delay(milliseconds);
      return milliseconds * 10;
    },
    2,
  );
  assert.deepEqual(results, [30, 10, 20]);
});

test("nothing more starts once one has failed", async () => {
  const started = [];
  await assert.rejects(
    parallel(
      [0, 1, 2, 3, 4, 5],
      async (item) => {
        started.push(item);
        await delay(1);
        if (item === 0) throw new Error("Gone");
      },
      2,
    ),
    /Gone/,
  );
  await delay(20);
  assert.deepEqual(started, [0, 1]);
});
