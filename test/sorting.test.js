import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Conf from "conf";
import { createCredentialStore } from "../src/auth/credential-store.js";
import { createFetcher } from "../src/core/http.js";
import { createFormatter } from "../src/core/logging.js";
import { normalize } from "../src/core/mail.js";
import { createMockMailbox } from "../src/core/mailbox-mock.js";
import { createMemoryStore, createStores } from "../src/core/stores.js";
import {
  categories,
  describeEmail,
  readAnswer,
} from "../src/sorting/categories.js";
import { createClaude } from "../src/sorting/claude.js";
import { createDecider } from "../src/sorting/decision.js";
import { createJev, jevModel } from "../src/sorting/jev.js";
import { createLmStudioChat } from "../src/sorting/lm-studio.js";
import { roomFor } from "../src/sorting/local-chat.js";
import {
  createOllamaCalls,
  createOllamaChat,
  createOllamaDecision,
} from "../src/sorting/ollama.js";
import {
  createSettingsStore,
  defaultSettings,
} from "../src/sorting/settings.js";
import { createSorter } from "../src/sorting/sorter.js";
import {
  categoryNames,
  inCategory,
  mostPressing,
  nextCategory,
} from "../ui/sorting.js";
import { createFakeModels } from "./fake-models.js";
import { githubInbox } from "./github-inbox.js";
import { captureLogs, recordText } from "./log-capture.js";
import { createTestCipher } from "./test-cipher.js";

const claudeKey = "sk-ant-test-key";
const jevKey = "jev-test-key";
const lmStudioToken = "sk-lm-abcdEFGH:abcdefghijKLMNOP1234";
const account = "me@example.com";
/** Sorting turned on, with an Ollama language model. */
const useOllama = { ...defaultSettings, enabled: true };
const useDecision = { ...useOllama, provider: "ollamaDecision" };
const useLmStudio = { ...useOllama, provider: "lmStudioChat" };
const useClaude = {
  ...useOllama,
  provider: "claude",
  claudeKey,
  consent: true,
};
const useJev = { ...useOllama, provider: "jev", jevKey, consent: true };

/**
 * Set environment variables for one test, and put back what was there.
 *
 * @param {import("node:test").TestContext} context
 * @param {Record<string, string>} variables
 */
function setEnvironment(context, variables) {
  const previous = Object.keys(variables).map((name) => [
    name,
    process.env[name],
  ]);
  Object.assign(process.env, variables);
  context.after(() => {
    for (const [name, value] of previous)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
}

/** Hold a language model's answers until released, then sort everything. */
function holdAnswers(models) {
  const { promise, resolve: release } = Promise.withResolvers();
  models.answer = async (emails) => {
    await promise;
    return JSON.stringify(
      Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
    );
  };
  return release;
}

/** No category for the one sample email about coffee, and bulk for the rest. */
const sortedUnlessCoffee = (subject) =>
  /Coffee/.test(subject) ? "none" : "bulk";
const withoutCoffee = (emails) =>
  JSON.stringify(
    Object.fromEntries(
      emails.map(({ number, subject }) => [
        number,
        sortedUnlessCoffee(subject),
      ]),
    ),
  );

/** Sorting as one installation has it, with the sample inbox. */
async function install(context, cipher = createTestCipher()) {
  const directory = await mkdtemp(join(tmpdir(), "sift-sorting-"));
  context.after(() => rm(directory, { recursive: true, maxRetries: 5 }));
  const models = createFakeModels();
  models.ollama = true;
  models.lmStudio = true;
  // Retries happen at once, so that tests of them stay quick.
  const fetcher = createFetcher({ fetch: models.fetch, sleep: async () => {} });
  const mailbox = createMockMailbox();
  const { messages } = await mailbox.unread();
  return {
    directory,
    models,
    mailbox,
    messages,
    /**
     * @param {object} [options]
     * @param {object} [options.use] A change of settings to make first.
     * @param {(section: import("../src/core/stores.js").Section) =>
     *   import("../src/core/stores.js").Section} [options.settingsSection]
     *   Stands in for where the settings are kept.
     * @param {Record<string, import("../src/sorting/sorter.js").Provider>} [options.providers]
     *   Replace some of the real providers.
     */
    async start({
      use,
      settingsSection = (section) => section,
      providers = {},
    } = {}) {
      const stores = createStores({
        openStore: (name, options) =>
          new Conf({ ...options, configName: name, cwd: directory }),
      });
      const sorter = createSorter({
        settingsStore: createSettingsStore(
          settingsSection(stores.section("sorting")),
        ),
        keyStore: createCredentialStore({
          slot: stores.slot("sorting"),
          cipher,
        }),
        providers: {
          ollamaChat: createOllamaChat({ fetcher }),
          ollamaDecision: createOllamaDecision({ fetcher }),
          lmStudioChat: createLmStudioChat({
            fetcher,
            connect: models.connectToLmStudio,
          }),
          claude: createClaude({ fetcher }),
          jev: createJev({ fetcher }),
          ...providers,
        },
      });
      await sorter.restore();
      if (use) await sorter.configure(use, account);
      return sorter;
    },
    /** Sort until there is nothing left to do. */
    async settle(sorter, some = messages, options = { account, retry: true }) {
      let state = sorter.sort(mailbox, some, options);
      while (state.enabled && !state.problem && state.sorted < state.total) {
        await delay(5);
        state = sorter.sort(mailbox, some, { account });
      }
      return state;
    },
  };
}

suite("sorting", () => {
  test("a fresh install sorts nothing and asks no model", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    assert.equal((await sorter.describe()).enabled, false);
    const state = await settle(sorter);
    assert.equal(state.enabled, false);
    assert.equal(state.sorted, 0);
    assert.equal(models.prompts.length, 0);
  });

  test("turning on an Ollama language model sorts with the default one", async (context) => {
    const { models, messages, start, settle } = await install(context);
    const state = await settle(await start({ use: useOllama }));
    assert.equal(state.sorted, 40);
    const coffee = messages.find(({ id }) => id === "mock-6-0");
    assert.equal(state.categories[coffee?.id ?? ""], "important");
    assert.equal(state.categories["mock-0-0"], "bulk");
    assert.ok(models.prompts.every(({ to }) => to === "ollama"));
    const [{ body }] = models.prompts;
    assert.equal(body.model, "gemma4:e4b-it-qat");
    assert.equal(body.think, false);
    assert.doesNotMatch(JSON.stringify(body), /Take your time/, "full text");
  });

  test("an Ollama language model thinks only if the user asks", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: { ...useOllama, thinking: true } });
    assert.equal((await settle(sorter)).sorted, 40);
    const [{ body }] = models.prompts;
    // Asking a model that can't think to do so is an error, so Sift leaves each
    // to its own habit.
    assert.equal("think" in body, false);
    const { contextLength, maxAnswerTokens } = roomFor(true);
    assert.equal(body.options.num_ctx, contextLength);
    assert.equal(body.options.num_predict, maxAnswerTokens);
    models.prompts.length = 0;
    await sorter.configure(useOllama, account);
    assert.equal((await settle(sorter)).sorted, 40);
    assert.equal(models.prompts[0].body.think, false);
    assert.equal(models.prompts[0].body.options.num_predict, 1000);
  });

  test("Muse Glimmer in Ollama is told that it has already thought", async (context) => {
    const { models, start, settle } = await install(context);
    const levels = ["low", "medium", "high", "xhigh"];
    /** The last message of the first request, for a model described like this. */
    const lastMessage = async (shown, use = useOllama) => {
      models.shown = shown;
      models.prompts.length = 0;
      const sorter = await start({ use });
      assert.equal((await settle(sorter)).sorted, 40);
      return models.prompts[0].body.messages.at(-1);
    };
    const muse = {
      renderer: "glimmer-1.5",
      thinking: { values: levels, default: "xhigh" },
    };
    const { role, content, thinking } = await lastMessage(muse);
    assert.deepEqual({ role, content }, { role: "assistant", content: "" });
    assert.ok(thinking);
    // Not if it may think, nor if Ollama can turn its thinking off, nor for
    // another model that can't, as each writes a thought in its own way.
    for (const [shown, use] of [
      [muse, { ...useOllama, thinking: true }],
      [
        {
          renderer: "glimmer",
          thinking: { values: [false, ...levels], default: "high" },
        },
      ],
      [{ renderer: "harmony", thinking: { values: levels, default: "low" } }],
      [{}],
    ])
      assert.equal((await lastMessage(shown, use)).role, "user");
  });

  test("an Ollama that won't describe a model can still sort with it", async (context) => {
    const { models, start, settle } = await install(context);
    models.showStatus = 400;
    const sorter = await start({ use: useOllama });
    assert.equal((await settle(sorter)).sorted, 40);
  });

  test("each message is asked about once", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: useOllama });
    await settle(sorter);
    const asked = models.prompts.length;
    await settle(sorter);
    assert.equal(models.prompts.length, asked);
  });

  test("a stopped Ollama is reported, and tried again on request", async (context) => {
    const { models, mailbox, messages, start, settle } = await install(context);
    models.ollama = false;
    const sorter = await start({ use: useOllama });
    assert.equal((await settle(sorter)).problem?.code, "ollama_offline");
    models.ollama = true;
    assert.ok(
      sorter.sort(mailbox, messages, { account }).problem,
      "not without asking",
    );
    assert.equal((await settle(sorter)).sorted, 40);
  });

  test("Ollama is only used with a model on this computer", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: useOllama });
    models.installed = [];
    assert.equal((await settle(sorter)).problem?.code, "model_missing");
    models.installed = [
      {
        name: defaultSettings.ollamaChatModel,
        remote_host: "https://ollama.com",
      },
    ];
    assert.equal((await settle(sorter)).problem?.code, "model_remote");
    assert.equal(models.prompts.length, 0);
  });

  test("Ollama refuses a decision model for chat, but trusts an older Ollama", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: useOllama });
    const name = defaultSettings.ollamaChatModel;
    models.installed = [{ name, capabilities: ["decision"] }];
    assert.equal((await settle(sorter)).problem?.code, "model_not_chat");
    assert.equal(models.prompts.length, 0);
    models.installed = [{ name }];
    assert.equal((await settle(sorter)).sorted, 40);
  });

  test("a chat model cannot be used to make decisions", async (context) => {
    const { models } = await install(context);
    const { requireLocal } = createOllamaCalls({
      fetcher: createFetcher({ fetch: models.fetch }),
    });
    const { signal } = new AbortController();
    await assert.rejects(
      requireLocal(defaultSettings.ollamaChatModel, "decision", signal),
      { code: "model_not_decision" },
    );
  });

  test("the Ollama decision engine sorts one email per request", async (context) => {
    const { models, messages, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useDecision, account);
    const state = await settle(sorter);
    assert.equal(state.sorted, 40);
    assert.equal(state.categories["mock-6-0"], "important");
    assert.equal(state.categories["mock-0-0"], "bulk");
    assert.equal(models.prompts.length, 40);
    for (const { to, body } of models.prompts) {
      assert.equal(to, "ollama-decision");
      assert.equal(body.model, "pplx-decider-flash:4b");
      assert.equal("number" in body.state, false);
    }
    assert.deepEqual(
      new Set(models.prompts.map(({ body }) => body.state.subject)),
      new Set(messages.map((message) => normalize(message).subject)),
    );
  });

  test("a chat model is refused as a decision model", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useDecision, account);
    models.installed = [
      {
        name: defaultSettings.ollamaDecisionModel,
        capabilities: ["completion"],
      },
    ];
    assert.equal((await settle(sorter)).problem?.code, "model_not_decision");
    assert.equal(models.prompts.length, 0);
  });

  test("each way Ollama can refuse a decision has its own outcome", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useDecision, account);
    for (const [status, code] of [
      [404, "model_missing"],
      [500, "ollama_failed"],
      // Each email alone, such as one longer than the model's context window.
      [400, "answers_unusable"],
      [413, "answers_unusable"],
    ]) {
      models.decisionStatus = Number(status);
      assert.equal((await settle(sorter)).problem?.code, code, `${status}`);
    }
  });

  test("a refusal from Ollama is let go of unread", async () => {
    for (const status of [400, 404, 500]) {
      let cancelled = false;
      const { call } = createOllamaCalls({
        fetcher: createFetcher({
          fetch: async () =>
            new Response(
              new ReadableStream({ cancel: () => void (cancelled = true) }),
              { status },
            ),
        }),
      });
      const { signal } = new AbortController();
      await call("/v1/systemone", signal, {}, { about: "one email" }).catch(
        () => {},
      );
      assert.equal(cancelled, true, String(status));
    }
  });

  test("a batch too long for Ollama is asked about one email at a time", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: useOllama });
    let refusals = 0;
    // The first ten emails are too long together, but not apart.
    models.chatStatusOf = (emails) =>
      emails.length > 1 && refusals++ === 0 ? 400 : 200;
    models.answer = (emails) =>
      JSON.stringify(
        Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
      );
    const state = await settle(sorter);
    assert.equal(state.problem, null);
    assert.equal(Object.keys(state.categories).length, 40);
    // Four batches, and the first again as ten.
    assert.equal(models.prompts.length, 14);
  });

  test("an Ollama that refuses everything is reported, not asked for ever", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: useOllama });
    models.chatStatusOf = () => 400;
    assert.equal((await settle(sorter)).problem?.code, "answers_unusable");
    // Two batches, and five emails alone from each.
    assert.equal(models.prompts.length, 12);
  });

  test("an email too long for Ollama even alone does not stop the rest", async (context) => {
    const { models, messages, start, settle } = await install(context);
    const sorter = await start({ use: useOllama });
    const tooLong = normalize(messages[2]);
    models.chatStatusOf = (emails) =>
      emails.some(({ subject }) => subject === tooLong.subject) ? 413 : 200;
    models.answer = (emails) =>
      JSON.stringify(
        Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
      );
    const state = await settle(sorter);
    assert.equal(state.problem, null);
    assert.equal(state.sorted, 40);
    assert.equal(state.failed, 1);
    assert.equal(state.categories[tooLong.id], undefined);
  });

  test("an email the decision model can't answer is asked about once, and blocks nothing", async (context) => {
    const { models, messages, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useDecision, account);
    const [refused, unknown] = [messages[2], messages[13]].map(normalize);
    // Ollama refuses one, for example as longer than the context window.
    models.decisionStatusOf = ({ subject }) =>
      subject === refused.subject ? 400 : 200;
    models.decide = ({ subject }) =>
      subject === unknown.subject ? "admin" : "bulk";
    const state = await settle(sorter);
    assert.equal(state.problem, null);
    assert.equal(state.sorted, 40);
    assert.equal(Object.keys(state.categories).length, 38);
    for (const { id, subject } of [refused, unknown]) {
      assert.equal(state.categories[id], undefined);
      const asked = models.prompts.filter(
        ({ body }) => body.state.subject === subject,
      );
      assert.equal(asked.length, 1, subject);
    }
    assert.equal(models.prompts.length, 40);
  });

  test("answers carried by an error never reach the logs", async (context) => {
    const { start, settle } = await install(context);
    let sent = 0;
    const decide = createDecider({
      async send() {
        sent++;
        if (sent === 3) throw new Error("not a sorting error");
        return { answers: { category: { choice: "newsletter" } } };
      },
      concurrency: 1,
    });
    const capture = await captureLogs();
    try {
      const sorter = await start({
        providers: {
          ollamaDecision: { batchSize: 10, concurrency: 1, ask: decide },
        },
      });
      await sorter.configure(useDecision, account);
      const state = await settle(sorter);
      assert.equal(state.problem?.code, "unexpected");
      assert.equal(state.sorted, 2, "the answers are still kept");
      const [stopped] = capture.find(
        "sorting",
        ({ level }) => level === "error",
      );
      assert.ok(stopped, "the failure is logged");
      // As the log file and the console write it.
      const format = createFormatter({ colours: false, interactive: false });
      assert.match(format(stopped), /not a sorting error/);
      assert.doesNotMatch(capture.records.map(format).join("\n"), /newsletter/);
    } finally {
      await capture.stop();
    }
  });

  test("a decision run that fails part of the way keeps its answers", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useDecision, account);
    let answered = 0;
    models.decide = () => {
      answered++;
      if (answered === 3) models.decisionStatus = 500;
      return "bulk";
    };
    const failed = await settle(sorter);
    assert.equal(failed.problem?.code, "ollama_failed");
    assert.equal(failed.sorted, 3);
    assert.equal(models.prompts.length, 4);
    models.decisionStatus = 200;
    assert.equal((await settle(sorter)).sorted, 40);
    assert.equal(models.prompts.length, 4 + 37, "none asked about twice");
  });

  test("Claude gets no mail without a key and consent", async (context) => {
    const { models, start } = await install(context);
    const sorter = await start();
    await assert.rejects(
      sorter.configure({ ...useClaude, claudeKey: "" }, account),
      { code: "claude_key_missing" },
    );
    await assert.rejects(
      sorter.configure({ ...useClaude, consent: false }, account),
      { code: "claude_consent_needed" },
    );
    await assert.rejects(sorter.configure(useClaude, null), {
      code: "claude_consent_needed",
    });
    await assert.rejects(
      sorter.configure({ ...useClaude, claudeKey: "a\nb" }, account),
      { code: "claude_key_invalid" },
    );
    assert.equal((await sorter.describe()).provider, "ollamaChat");
    assert.equal(models.prompts.length, 0);
  });

  test("Jev gets no mail without a key and consent", async (context) => {
    const { models, messages, start } = await install(context);
    const sorter = await start();
    await assert.rejects(sorter.configure({ ...useJev, jevKey: "" }, account), {
      code: "jev_key_missing",
    });
    await assert.rejects(
      sorter.configure({ ...useJev, consent: false }, account),
      { code: "jev_consent_needed" },
    );
    await assert.rejects(sorter.configure(useJev, null), {
      code: "jev_consent_needed",
    });
    await assert.rejects(
      sorter.configure({ ...useJev, jevKey: "a\nb" }, account),
      { code: "jev_key_invalid" },
    );
    const described = await sorter.describe();
    assert.equal(described.provider, "ollamaChat");
    assert.equal(described.hasJevKey, false);
    // The engine itself refuses too, rather than send mail without a key.
    await assert.rejects(
      createJev({ fetcher: createFetcher({ fetch: models.fetch }) }).ask(
        messages.slice(0, 3).map(normalize),
        { model: jevModel, signal: new AbortController().signal },
      ),
      { code: "jev_key_missing" },
    );
    assert.equal(models.prompts.length, 0);
  });

  test("Claude sorts with the user's key, whatever the environment says", async (context) => {
    setEnvironment(context, {
      ANTHROPIC_BASE_URL: "https://elsewhere.example",
      ANTHROPIC_AUTH_TOKEN: "someone-elses-token",
      ANTHROPIC_API_KEY: "someone-elses-key",
    });
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useClaude, account);
    assert.equal((await settle(sorter)).sorted, 40);
    for (const { to, body, headers } of models.prompts) {
      assert.equal(to, "claude");
      assert.equal(body.model, "claude-haiku-5-5");
      assert.equal(headers.authorization, `Bearer ${claudeKey}`);
    }
  });

  test("Jev sorts with the user's key and the pinned model, whatever the environment says", async (context) => {
    // What TypeSafe's own SDK would read.
    setEnvironment(context, {
      TYPESAFE_API_KEY: "someone-elses-key",
      TYPESAFE_BASE_URL: "https://elsewhere.example",
      TYPESAFE_DEFAULT_MODEL: "jev-latest",
    });
    const { models, messages, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useJev, account);
    const state = await settle(sorter);
    assert.equal(state.sorted, 40);
    assert.equal(state.categories["mock-6-0"], "important");
    assert.equal(state.categories["mock-0-0"], "bulk");
    assert.equal(models.prompts.length, 40, "one email per request");
    for (const { to, body, headers } of models.prompts) {
      assert.equal(to, "jev");
      assert.equal(body.model, "jev-1.16.0");
      assert.equal(headers.authorization, `Bearer ${jevKey}`);
      assert.equal(headers["content-type"], "application/json");
      assert.equal("number" in body.state, false);
    }
    assert.deepEqual(
      new Set(models.prompts.map(({ body }) => body.state.subject)),
      new Set(messages.map((message) => normalize(message).subject)),
    );
  });

  test("each way Claude can refuse has its own message", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useClaude, account);
    for (const [status, message, code] of [
      [401, "invalid x-api-key", "claude_key_refused"],
      [400, "Your credit balance is too low", "credit_needed"],
      [400, "Something else", "claude_failed"],
    ]) {
      models.claudeStatus = Number(status);
      models.claudeError = String(message);
      assert.equal((await settle(sorter)).problem?.code, code);
    }
  });

  test("each way TypeSafe can refuse has its own message", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useJev, account);
    // Those that concern one email alone come last, as they leave it sorted.
    for (const [status, code] of [
      [401, "jev_key_refused"],
      [403, "jev_key_refused"],
      [429, "jev_busy"],
      [529, "jev_busy"],
      [503, "jev_busy"],
      [404, "jev_failed"],
      [422, "answers_unusable"],
      [400, "answers_unusable"],
    ]) {
      models.jevStatus = Number(status);
      models.prompts.length = 0;
      assert.equal((await settle(sorter)).problem?.code, code, `${status}`);
      const timesAsked = Map.groupBy(
        models.prompts,
        ({ body }) => body.state.subject,
      );
      for (const [subject, asked] of timesAsked)
        assert.ok(asked.length <= 3, `${status}: ${subject} retried twice`);
      // One email refused alone is neither retried nor asked about again.
      if (code === "answers_unusable")
        for (const [subject, asked] of timesAsked)
          assert.equal(asked.length, 1, `${status}: ${subject} asked once`);
    }
    // Start again, as every email now has its answer, even if none.
    await sorter.configure({ ...useJev, enabled: false }, account);
    await sorter.configure(useJev, account);
    models.jevStatus = 200;
    models.typesafe = false;
    assert.equal((await settle(sorter)).problem?.code, "jev_offline");
  });

  test("agreeing to Claude does not cover Jev", async (context) => {
    const { models, mailbox, messages, start } = await install(context);
    const sorter = await start();
    await sorter.configure(useClaude, account);
    await assert.rejects(
      sorter.configure({ ...useJev, consent: false }, account),
      { code: "jev_consent_needed" },
    );
    await sorter.configure(useJev, account);
    for (const other of ["you@example.com", null])
      assert.equal(
        sorter.sort(mailbox, messages, { account: other, retry: true }).problem
          ?.code,
        "jev_consent_needed",
      );
    // Nor the other way round.
    await assert.rejects(
      sorter.configure({ ...useClaude, consent: false }, account),
      { code: "claude_consent_needed" },
    );
    // Nor when the settings file changes the provider behind Sift's back.
    await sorter.configure({ ...useClaude, jevKey }, account);
    const edited = await start({
      settingsSection: ({ read, write }) => ({
        read: () => ({ .../** @type {object} */ (read()), provider: "jev" }),
        write,
      }),
    });
    assert.equal((await edited.describe()).provider, "jev");
    assert.equal(
      edited.sort(mailbox, messages, { account, retry: true }).problem?.code,
      "jev_consent_needed",
    );
    assert.equal(models.prompts.length, 0);
  });

  test("the keys are encrypted, kept, never shown, and can be forgotten", async (context) => {
    const { directory, start } = await install(context);
    await (
      await start()
    ).configure({ ...useClaude, jevKey, lmStudioToken }, account);
    for (const name of await readdir(directory)) {
      const contents = await readFile(join(directory, name));
      for (const key of [claudeKey, jevKey, lmStudioToken])
        assert.ok(!contents.includes(key), name);
    }
    const sorter = await start();
    const described = await sorter.describe();
    assert.equal(described.hasClaudeKey, true);
    assert.equal(described.hasJevKey, true);
    assert.equal(described.hasLmStudioToken, true);
    assert.equal(described.provider, "claude");
    for (const key of [claudeKey, jevKey, lmStudioToken])
      assert.ok(!JSON.stringify(described).includes(key));
    await sorter.configure({ ...useOllama, forgetClaudeKey: true }, account);
    const afterClaude = await (await start()).describe();
    assert.equal(afterClaude.hasClaudeKey, false);
    assert.equal(afterClaude.hasJevKey, true);
    await sorter.configure({ ...useOllama, forgetJevKey: true }, account);
    const afterJev = await (await start()).describe();
    assert.equal(afterJev.hasJevKey, false);
    // The last of them is enough to keep the file.
    assert.equal(afterJev.hasLmStudioToken, true);
    await sorter.configure(
      { ...useOllama, forgetLmStudioToken: true },
      account,
    );
    assert.equal((await (await start()).describe()).hasLmStudioToken, false);
  });

  test("each engine is given its own key, and no other", async (context) => {
    const { start, settle } = await install(context);
    const own = {
      ollamaChat: undefined,
      ollamaDecision: undefined,
      lmStudioChat: lmStudioToken,
      claude: claudeKey,
      jev: jevKey,
    };
    const given = {};
    const providers = Object.fromEntries(
      Object.keys(own).map((name) => [
        name,
        {
          batchSize: 100,
          async ask(emails, { apiKey }) {
            given[name] = apiKey;
            return emails.map(() => "bulk");
          },
        },
      ]),
    );
    const sorter = await start({ providers });
    // Every key is saved before any engine is asked.
    const saved = { claudeKey, jevKey, lmStudioToken };
    await sorter.configure({ ...useOllama, enabled: false, ...saved }, account);
    for (const provider of Object.keys(own)) {
      await sorter.configure(
        { ...useOllama, provider, consent: true },
        account,
      );
      assert.equal((await settle(sorter)).problem, null, provider);
    }
    assert.deepEqual(given, own);
  });

  test("LM Studio's token is optional, and is kept until forgotten", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start({ use: useLmStudio });
    assert.equal((await sorter.describe()).hasLmStudioToken, false);
    assert.equal((await settle(sorter)).problem, null);
    assert.deepEqual([...new Set(models.lmStudioTokens)], [undefined]);
    // Now it asks for one.
    models.lmStudioToken = lmStudioToken;
    await sorter.configure({ ...useLmStudio, preferences: "New" }, account);
    assert.equal((await settle(sorter)).problem?.code, "lm_studio_locked");
    await assert.rejects(
      sorter.configure({ ...useLmStudio, lmStudioToken: "secret" }, account),
      { code: "lm_studio_token_invalid" },
    );
    models.lmStudioTokens.length = 0;
    await sorter.configure(
      { ...useLmStudio, lmStudioToken: ` ${lmStudioToken} ` },
      account,
    );
    const sorted = await settle(sorter);
    assert.equal(sorted.problem, null);
    assert.equal(sorted.sorted, 40);
    assert.deepEqual([...new Set(models.lmStudioTokens)], [lmStudioToken]);
    // Kept for the next start, and when the page leaves the field blank.
    const asked = models.prompts.length;
    await sorter.configure({ ...useLmStudio, lmStudioToken: "" }, account);
    await settle(sorter);
    assert.equal(models.prompts.length, asked, "nothing is sorted again");
    assert.equal((await settle(await start())).problem, null);
    // Forgetting it leaves sorting on, as LM Studio may have stopped asking.
    models.lmStudioToken = null;
    models.lmStudioTokens.length = 0;
    await sorter.configure(
      { ...useLmStudio, forgetLmStudioToken: true },
      account,
    );
    const { enabled, hasLmStudioToken } = await sorter.describe();
    assert.deepEqual(
      { enabled, hasLmStudioToken },
      { enabled: true, hasLmStudioToken: false },
    );
    assert.equal((await settle(sorter)).problem, null);
    assert.deepEqual([...new Set(models.lmStudioTokens)], [undefined]);
  });

  test("saved keys of an older shape, or that no header could carry, are none", async (context) => {
    const { directory, models, mailbox, messages, start } =
      await install(context);
    const keyStore = createCredentialStore({
      slot: createStores({
        openStore: (name, options) =>
          new Conf({ ...options, configName: name, cwd: directory }),
      }).slot("sorting"),
      cipher: createTestCipher(),
    });
    for (const saved of [
      { apiKey: claudeKey, agreedAccount: account },
      {
        claudeKey: `${claudeKey}\n`,
        jevKey: 42,
        lmStudioToken: "sk-lm-short",
        agreed: { provider: "elsewhere", account },
      },
    ]) {
      await keyStore.save(saved);
      const sorter = await start();
      const { hasClaudeKey, hasJevKey, hasLmStudioToken } =
        await sorter.describe();
      assert.deepEqual(
        { hasClaudeKey, hasJevKey, hasLmStudioToken },
        { hasClaudeKey: false, hasJevKey: false, hasLmStudioToken: false },
      );
    }
    // Nor does an agreement with an engine Sift doesn't know count for one.
    await keyStore.save({ jevKey, agreed: { provider: "elsewhere", account } });
    const sorter = await start({
      settingsSection: ({ write }) => ({
        read: () => ({ ...useOllama, provider: "jev" }),
        write,
      }),
    });
    assert.equal((await sorter.describe()).hasJevKey, true);
    assert.equal(
      sorter.sort(mailbox, messages, { account, retry: true }).problem?.code,
      "jev_consent_needed",
    );
    assert.equal(models.prompts.length, 0);
  });

  test("agreeing to send less does not cover what Sift sends now", async (context) => {
    const { directory, models, mailbox, messages, start } =
      await install(context);
    const keyStore = createCredentialStore({
      slot: createStores({
        openStore: (name, options) =>
          new Conf({ ...options, configName: name, cwd: directory }),
      }).slot("sorting"),
      cipher: createTestCipher(),
    });
    const own = githubInbox.find(({ kind }) => kind === "own activity");
    assert.ok(own);
    for (const use of [useClaude, useJev]) {
      const { provider } = use;
      await (await start()).configure(use, account);
      const { credentials } = await keyStore.load();
      const { disclosure, ...earlier } = credentials.agreed;
      assert.equal(typeof disclosure, "number");
      for (const agreed of [
        earlier,
        { ...earlier, disclosure: disclosure - 1 },
      ]) {
        await keyStore.save({ ...credentials, agreed });
        const sorter = await start();
        const waiting = sorter.sort(mailbox, [...messages, own.message], {
          account,
        });
        assert.equal(waiting.problem?.code, `${provider}_consent_needed`);
        // Sift sorts this one itself, so it needs nobody's agreement.
        assert.deepEqual(waiting.categories, {
          [own.message.id]: "notification",
        });
        // Agreeing again, with nothing else changed, is enough.
        await sorter.configure(use, account);
        assert.equal(
          sorter.sort(mailbox, [], { account, retry: true }).problem,
          null,
        );
      }
    }
    assert.equal(models.prompts.length, 0);
  });

  test("a key typed for another engine is still saved", async (context) => {
    const { start } = await install(context);
    await (await start()).configure({ ...useOllama, jevKey }, account);
    const described = await (await start()).describe();
    assert.equal(described.provider, "ollamaChat");
    assert.equal(described.hasJevKey, true);
    assert.equal(described.hasClaudeKey, false);
  });

  test("a wrong token for LM Studio doesn't stop another engine", async (context) => {
    const { models, start, settle } = await install(context);
    models.lmStudioToken = lmStudioToken;
    const sorter = await start({ use: useOllama });
    // Typed for later, and LM Studio shows a token only once.
    await sorter.configure({ ...useOllama, lmStudioToken }, account);
    for (const change of [useOllama, { ...useLmStudio, enabled: false }]) {
      const wrong = { ...change, lmStudioToken: "secret" };
      await sorter.configure(wrong, account);
      const { provider, enabled } = await sorter.describe();
      assert.deepEqual(
        { provider, enabled },
        { provider: change.provider, enabled: change.enabled },
      );
    }
    // The one that was saved is still there.
    await sorter.configure(useLmStudio, account);
    assert.equal((await settle(sorter)).problem, null);
    assert.deepEqual([...new Set(models.lmStudioTokens)], [lmStudioToken]);
  });

  test("settings that fail to load do not lose the saved keys", async () => {
    const keyStore = createCredentialStore({
      slot: createStores({ openStore: createMemoryStore }).slot("sorting"),
      cipher: createTestCipher(),
    });
    await keyStore.save({ jevKey });
    const sorter = createSorter({
      settingsStore: {
        load: async () => {
          throw new Error("unreadable settings");
        },
        save: async () => {},
      },
      keyStore,
      providers: /** @type {any} */ ({}),
    });
    await assert.rejects(sorter.restore(), /unreadable settings/);
    const described = await sorter.describe();
    assert.equal(described.enabled, false);
    assert.equal(described.hasJevKey, true);
    await sorter.configure({ ...useOllama, claudeKey }, account);
    const { credentials } = await keyStore.load();
    assert.deepEqual(credentials, { claudeKey, jevKey });
  });

  test("Jev taking too long is busy, unless sorting was stopped", async () => {
    const tooSlow = async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    };
    const { messages } = await createMockMailbox().unread();
    const ask = (fetchWithBackoff, { signal } = new AbortController()) =>
      createJev({ fetcher: { fetchWithBackoff } }).ask(
        messages.slice(0, 1).map(normalize),
        { model: jevModel, apiKey: jevKey, preferences: "", signal },
      );
    await assert.rejects(ask(tooSlow), { code: "jev_busy" });
    // The time can also run out while the answer is still arriving.
    await assert.rejects(
      ask(async () =>
        Object.assign(new Response("{}"), { json: () => tooSlow() }),
      ),
      { code: "jev_busy" },
    );
    const stopping = new AbortController();
    await assert.rejects(
      ask(async () => {
        stopping.abort();
        return tooSlow();
      }, stopping),
      { name: "AbortError" },
    );
  });

  test("turning sorting off lasts, and sends nothing", async (context) => {
    const { directory, models, start, settle } = await install(context);
    await (
      await start({ use: useOllama })
    ).configure({ ...defaultSettings, enabled: false }, account);
    assert.equal((await settle(await start())).enabled, false);
    // On again, so that only the damage can turn it off.
    await (await start()).configure(useOllama, account);
    assert.equal((await (await start()).describe()).enabled, true);
    await writeFile(join(directory, "preferences.json"), "{ damaged");
    assert.equal((await settle(await start())).enabled, false);
    assert.equal(models.prompts.length, 0);
  });

  test("Off takes effect even when another field is invalid", async (context) => {
    for (const [field, value, code] of [
      ["ollamaChatModel", "", "settings_invalid"],
      ["jevKey", "a\nb", "jev_key_invalid"],
    ]) {
      const { models, mailbox, messages, start, settle } =
        await install(context);
      const release = holdAnswers(models);
      const sorter = await start({ use: useOllama });
      sorter.sort(mailbox, messages, { account });
      while (!models.prompts.length) await delay(1);
      await assert.rejects(
        sorter.configure(
          { ...useOllama, enabled: false, [field]: value },
          account,
        ),
        { code },
      );
      release();
      await delay(30);
      // The first of several batches, so there was more to send.
      assert.equal(models.prompts.length, 1, field);
      assert.equal((await sorter.describe()).enabled, false, field);
      assert.equal((await settle(await start())).enabled, false, field);
      assert.equal(models.prompts.length, 1, field);
    }
  });

  test("a refused Off still ends the agreement to send mail away", async (context) => {
    const { directory, start } = await install(context);
    const sorter = await start({ use: useClaude });
    await assert.rejects(
      sorter.configure(
        { ...useClaude, enabled: false, jevKey: "a\nb" },
        account,
      ),
      { code: "jev_key_invalid" },
    );
    const keyStore = createCredentialStore({
      slot: createStores({
        openStore: (name, options) =>
          new Conf({ ...options, configName: name, cwd: directory }),
      }).slot("sorting"),
      cipher: createTestCipher(),
    });
    assert.deepEqual((await keyStore.load()).credentials, { claudeKey });
  });

  test("an Off that cannot be saved still ends the agreement", async (context) => {
    const { start, settle } = await install(context);
    await start({ use: useClaude });
    const sorter = await start({
      settingsSection: (section) => ({
        read: section.read,
        write() {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        },
      }),
    });
    await assert.rejects(
      sorter.configure({ ...useClaude, enabled: false }, account),
      { code: "not_saved" },
    );
    // The next start still finds sorting on, but may not send anything.
    const restarted = await start();
    assert.equal((await restarted.describe()).enabled, true);
    assert.equal(
      (await settle(restarted)).problem?.code,
      "claude_consent_needed",
    );
  });

  test("Off saves the other fields it was given", async (context) => {
    const { start } = await install(context);
    const sorter = await start({ use: useOllama });
    const changes = {
      enabled: false,
      ollamaChatModel: "other:1b",
      preferences: "Everything is bulk.",
    };
    await sorter.configure({ ...useOllama, ...changes }, account);
    const { enabled, ollamaChatModel, preferences } = await (
      await start()
    ).describe();
    assert.deepEqual({ enabled, ollamaChatModel, preferences }, changes);
  });

  test("nothing more is sent once the mailbox closes or settings change", async (context) => {
    for (const stop of [
      ({ mailbox }) => mailbox.close(),
      ({ sorter }) =>
        sorter.configure({ ...defaultSettings, enabled: false }, account),
    ]) {
      const { models, mailbox, messages, start } = await install(context);
      const release = holdAnswers(models);
      const sorter = await start({ use: useOllama });
      sorter.sort(mailbox, messages, { account });
      while (!models.prompts.length) await delay(1);
      await stop({ mailbox, sorter });
      release();
      await delay(30);
      // The first of several batches, so there was more to send.
      assert.equal(models.prompts.length, 1);
    }
  });

  test("one message that spoils an answer does not spoil the rest", async (context) => {
    const { models, start, settle } = await install(context);
    models.answer = (emails) =>
      emails.some(({ subject }) => /Coffee/.test(subject))
        ? "I will not."
        : JSON.stringify(
            Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
          );
    const {
      sorted,
      categories: given,
      problem,
    } = await settle(await start({ use: useOllama }));
    assert.equal(problem, null);
    assert.equal(sorted, 40);
    assert.equal(Object.keys(given).length, 39);
    models.answer = () => "nonsense";
    assert.equal(
      (await settle(await start())).problem?.code,
      "answers_unusable",
    );
  });

  test("without a saved key, Claude never gets someone else's", async (context) => {
    process.env.ANTHROPIC_API_KEY = "someone-elses-key";
    context.after(() => delete process.env.ANTHROPIC_API_KEY);
    // No secret storage, so the key lasts only until Sift restarts.
    const cipher = { ...createTestCipher(), available: async () => false };
    const { models, start, settle } = await install(context, cipher);
    await (await start()).configure(useClaude, account);
    assert.equal(
      (await settle(await start())).problem?.code,
      "claude_key_missing",
    );
    assert.equal(models.prompts.length, 0);
    await assert.rejects(
      createClaude({ fetcher: createFetcher({ fetch: models.fetch }) }).ask(
        [],
        { model: "haiku", signal: new AbortController().signal },
      ),
      { code: "claude_key_missing" },
    );
  });

  test("agreeing for one account does not cover another", async (context) => {
    const { models, mailbox, messages, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useClaude, account);
    for (const other of ["you@example.com", null])
      assert.equal(
        sorter.sort(mailbox, messages, { account: other, retry: true }).problem
          ?.code,
        "claude_consent_needed",
      );
    assert.equal(models.prompts.length, 0);
    assert.equal((await settle(sorter)).sorted, 40);
  });

  test("the last change of settings wins, however slow the first", async (context) => {
    const cipher = createTestCipher();
    const slow = {
      ...cipher,
      async encrypt(text) {
        await delay(50);
        return cipher.encrypt(text);
      },
    };
    const { models, start, settle } = await install(context, slow);
    const sorter = await start();
    const off = { ...defaultSettings, enabled: false };
    await Promise.all([
      sorter.configure(useClaude, account),
      sorter.configure(off, account),
    ]);
    assert.equal((await sorter.describe()).enabled, false);
    assert.equal((await settle(await start())).enabled, false);
    assert.equal(models.prompts.length, 0);
  });

  test("if settings can't be saved, sorting stops and says so plainly", async (context) => {
    const { directory, start } = await install(context);
    const sorter = await start({
      settingsSection: () => ({
        // Sorting was on before the disk filled up.
        read: () => useOllama,
        write() {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        },
      }),
    });
    await assert.rejects(sorter.configure(useClaude, account), (error) => {
      assert.equal(error.code, "not_saved");
      assert.equal(error.status, 500, "the fault is not the user's");
      assert.ok(!error.message.includes(directory));
      return true;
    });
    assert.equal((await sorter.describe()).enabled, false);
  });

  test("forgetting the key of the engine in use stops sorting", async (context) => {
    const { start } = await install(context);
    const sorter = await start();
    await sorter.configure({ ...useClaude, jevKey }, account);
    // The other engine's key can go without stopping anything.
    await sorter.configure(
      { ...useClaude, claudeKey: "", forgetJevKey: true },
      account,
    );
    assert.deepEqual(
      await sorter.describe().then(({ hasJevKey, enabled }) => ({
        hasJevKey,
        enabled,
      })),
      { hasJevKey: false, enabled: true },
    );
    await sorter.configure(
      { ...useClaude, claudeKey: "", forgetClaudeKey: true },
      account,
    );
    const { hasClaudeKey, enabled } = await sorter.describe();
    assert.deepEqual(
      { hasClaudeKey, enabled },
      { hasClaudeKey: false, enabled: false },
    );
    await sorter.configure(useJev, account);
    await sorter.configure(
      { ...useJev, jevKey: "", forgetJevKey: true },
      account,
    );
    const { hasJevKey, enabled: usingJev } = await sorter.describe();
    assert.deepEqual(
      { hasJevKey, usingJev },
      { hasJevKey: false, usingJev: false },
    );
  });

  test("saving the same settings does not pay for the same answers", async (context) => {
    for (const [use, keyField, otherKeyField] of [
      [useClaude, "claudeKey", "jevKey"],
      [useJev, "jevKey", "claudeKey"],
    ]) {
      const { models, start, settle } = await install(context);
      const sorter = await start();
      await sorter.configure(use, account);
      await settle(sorter);
      const asked = models.prompts.length;
      // Left blank, as the page sends a saved key, or typed in again.
      await sorter.configure({ ...use, [keyField]: "" }, account);
      await sorter.configure(use, account);
      // A key for the other engine changes nothing about these answers.
      await sorter.configure(
        { ...use, [keyField]: "", [otherKeyField]: "another-key" },
        account,
      );
      assert.equal((await settle(sorter)).sorted, 40, use.provider);
      assert.equal(models.prompts.length, asked, use.provider);
      const described = await sorter.describe();
      assert.equal(described.hasClaudeKey && described.hasJevKey, true);
    }
  });

  test("letting a model think sorts again, but only if it makes a difference", async (context) => {
    for (const [use, sortsAgain] of /** @type {const} */ ([
      [useOllama, true],
      [useLmStudio, true],
      [useDecision, false],
      [useClaude, false],
      [useJev, false],
    ])) {
      const { models, start, settle } = await install(context);
      const sorter = await start({ use });
      await settle(sorter);
      const asked = models.prompts.length;
      await sorter.configure({ ...use, thinking: true }, account);
      assert.equal((await settle(sorter)).sorted, 40, use.provider);
      assert.equal(models.prompts.length > asked, sortsAgain, use.provider);
      assert.equal((await sorter.describe()).thinking, true, use.provider);
    }
  });

  test("changing settings stops Jev's requests in flight", async (context) => {
    const { models, mailbox, messages, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useJev, account);
    let release = () => {};
    models.hold = new Promise((resolve) => (release = resolve));
    // An answer no other engine gives here, so that any kept would show.
    models.decide = () => "receipt";
    const asked = () => models.prompts.filter(({ to }) => to === "jev");
    sorter.sort(mailbox, messages, { account });
    while (asked().length < 4) await delay(1);
    await delay(20);
    assert.equal(asked().length, 4, "four requests at a time");
    await sorter.configure(useOllama, account);
    assert.ok(
      asked().every(({ signal }) => signal.aborted),
      "the requests in flight are aborted",
    );
    // Their answers come back all the same.
    release();
    await delay(30);
    assert.equal(asked().length, 4, "nothing more is sent");
    const state = await settle(sorter);
    assert.equal(state.sorted, 40);
    assert.ok(!Object.values(state.categories).includes("receipt"));
    assert.equal(asked().length, 4);
  });

  test("the reader's own GitHub activity is sorted without a model", async (context) => {
    const inbox = githubInbox.map(({ message }) => message);
    const isOwn = ({ kind }) => kind === "own activity";
    const own = githubInbox.filter(isOwn).map(({ message }) => message.id);
    /** What the engine should be told about some emails, in any order. */
    const previewsOf = (emails) =>
      emails
        .map(({ message }) => describeEmail(normalize(message)).preview)
        .sort();
    /** The previews that the engine was sent since the last time. */
    const takePreviews = (models) =>
      models.prompts
        .splice(0)
        .flatMap(({ body }) =>
          body.state ? [body.state] : JSON.parse(body.messages.at(-1).content),
        )
        .map(({ preview }) => preview)
        .sort();
    const others = previewsOf(githubInbox.filter((email) => !isOwn(email)));
    for (const use of [
      useOllama,
      useDecision,
      useLmStudio,
      useClaude,
      useJev,
    ]) {
      const { models, start, settle } = await install(context);
      const sorter = await start({ use });
      const { categories: given, sorted } = await settle(sorter, inbox);
      assert.equal(sorted, inbox.length, use.provider);
      assert.deepEqual(takePreviews(models), others, use.provider);
      for (const id of own) assert.equal(given[id], "notification");

      // The reader's own rules may be about these, so a model reads them.
      models.decide = () => "bulk";
      models.answer = (emails) =>
        JSON.stringify(
          Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
        );
      await sorter.configure(
        { ...use, preferences: "My own GitHub activity is bulk." },
        account,
      );
      const again = await settle(sorter, inbox);
      assert.deepEqual(
        takePreviews(models),
        previewsOf(githubInbox),
        use.provider,
      );
      for (const id of own) assert.equal(again.categories[id], "bulk");
    }
  });

  test("mail sorted without a model doesn't hide that the model is useless", async (context) => {
    const { models, start, settle } = await install(context);
    models.answer = () => "nonsense";
    const sorter = await start({ use: useClaude });
    const own = githubInbox.filter(({ kind }) => kind === "own activity");
    const others = githubInbox.filter(({ kind }) => kind === "bot chatter");
    const messagesOf = (emails) => emails.map(({ message }) => message);
    const some = messagesOf([...own, ...others.slice(0, 3)]);
    const state = await settle(sorter, some);
    assert.equal(state.problem?.code, "answers_unusable");
    assert.equal(state.failed, 3);
    assert.equal(Object.keys(state.categories).length, own.length);
    // With nothing to ask about, there is nothing to report either.
    const alone = await settle(await start(), messagesOf(own));
    assert.equal(alone.problem, null);
    assert.equal(alone.sorted, own.length);
  });

  test("messages the model refuses are paid for once, and block nothing", async (context) => {
    const { models, messages, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useClaude, account);
    const refused = new Set(messages.slice(0, 20).map(({ id }) => id));
    const subjects = new Set(
      messages.slice(0, 20).map((message) => normalize(message).subject),
    );
    models.answer = (emails) =>
      emails.some(({ subject }) => subjects.has(subject))
        ? "I will not."
        : JSON.stringify(
            Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
          );
    const state = await settle(sorter);
    assert.equal(state.problem, null);
    assert.equal(state.sorted, 40);
    assert.ok(Object.keys(state.categories).length > 0);
    assert.ok(Object.keys(state.categories).every((id) => !refused.has(id)));
    const asked = models.prompts.length;
    await settle(sorter);
    assert.equal(models.prompts.length, asked);
  });

  test("a model that answers nonsense is not paid to do it for every message", async (context) => {
    const { models, start, settle } = await install(context);
    models.answer = () => "nonsense";
    const sorter = await start({ use: useClaude });
    assert.equal((await settle(sorter)).problem?.code, "answers_unusable");
    // Two batches, each asked about whole and then five messages alone.
    assert.equal(models.prompts.length, 12);
  });

  test("failed messages are counted, and tried again only when asked", async (context) => {
    const { models, mailbox, messages, start, settle } = await install(context);
    for (const [use, failing] of [
      [useClaude, () => ({ answer: (emails) => withoutCoffee(emails) })],
      [
        useJev,
        () => ({ decide: ({ subject }) => sortedUnlessCoffee(subject) }),
      ],
    ]) {
      const { answer, decide } = models;
      Object.assign(models, failing());
      const sorter = await start({ use });
      const { failed, sorted, problem } = await settle(sorter);
      assert.deepEqual(
        { failed, sorted, problem },
        { failed: 1, sorted: 40, problem: null },
        use.provider,
      );
      const asked = models.prompts.length;
      assert.equal((await settle(sorter)).failed, 1);
      assert.equal(models.prompts.length, asked, "a refresh asks nothing");
      Object.assign(models, { answer, decide });
      sorter.sort(mailbox, messages, { account, retryFailed: true });
      const again = await settle(sorter);
      assert.equal(again.failed, 0);
      assert.equal(Object.keys(again.categories).length, 40);
      assert.equal(models.prompts.length, asked + 1, "only the one is asked");
    }
  });

  test("trying again asks first about the messages that were skipped", async (context) => {
    const { models, mailbox, messages, start, settle } = await install(context);
    const spoilers = new Set(
      messages.slice(0, 5).map((message) => normalize(message).subject),
    );
    models.answer = (emails) =>
      emails.some(({ subject }) => spoilers.has(subject))
        ? "I will not."
        : JSON.stringify(
            Object.fromEntries(emails.map(({ number }) => [number, "bulk"])),
          );
    // The 21st fails in a batch of its own, so it was asked about alone too.
    spoilers.add(normalize(messages[20]).subject);
    const some = messages.slice(0, 21);
    const sorter = await start({ use: useClaude });
    // The five newest fail alone as well, so the rest of their batch is skipped.
    assert.equal((await settle(sorter, some)).failed, 21);
    const asked = models.prompts.length;
    sorter.sort(mailbox, some, { account, retryFailed: true });
    assert.equal((await settle(sorter, some)).failed, 6);
    // One request for all 15 that were skipped. Then one for the six that fail,
    // and five alone before giving up.
    assert.equal(models.prompts.length - asked, 7);
  });

  test("trying again reaches those refused, however the others fare", async (context) => {
    const { models, mailbox, messages, start, settle } = await install(context);
    // Leaves 16 refused in the first batch and five in the second, 24 being the
    // last of them. The rest of the second are skipped.
    const answered = new Set(
      [4, 9, 14, 19].map((position) => normalize(messages[position]).subject),
    );
    models.answer = (emails) =>
      emails.length === 1 && answered.has(emails[0].subject)
        ? JSON.stringify({ [emails[0].number]: "bulk" })
        : "I will not.";
    const sorter = await start({ use: useClaude });
    assert.equal((await settle(sorter)).failed, messages.length - 4);
    // Those skipped fail again, and so does the first full batch of refused.
    answered.add(normalize(messages[24]).subject);
    sorter.sort(mailbox, messages, { account, retryFailed: true });
    const { failed, problem, categories } = await settle(sorter);
    assert.equal(categories[messages[24].id], "bulk");
    assert.equal(failed, messages.length - 5);
    assert.equal(problem, null);
  });

  /**
   * Sort with Jev, which gives every tenth message a category and fails the
   * other 36. Then ask for those again, and refresh once that has stopped.
   *
   * @param {import("node:test").TestContext} context
   * @param {(models: ReturnType<typeof createFakeModels>) => void} change What
   *   goes wrong before the retry.
   * @param {string} [as] Whose mail is open for the retry.
   */
  async function retryThenRefresh(context, change, as = account) {
    const { models, messages, start, settle } = await install(context);
    const answered = new Set(
      messages
        .filter((_, position) => position % 10 === 0)
        .map((message) => normalize(message).subject),
    );
    models.decide = ({ subject }) => (answered.has(subject) ? "bulk" : "none");
    const sorter = await start({ use: useJev });
    assert.equal((await settle(sorter)).failed, 36);
    const before = models.prompts.length;
    change(models);
    const stopped = await settle(sorter, messages, {
      account: as,
      retryFailed: true,
    });
    const retried = models.prompts.length;
    models.jevStatus = 200;
    const refreshed = await settle(sorter);
    return {
      stopped,
      refreshed,
      askedByRetry: retried - before,
      askedByRefresh: models.prompts.length - retried,
    };
  }

  test("a retry that gives up leaves the messages it didn't reach failed", async (context) => {
    const { stopped, refreshed, askedByRetry, askedByRefresh } =
      await retryThenRefresh(context, (models) => {
        models.decide = () => "none";
      });
    assert.equal(stopped.problem?.code, "answers_unusable");
    assert.equal(stopped.failed, 36);
    assert.equal(askedByRetry, 20, "two batches of ten");
    assert.equal(askedByRefresh, 0, "a refresh asks nothing");
    assert.equal(refreshed.failed, 36);
    assert.equal(refreshed.problem, null);
  });

  test("a retry that is refused leaves every message failed", async (context) => {
    const { stopped, refreshed, askedByRetry, askedByRefresh } =
      await retryThenRefresh(context, (models) => {
        models.jevStatus = 401;
      });
    assert.equal(stopped.problem?.code, "jev_key_refused");
    assert.equal(stopped.failed, 36);
    assert.ok(askedByRetry > 0, "the retry was sent");
    assert.equal(askedByRefresh, 0, "a refresh asks nothing");
    assert.equal(refreshed.failed, 36);
  });

  test("a retry stopped for want of consent is not carried out by a refresh", async (context) => {
    const { stopped, refreshed, askedByRetry, askedByRefresh } =
      await retryThenRefresh(context, () => {}, "other@example.com");
    assert.equal(stopped.problem?.code, "jev_consent_needed");
    assert.equal(stopped.failed, 36);
    assert.equal(askedByRetry, 0);
    assert.equal(askedByRefresh, 0, "a refresh asks nothing");
    assert.equal(refreshed.failed, 36);
  });

  test("one message that fails alone is counted, not hidden", async (context) => {
    const { models, messages, start, settle } = await install(context);
    models.answer = () => "nonsense";
    const { failed, problem } = await settle(
      await start({ use: useOllama }),
      messages.slice(0, 1),
    );
    assert.deepEqual({ failed, problem }, { failed: 1, problem: null });
  });

  test("a failure part of the way through a batch keeps its answers", async (context) => {
    const { models, start, settle } = await install(context);
    const sorter = await start();
    await sorter.configure(useClaude, account);
    models.answer = (emails) => {
      // Leave out the first, and fail when asked about it again.
      models.claudeStatus = 400;
      return JSON.stringify(
        Object.fromEntries(
          emails.slice(1).map(({ number }) => [number, "bulk"]),
        ),
      );
    };
    const state = await settle(sorter);
    assert.equal(state.problem?.code, "claude_failed");
    assert.equal(state.sorted, 19);
  });

  test("preferences reach every engine, and changing them sorts again", async (context) => {
    const preferences = "Emails from dependabot are never important.";
    const changed = "Anything from my bank is important.";
    for (const use of [
      useOllama,
      useDecision,
      useLmStudio,
      useClaude,
      useJev,
    ]) {
      const { models, start, settle } = await install(context);
      const sorter = await start();
      /** Save some preferences, sort, and return what was newly sent. */
      const sentWith = async (text) => {
        const before = models.prompts.length;
        await sorter.configure({ ...use, preferences: text }, account);
        assert.equal((await settle(sorter)).sorted, 40, use.provider);
        return models.prompts.slice(before);
      };
      /** Whether each request carries the rules where they belong. */
      const carries = (sent, text) => {
        assert.ok(sent.length > 0, use.provider);
        for (const { to, body } of sent)
          if (["ollama", "lm-studio", "claude"].includes(to)) {
            const system =
              to === "claude" ? body.system : body.messages[0].content;
            assert.ok(
              system.includes(`<reader rules>\n${text}\n</reader rules>`),
            );
            const rest =
              to === "claude" ? body.messages : body.messages.slice(1);
            assert.ok(!JSON.stringify(rest).includes(text), to);
          } else {
            assert.equal(
              body.questions.byRules.instructions.reader_rules,
              text,
            );
            assert.ok(!JSON.stringify(body.state).includes(text), to);
          }
      };
      const first = await sentWith(preferences);
      carries(first, preferences);
      // Saved again as they were, even with spaces around them: nothing to do.
      assert.deepEqual(await sentWith(`  ${preferences}\n`), [], use.provider);
      const again = await sentWith(changed);
      carries(again, changed);
      assert.equal(again.length, first.length, "all 40 again");
    }
  });

  test("a rule that applies wins in each decision engine", async (context) => {
    for (const use of [useDecision, useJev]) {
      const { models, start, settle } = await install(context);
      models.ruling = () => "receipt";
      const sorter = await start();
      await sorter.configure(
        { ...use, preferences: "Everything is a receipt." },
        account,
      );
      const state = await settle(sorter);
      assert.equal(state.sorted, 40);
      assert.ok(
        Object.values(state.categories).every((name) => name === "receipt"),
        use.provider,
      );
    }
  });

  test("settings saved before Sift knew LM Studio, or asked about thinking, are kept", async (context) => {
    const { start } = await install(context);
    const { lmStudioChatModel, thinking, ...older } = {
      ...useDecision,
      preferences: "Emails from dependabot are never important.",
    };
    const sorter = await start({
      settingsSection: (section) => ({ ...section, read: () => older }),
    });
    const { enabled, provider, preferences, ...rest } = await sorter.describe();
    assert.deepEqual(
      { enabled, provider, preferences },
      {
        enabled: true,
        provider: "ollamaDecision",
        preferences: older.preferences,
      },
    );
    assert.equal(rest.lmStudioChatModel, lmStudioChatModel);
    assert.equal(rest.thinking, false);
    // From the page, though, every setting has to be there.
    for (const incomplete of [
      { ...older, lmStudioChatModel },
      { ...older, thinking },
      { ...older, lmStudioChatModel, thinking: "yes" },
    ])
      await assert.rejects(sorter.configure(incomplete, account), {
        code: "settings_invalid",
      });
  });

  test("preferences are kept, up to 2,000 characters", async (context) => {
    const { start } = await install(context);
    const sorter = await start();
    assert.equal((await sorter.describe()).preferences, "");
    const longest = "a".repeat(2000);
    await sorter.configure(
      { ...useOllama, preferences: ` \n${longest}\n ` },
      account,
    );
    assert.equal((await (await start()).describe()).preferences, longest);
    for (const preferences of [`${longest}a`, 42, null, undefined])
      await assert.rejects(
        sorter.configure({ ...useOllama, preferences }, account),
        { code: "settings_invalid" },
      );
    assert.equal((await (await start()).describe()).preferences, longest);
  });

  test("logs say nothing about the mail or the key", async (context) => {
    const { models, start, settle } = await install(context);
    const preferences = "Coffee rules from Oliver";
    // Every engine is told them, and their errors may repeat them.
    const use = (settings) => ({ ...settings, preferences });
    const capture = await captureLogs();
    try {
      const sorter = await start();
      await sorter.configure(use(useOllama), account);
      await settle(sorter);
      await sorter.configure(use(useDecision), account);
      await settle(sorter);
      models.decisionStatus = 400;
      await sorter.configure(use({ ...useDecision, enabled: false }), account);
      await sorter.configure(use(useDecision), account);
      await settle(sorter);
      await sorter.configure(use(useLmStudio), account);
      await settle(sorter);
      // LM Studio's errors can repeat what they were sent, too.
      for (const tokens of [9000, 300]) {
        models.tokensOf = () => tokens;
        models.lmStudioErrorOf = () => new Error(`No: ${preferences}`);
        await sorter.configure(
          use({ ...useLmStudio, enabled: false }),
          account,
        );
        await sorter.configure(use(useLmStudio), account);
        await settle(sorter);
      }
      // The fake's error repeats the token that it refuses.
      models.lmStudioToken = "another";
      await sorter.configure(use({ ...useLmStudio, lmStudioToken }), account);
      await settle(sorter);
      await sorter.configure(use(useClaude), account);
      await settle(sorter);
      models.claudeStatus = 401;
      models.claudeError = `${preferences} ${claudeKey}`;
      await sorter.configure(use({ ...useClaude, enabled: false }), account);
      await sorter.configure(use(useClaude), account);
      await settle(sorter);
      await sorter.configure(use(useJev), account);
      await settle(sorter);
      // TypeSafe's errors can repeat what they were sent.
      models.jevError = `${preferences} Bearer ${jevKey}`;
      for (const status of [422, 401]) {
        models.jevStatus = status;
        await sorter.configure(use({ ...useJev, enabled: false }), account);
        await sorter.configure(use(useJev), account);
        await settle(sorter);
      }
      const text = capture.records.map(recordText).join("\n");
      assert.match(text, /Sorted 10 messages/);
      assert.match(text, /Ollama refused one email: 400/);
      assert.match(text, /LM Studio refused one email: too long/);
      assert.match(text, /LM Studio failed while sorting/);
      assert.match(text, /Sorting stopped: lm_studio_failed/);
      assert.match(text, /Sorting stopped: lm_studio_token_refused/);
      assert.ok(!text.includes(lmStudioToken));
      assert.match(text, /Sorting stopped: claude_key_refused/);
      assert.match(text, /Jev refused one email: 422/);
      assert.match(text, /Sorting stopped: jev_key_refused/);
      assert.ok(!text.includes(preferences));
      assert.doesNotMatch(
        text,
        /Coffee|Oliver|\.example|sk-ant|jev-test-key|Bearer|\bbulk\b|\bimportant\b/,
      );
    } finally {
      await capture.stop();
    }
  });
});

test("only known categories are believed", () => {
  assert.deepEqual(readAnswer('{"1":"bulk","2":"admin"}', 3), [
    "bulk",
    null,
    null,
  ]);
  assert.deepEqual(readAnswer("null", 1), [null]);
  // The positions in a list start at 0, so its answers would be one email out.
  assert.deepEqual(readAnswer('["important","bulk"]', 2), [null, null]);
});

test("the page knows every category, in the same order", () => {
  assert.deepEqual(Object.keys(categoryNames), categories);
});

test("a category shows only its own messages", () => {
  const groups = [
    { email: "a@x", messages: [{ id: "a1" }, { id: "a2" }] },
    { email: "b@x", messages: [{ id: "b1" }] },
  ];
  const given = { a1: "bulk", a2: "important" };
  assert.deepEqual(inCategory(groups, given, "bulk"), [
    { email: "a@x", messages: [{ id: "a1" }] },
  ]);
  assert.equal(inCategory(groups, given, null), groups);
  assert.equal(mostPressing(groups[0].messages, given), "important");
  assert.equal(mostPressing(groups[1].messages, given), undefined);
  assert.equal(nextCategory(null, 1), "important");
  assert.equal(nextCategory(null, -1), "bulk");
  assert.equal(nextCategory("bulk", 1), null);
});
