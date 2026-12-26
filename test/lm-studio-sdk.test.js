// How Sift uses LM Studio's own SDK, which the other tests stand in for. These
// fail if a new version of the SDK behaves differently.
import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createFetcher } from "../src/core/http.js";
import { normalize } from "../src/core/mail.js";
import { createMockMailbox } from "../src/core/mailbox-mock.js";
import {
  connectToLmStudio,
  createLmStudioChat,
} from "../src/sorting/lm-studio.js";
import { defaultSettings } from "../src/sorting/settings.js";
import { startFakeLmStudio } from "./fake-lm-studio.js";

const model = defaultSettings.lmStudioChatModel;
const { messages } = await createMockMailbox().unread();
const emails = messages.slice(0, 2).map(normalize);

/**
 * An engine that reaches a fake LM Studio with the real SDK. Any error that
 * nothing catches fails the test, as it would stop Sift.
 *
 * @param {import("node:test").TestContext} context
 */
async function start(context) {
  const lmStudio = await startFakeLmStudio(model);
  context.after(() => lmStudio.close());
  const { ask } = createLmStudioChat({
    fetcher: createFetcher({
      fetch: async () => Response.json({ package: "lmstudio" }),
    }),
    connect: () => connectToLmStudio(lmStudio.address),
  });
  return {
    lmStudio,
    /** @param {AbortSignal} signal */
    ask: (signal) => ask(emails, { model, preferences: "", signal }),
    /** The parameter of the last request for something. */
    lastAsked: (endpoint) =>
      lmStudio.received.findLast((message) => message.endpoint === endpoint)
        ?.creationParameter,
  };
}

/** Time for an error that nothing catches to come out. */
const settle = () => delay(50);

suite("LM Studio's SDK", () => {
  test("it asks for the model on this computer, and answers from that copy", async (context) => {
    const { lmStudio, ask, lastAsked } = await start(context);
    const { signal } = new AbortController();
    assert.deepEqual(await ask(signal), ["bulk", "bulk"]);
    const load = lastAsked("getOrLoad");
    assert.equal(load.identifier, model);
    assert.equal(load.deviceIdentifier, null);
    assert.equal(load.loadTtlMs, 300_000);
    const { modelSpecifier, predictionConfigStack } = lastAsked("predict");
    assert.deepEqual(modelSpecifier, {
      type: "instanceReference",
      instanceReference: "fake-instance",
    });
    const config = JSON.stringify(predictionConfigStack);
    assert.match(
      config,
      /"llm\.prediction\.reasoning\.enableThinking","value":false/,
    );
    assert.match(config, /"type":"json"/);
    await settle();
    assert.equal(lmStudio.connections(), 0);
  });

  test("stopping after an answer throws nothing", async (context) => {
    const { ask } = await start(context);
    const stopping = new AbortController();
    await ask(stopping.signal);
    await settle();
    stopping.abort();
    await settle();
  });

  test("stopping before an answer tells LM Studio to stop", async (context) => {
    const { lmStudio, ask } = await start(context);
    lmStudio.behaviour = "hang";
    const stopping = new AbortController();
    const asked = lmStudio.asked("predict");
    const answer = assert.rejects(ask(stopping.signal), {
      name: "AbortError",
    });
    await asked;
    stopping.abort();
    await answer;
    await settle();
    assert.deepEqual(lmStudio.received.at(-1).message, { type: "cancel" });
    assert.equal(lmStudio.connections(), 0);
  });

  for (const behaviour of /** @type {const} */ (["refuse", "drop", "quit"]))
    test(`a failure (${behaviour}) is reported, and stopping afterwards throws nothing`, async (context) => {
      const { lmStudio, ask } = await start(context);
      lmStudio.behaviour = behaviour;
      const stopping = new AbortController();
      await assert.rejects(ask(stopping.signal), { code: "lm_studio_failed" });
      await settle();
      stopping.abort();
      await settle();
    });
});
