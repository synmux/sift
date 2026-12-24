import test from "node:test";
import assert from "node:assert/strict";
import { createReloadLimit } from "../src/core/reload-limit.js";

test("a page may be reloaded now and then, but not over and over", () => {
  let time = 0;
  const mayReload = createReloadLimit({
    limit: 3,
    windowMs: 60_000,
    now: () => time,
  });
  assert.deepEqual([mayReload(), mayReload(), mayReload()], [true, true, true]);
  time = 59_999;
  assert.equal(mayReload(), false);
  time = 60_000;
  assert.equal(mayReload(), true, "the first three are long enough ago");
});
