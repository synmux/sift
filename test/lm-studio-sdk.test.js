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
  isLmStudioToken,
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
    connect: (address, apiToken) =>
      connectToLmStudio(lmStudio.address, apiToken),
  });
  return {
    lmStudio,
    /**
     * @param {AbortSignal} signal
     * @param {string} [apiKey]
     * @param {boolean} [thinking]
     */
    ask: (signal, apiKey, thinking = false) =>
      ask(emails, { model, preferences: "", thinking, signal, apiKey }),
    /** The parameter of the last request for something. */
    lastAsked: (endpoint) =>
      lmStudio.received.findLast((message) => message.endpoint === endpoint)
        ?.creationParameter,
    /** The parameter of each request to unload a model. */
    unloads: () =>
      lmStudio.received
        .filter(({ endpoint }) => endpoint === "unloadModel")
        .map(({ parameter }) => parameter),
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
      instanceReference: "fake-instance-1",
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

  test("it passes on whether the model may think", async (context) => {
    const { ask, lastAsked } = await start(context);
    const { signal } = new AbortController();
    /** What the last request said about thinking, by the names LM Studio uses. */
    const asked = () =>
      Object.fromEntries(
        lastAsked("predict")
          .predictionConfigStack.layers.flatMap(({ config }) => config.fields)
          .filter(({ key }) => key.startsWith("llm.prediction.reasoning."))
          .map(({ key, value }) => [key.split(".").at(-1), value]),
      );
    await ask(signal);
    assert.deepEqual(asked(), {
      enableThinking: false,
      budgetTokens: { checked: true, value: 0 },
    });
    await ask(signal, undefined, true);
    assert.deepEqual(asked(), { enableThinking: true });
  });

  test("it unloads the copy on this computer to load it with more room", async (context) => {
    const { lmStudio, ask, unloads } = await start(context);
    const { signal } = new AbortController();
    await ask(signal);
    assert.deepEqual(unloads(), []);
    const before = lmStudio.contextLength;
    assert.deepEqual(await ask(signal, undefined, true), ["bulk", "bulk"]);
    assert.deepEqual(unloads(), [
      { identifier: model, deviceIdentifier: null },
    ]);
    assert.ok(Number(lmStudio.contextLength) > Number(before));
  });

  test("it loads a model with less room when LM Studio can't give it more", async (context) => {
    const { lmStudio, ask, unloads } = await start(context);
    const { signal } = new AbortController();
    await ask(signal);
    const before = lmStudio.contextLength;
    lmStudio.contextInMemory = Number(before);
    for (const _ of ["first batch", "second batch"])
      assert.deepEqual(await ask(signal, undefined, true), ["bulk", "bulk"]);
    assert.equal(unloads().length, 1);
    assert.equal(lmStudio.contextLength, before);
    assert.equal(lmStudio.copies, 2);
  });

  test("a token opens an LM Studio that asks for one", async (context) => {
    const { lmStudio, ask } = await start(context);
    const token = "sk-lm-abcdEFGH:abcdefghijKLMNOP1234";
    assert.ok(isLmStudioToken(token));
    lmStudio.token = token;
    const { signal } = new AbortController();
    assert.deepEqual(await ask(signal, token), ["bulk", "bulk"]);
    await assert.rejects(ask(signal), { code: "lm_studio_locked" });
    await assert.rejects(ask(signal, token.replace("1234", "4321")), {
      code: "lm_studio_token_refused",
    });
    await settle();
    // One that LM Studio didn't ask for does no harm.
    lmStudio.token = null;
    assert.deepEqual(await ask(signal, token), ["bulk", "bulk"]);
  });

  test("a token in the environment is never used", async (context) => {
    const { lmStudio, ask } = await start(context);
    const previous = process.env.LM_API_TOKEN;
    context.after(() => {
      if (previous === undefined) delete process.env.LM_API_TOKEN;
      else process.env.LM_API_TOKEN = previous;
    });
    const { signal } = new AbortController();
    // The SDK throws at the second, which other programs use as a placeholder.
    for (const token of ["sk-lm-abcdEFGH:abcdefghijKLMNOP1234", "lm-studio"]) {
      process.env.LM_API_TOKEN = token;
      assert.deepEqual(await ask(signal), ["bulk", "bulk"], token);
    }
    assert.ok(lmStudio.callers.length > 0);
    for (const caller of lmStudio.callers) assert.match(caller, /^guest:/);
  });

  test("the SDK takes the tokens that Sift does, and no others", async (context) => {
    const { lmStudio } = await start(context);
    for (const token of [
      "sk-lm-abcdEFGH:abcdefghijKLMNOP1234",
      "sk-lm-abcdEFGH",
      "sk-lm-abcdEFGH:abcdefghijKLMNOP1234 ",
      "abcdEFGH:abcdefghijKLMNOP1234",
      "sk-ant-test",
    ]) {
      const connect = () => connectToLmStudio(lmStudio.address, token);
      if (isLmStudioToken(token)) assert.doesNotThrow(connect, token);
      else assert.throws(connect, /valid LM Studio API token/, token);
    }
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
