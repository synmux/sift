import { test } from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/core/api.js";
import { explained, statusError } from "../src/core/errors.js";

/** What the page is told when an action fails with this error. */
async function answerTo(error) {
  const handle = createApi({
    getWorkspace: () =>
      /** @type {any} */ ({
        actions: {
          perform: async () => {
            throw error;
          },
        },
      }),
    assets: async () => null,
  });
  const response = await handle(
    new Request("app://sift/api/action", { method: "POST", body: "{}" }),
  );
  return { status: response.status, data: await response.json() };
}

test("what the user must see is marked, even if the cause had no status", async () => {
  assert.deepEqual(
    await answerTo(explained(new Error("Gmail failed"), "Already sent")),
    { status: 502, data: { error: "Already sent", mustShow: true } },
  );
  assert.deepEqual(
    await answerTo(
      explained(statusError("Over", 401, "signed_out"), "Already sent"),
    ),
    {
      status: 401,
      data: { error: "Already sent", code: "signed_out", mustShow: true },
    },
  );
  assert.deepEqual(await answerTo(new Error("Gmail failed")), {
    status: 502,
    data: { error: "Gmail failed" },
  });
});
