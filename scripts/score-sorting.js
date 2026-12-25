// Scores a sorting engine on an invented inbox, to compare changes to the
// guidance or to what a model is told. See docs/development.md.
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createFetcher } from "../src/core/http.js";
import { createClaude } from "../src/sorting/claude.js";
import { createJev } from "../src/sorting/jev.js";
import {
  createOllamaChat,
  createOllamaDecision,
} from "../src/sorting/ollama.js";
import { defaultSettings } from "../src/sorting/settings.js";
import { createSorter } from "../src/sorting/sorter.js";
import { githubInbox } from "../test/github-inbox.js";

const account = "robin@ashe.example";
const usage =
  "Usage: node scripts/score-sorting.js <ollamaChat|ollamaDecision|claude|jev> [--model name] [--runs count] [--preferences text]";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    runs: { type: "string", default: "1" },
    preferences: { type: "string", default: "" },
  },
});
const [provider] = positionals;
const runs = Number(values.runs);
/** The setting that holds each engine's model. Jev's is pinned. */
const modelSettings = {
  ollamaChat: "ollamaChatModel",
  ollamaDecision: "ollamaDecisionModel",
  claude: "claudeModel",
  jev: null,
};
if (
  !Object.hasOwn(modelSettings, provider ?? "") ||
  !Number.isInteger(runs) ||
  runs < 1
) {
  console.error(usage);
  process.exit(2);
}

/** What the engine's answers say it was sent and charged for. */
const spent = { requests: 0, input: 0, output: 0 };
const fetcher = createFetcher({
  fetch: async (address, options) => {
    const response = await fetch(address, options);
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    if (body?.usage || body?.prompt_eval_count) spent.requests++;
    spent.input += body?.usage?.input_tokens ?? body?.prompt_eval_count ?? 0;
    spent.output += body?.usage?.output_tokens ?? body?.eval_count ?? 0;
    return response;
  },
});

/** Sort the whole inbox once, as Sift would after a fresh start. */
async function sortOnce() {
  const sorter = createSorter({
    settingsStore: {
      load: async () => defaultSettings,
      save: async () => {},
    },
    // Nothing is saved, so the keys last as long as this does.
    keyStore: {
      load: async () => ({ credentials: {}, unreadable: false }),
      save: async () => {},
      clear: async () => {},
      isPersistent: async () => false,
    },
    providers: {
      ollamaChat: createOllamaChat({ fetcher }),
      ollamaDecision: createOllamaDecision({ fetcher }),
      claude: createClaude({ fetcher }),
      jev: createJev({ fetcher }),
    },
  });
  const modelSetting = modelSettings[provider];
  await sorter.configure(
    {
      ...defaultSettings,
      enabled: true,
      provider,
      preferences: values.preferences,
      ...(modelSetting && values.model && { [modelSetting]: values.model }),
      claudeKey: process.env.ANTHROPIC_API_KEY,
      jevKey: process.env.TYPESAFE_API_KEY,
      consent: true,
    },
    account,
  );
  const messages = githubInbox.map(({ message }) => message);
  const mailbox = /** @type {any} */ ({ signal: new AbortController().signal });
  for (;;) {
    const state = sorter.sort(mailbox, messages, { account });
    if (state.problem) throw new Error(state.problem.message);
    if (state.sorted === state.total) return state.categories;
    await delay(50);
  }
}

/** @type {Map<string, { right: number, asked: number }>} */
const byKind = new Map();
/** @type {Map<string, number>} */
const misses = new Map();
for (let run = 0; run < runs; run++) {
  const categories = await sortOnce().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
  for (const { kind, accept, message } of githubInbox) {
    const category = categories[message.id];
    const score = byKind.get(kind) ?? { right: 0, asked: 0 };
    byKind.set(kind, score);
    score.asked++;
    if (accept.includes(category)) score.right++;
    else {
      const from = message.payload.headers[0].value;
      const miss = `${category ?? "no answer"}, not ${accept.join(" or ")}: ${kind}, from ${from}: ${message.snippet?.slice(0, 70)}`;
      misses.set(miss, (misses.get(miss) ?? 0) + 1);
    }
  }
}

const total = { right: 0, asked: 0 };
for (const [kind, { right, asked }] of byKind) {
  total.right += right;
  total.asked += asked;
  console.log(`${String(right).padStart(4)} of ${asked}  ${kind}`);
}
console.log(`\n${total.right} of ${total.asked} right, in ${runs} runs`);
console.log(
  `${spent.requests} requests, ${spent.input} tokens in, ${spent.output} tokens out\n`,
);
for (const [miss, times] of misses) console.log(`${times}x ${miss}`);
