import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { createFetcher } from "../src/core/http.js";
import { normalize } from "../src/core/mail.js";
import { createMockMailbox } from "../src/core/mailbox-mock.js";
import { answerSchema } from "../src/sorting/categories.js";
import { createLmStudioChat, lmStudioPorts } from "../src/sorting/lm-studio.js";
import { roomFor } from "../src/sorting/local-chat.js";
import { defaultSettings } from "../src/sorting/settings.js";
import { createFakeModels } from "./fake-models.js";
import { captureLogs, recordText } from "./log-capture.js";

const model = defaultSettings.lmStudioChatModel;
const rightToken = "sk-lm-abcdEFGH:abcdefghijKLMNOP1234";
const wrongToken = "sk-lm-abcdEFGH:4321PONMLKjihgfedcba";
const { messages } = await createMockMailbox().unread();
const emails = messages.slice(0, 3).map(normalize);

/** LM Studio, open, and an engine that uses it. */
function open() {
  const models = createFakeModels();
  models.lmStudio = true;
  models.answer = (asked) =>
    JSON.stringify(
      Object.fromEntries(asked.map(({ number }) => [number, "receipt"])),
    );
  const usage = [];
  const { ask } = createLmStudioChat({
    fetcher: createFetcher({ fetch: models.fetch }),
    connect: models.connectToLmStudio,
    onAnswer: (each) => usage.push(each),
  });
  return {
    models,
    usage,
    /** @param {Partial<import("../src/sorting/sorter.js").AskOptions>} [options] */
    ask: (options) =>
      ask(emails, {
        model,
        preferences: "",
        thinking: false,
        signal: new AbortController().signal,
        ...options,
      }),
  };
}

suite("LM Studio", () => {
  test("a language model on this computer answers in JSON, without thinking", async () => {
    const { models, usage, ask } = open();
    assert.deepEqual(await ask(), ["receipt", "receipt", "receipt"]);
    const [{ body, to }, ...others] = models.prompts;
    assert.equal(to, "lm-studio");
    assert.deepEqual(others, []);
    assert.equal(body.model, "google/gemma-4-e4b-qat");
    assert.equal(body.enableThinking, false);
    // Some models, such as Muse Glimmer 1.5, think unless they have no room to.
    assert.equal(body.reasoningBudget, 0);
    assert.equal(body.maxTokens, 1000);
    assert.equal(body.temperature, 0);
    assert.deepEqual(body.structured, {
      type: "json",
      jsonSchema: answerSchema(emails.length),
    });
    const [{ milliseconds, ...rest }] = usage;
    assert.ok(milliseconds >= 0);
    assert.deepEqual(rest, { model, emails: 3, input: 300, output: 50 });
    assert.equal(models.lmStudioConnections, 0, "the connection is closed");
  });

  test("a model that only answers after thinking may think", async () => {
    // LM Studio names the same model differently in each format.
    for (const architecture of ["gpt_oss", "gpt-oss"]) {
      const { models, ask } = open();
      models.architecture = architecture;
      await ask();
      const [{ body }] = models.prompts;
      assert.equal(body.enableThinking, false, architecture);
      assert.equal("reasoningBudget" in body, false, architecture);
    }
    const { models, ask } = open();
    models.architecture = undefined;
    await ask();
    assert.equal(models.prompts[0].body.reasoningBudget, 0, "not known");
  });

  test("a model asked to think has no limit but the room for it", async () => {
    const { models, ask } = open();
    assert.deepEqual(await ask({ thinking: true }), [
      "receipt",
      "receipt",
      "receipt",
    ]);
    const [{ body }] = models.prompts;
    assert.equal(body.enableThinking, true);
    assert.equal("reasoningBudget" in body, false);
    const { contextLength, maxAnswerTokens } = roomFor(true);
    assert.equal(body.maxTokens, maxAnswerTokens);
    assert.equal(models.loads[0].options.config.contextLength, contextLength);
  });

  test("a model that Sift loaded with less room is loaded again to think", async () => {
    const { models, ask } = open();
    await ask();
    assert.equal(models.loaded?.contextLength, roomFor(false).contextLength);
    const answers = await ask({ thinking: true });
    assert.deepEqual(answers, ["receipt", "receipt", "receipt"]);
    assert.equal(models.unloads, 1);
    assert.equal(models.loaded?.contextLength, roomFor(true).contextLength);
    // That is room enough for the rest of the mail, and for not thinking.
    await ask({ thinking: true });
    await ask();
    assert.equal(models.unloads, 1);
    assert.equal(models.prompts.length, 4);
  });

  test("a model that the user loaded is used as it is, even to think", async () => {
    const { models, ask } = open();
    const loaded = { contextLength: 4096, ttlMs: null };
    models.loaded = loaded;
    for (const thinking of [false, true])
      assert.deepEqual(await ask({ thinking }), [
        "receipt",
        "receipt",
        "receipt",
      ]);
    assert.equal(models.loaded, loaded);
    assert.equal(models.unloads, 0);
  });

  test("a model with little room of its own thinks in what it has", async () => {
    const { models, ask } = open();
    const [here] = models.downloaded;
    models.downloaded = [{ ...here, maxContextLength: 12000 }];
    for (const thinking of [false, true, true])
      assert.deepEqual(await ask({ thinking }), [
        "receipt",
        "receipt",
        "receipt",
      ]);
    assert.equal(models.loaded?.contextLength, 12000);
    assert.equal(models.unloads, 1);
  });

  test("a model thinks in less room if there is no memory for more", async () => {
    const { models, ask } = open();
    const least = roomFor(false).contextLength;
    models.contextInMemory = least;
    const answers = ["receipt", "receipt", "receipt"];
    assert.deepEqual(await ask({ thinking: true }), answers);
    assert.equal(models.loaded?.contextLength, least);
    assert.equal(models.unloads, 0);
  });

  test("a model that can't be loaded with more room is not lost, nor tried for each batch", async () => {
    const { models, ask } = open();
    const least = roomFor(false).contextLength;
    models.contextInMemory = least;
    const answers = ["receipt", "receipt", "receipt"];
    for (const thinking of [false, true, true, true])
      assert.deepEqual(await ask({ thinking }), answers);
    assert.equal(models.loaded?.contextLength, least);
    assert.equal(models.unloads, 1);
    // LM Studio unloads a model that nobody uses. By then, there may be memory.
    models.loaded = null;
    models.contextInMemory = Infinity;
    assert.deepEqual(await ask({ thinking: true }), answers);
    assert.equal(models.loaded?.contextLength, roomFor(true).contextLength);
  });

  test("each model that got less room is remembered", async () => {
    const { models, ask } = open();
    const [here] = models.downloaded;
    const other = { ...here, modelKey: "other/model", variants: [] };
    models.downloaded = [here, other];
    models.contextInMemory = roomFor(false).contextLength;
    await ask({ thinking: true });
    const first = models.loaded;
    // LM Studio can keep both in memory.
    models.loaded = null;
    await ask({ thinking: true, model: other.modelKey });
    const second = models.loaded;
    assert.notDeepEqual(first, second);
    models.loaded = first;
    await ask({ thinking: true });
    models.loaded = second;
    await ask({ thinking: true, model: other.modelKey });
    assert.equal(models.unloads, 0);
  });

  test("a model that can't be loaded at all stops the run", async () => {
    for (const thinking of [false, true]) {
      const { models, ask } = open();
      models.contextInMemory = 0;
      await assert.rejects(ask({ thinking }), { code: "lm_studio_failed" });
      assert.deepEqual(models.prompts, []);
      assert.deepEqual(
        models.loads.map(({ options }) => options.config.contextLength),
        thinking ? [16384, 8192] : [8192],
      );
    }
  });

  test("stopping while a model loads doesn't load it again", async () => {
    const { models, ask } = open();
    const stopping = new AbortController();
    const reason = new Error("stopped on purpose");
    Object.defineProperty(models, "contextInMemory", {
      get() {
        stopping.abort(reason);
        return 0;
      },
    });
    const capture = await captureLogs();
    try {
      await assert.rejects(
        ask({ thinking: true, signal: stopping.signal }),
        reason,
      );
      assert.equal(models.loads.length, 1);
      assert.deepEqual(
        capture.find("sorting", ({ level }) => level === "warning"),
        [],
      );
    } finally {
      await capture.stop();
    }
  });

  test("a model is only ever asked for on this computer", async () => {
    const { models, ask } = open();
    const [here] = models.downloaded;
    // LM Link lists the same model on another device, before this one's.
    models.downloaded = [{ ...here, deviceIdentifier: "other" }, here];
    await ask();
    const [{ address, modelKey, options }] = models.loads;
    assert.equal(address, `ws://127.0.0.1:${lmStudioPorts[0]}`);
    assert.equal(modelKey, model);
    assert.equal(options.deviceIdentifier, null);
    assert.equal(options.config.contextLength, 8192);
    assert.ok(options.ttl > 0, "it doesn't stay in memory for ever");
  });

  test("no mail goes to a model on another device", async () => {
    const { models, ask } = open();
    const [here] = models.downloaded;
    models.downloaded = [{ ...here, deviceIdentifier: "other" }];
    await assert.rejects(ask(), { code: "lm_studio_model_remote" });
    assert.deepEqual(models.loads, []);
    // Even if LM Studio does what it was asked not to.
    models.downloaded = [here];
    models.loadedOn = "other";
    await assert.rejects(ask(), { code: "lm_studio_model_remote" });
    assert.deepEqual(models.prompts, []);
    assert.equal(models.lmStudioConnections, 0);
  });

  test("a model that can't sort mail is refused, and so is a missing one", async () => {
    const { models, ask } = open();
    await assert.rejects(ask({ model: "someone/else" }), {
      code: "lm_studio_model_missing",
    });
    const [here] = models.downloaded;
    for (const type of ["embedding", "decision"]) {
      models.downloaded = [{ ...here, type }];
      await assert.rejects(ask(), { code: "lm_studio_model_not_chat" });
    }
    assert.deepEqual(models.loads, []);
    assert.deepEqual(models.prompts, []);
  });

  test("a variant of a model can be named", async () => {
    const { models, ask } = open();
    await ask({ model: `${model}@q4_0` });
    assert.equal(models.loads[0].modelKey, `${model}@q4_0`);
  });

  test("LM Studio is found on any of its ports, past other programs", async () => {
    const { models, ask } = open();
    models.lmStudioPort = lmStudioPorts[2];
    const [first, second] = lmStudioPorts.map(String);
    const { ask: askPast } = createLmStudioChat({
      fetcher: createFetcher({
        fetch: async (address, options) => {
          const { port } = new URL(address);
          if (port === first) return new Response("<h1>Not here</h1>");
          if (port === second) return Response.json(null, { status: 404 });
          return models.fetch(address, options);
        },
      }),
      connect: models.connectToLmStudio,
    });
    const { signal } = new AbortController();
    await askPast(emails, { model, preferences: "", thinking: false, signal });
    assert.equal(models.loads[0].address, `ws://127.0.0.1:${lmStudioPorts[2]}`);
    models.lmStudio = false;
    await assert.rejects(ask(), { code: "lm_studio_offline" });
  });

  test("LM Studio may run without a window, but Bionic is never used", async () => {
    const { models, ask } = open();
    models.lmStudioApp = "daemon";
    assert.deepEqual(await ask(), ["receipt", "receipt", "receipt"]);
    models.lmStudioApp = "bionic";
    models.prompts.length = 0;
    models.loads.length = 0;
    await assert.rejects(ask(), { code: "lm_studio_offline" });
    assert.deepEqual(models.loads, []);
    assert.deepEqual(models.prompts, []);
  });

  test("an answer that LM Studio takes for thinking still counts", async () => {
    const { models, ask } = open();
    models.answersAsThinking = true;
    assert.deepEqual(await ask(), ["receipt", "receipt", "receipt"]);
  });

  test("emails too long for the model get no answer, and other failures stop the run", async () => {
    const { models, usage, ask } = open();
    models.tokensOf = () => 9000;
    assert.deepEqual(await ask(), [null, null, null]);
    assert.deepEqual(usage, []);
    models.lmStudioErrorOf = () => new Error("The model has crashed");
    // LM Studio can count a token or two fewer than the model does.
    models.tokensOf = () => 8190;
    assert.deepEqual(await ask(), [null, null, null]);
    models.tokensOf = () => 8000;
    await assert.rejects(ask(), { code: "lm_studio_failed" });
    assert.equal(models.lmStudioConnections, 0);
  });

  test("emails that leave no room for an answer are too long as well", async () => {
    const capture = await captureLogs();
    try {
      const { models, ask } = open();
      models.tokensOf = () => 8180;
      assert.deepEqual(await ask(), [null, null, null]);
      const text = capture.records.map(recordText).join("\n");
      assert.match(text, /LM Studio refused several emails: too long/);
    } finally {
      await capture.stop();
    }
  });

  test("LM Studio gets a token only if there is one, and says if it wants another", async () => {
    const { models, ask } = open();
    await ask();
    assert.deepEqual(models.lmStudioTokens, [undefined]);
    models.lmStudioToken = rightToken;
    await assert.rejects(ask(), { code: "lm_studio_locked" });
    await assert.rejects(ask({ apiKey: wrongToken }), {
      code: "lm_studio_token_refused",
    });
    assert.deepEqual(models.prompts.length, 1, "nothing more was sent");
    await ask({ apiKey: rightToken });
    assert.equal(models.lmStudioTokens.at(-1), rightToken);
    assert.equal(models.lmStudioConnections, 0);
  });

  test("stopping doesn't wait for LM Studio, and is not a failure", async () => {
    const { models, ask } = open();
    const stopping = new AbortController();
    const reason = new Error("stopped on purpose");
    // It never answers, even though it was told to stop.
    models.answer = () => {
      stopping.abort(reason);
      return new Promise(() => {});
    };
    await assert.rejects(ask({ signal: stopping.signal }), reason);
    // Once stopped, nothing more is asked.
    const loads = models.loads.length;
    await assert.rejects(ask({ signal: stopping.signal }), reason);
    assert.equal(models.loads.length, loads);
    assert.equal(models.prompts.length, 1);
  });
});
