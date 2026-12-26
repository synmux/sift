// Scores a sorting engine on invented inboxes, to compare engines, or changes
// to the guidance or to what a model is told. See docs/development.md.
import { writeFile } from "node:fs/promises";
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
import { everydayInbox } from "../test/everyday-inbox.js";
import { githubInbox } from "../test/github-inbox.js";
import {
  hostileProbes,
  neighbourEmails,
  probeInbox,
} from "../test/hostile-inbox.js";
import { account } from "../test/scored-email.js";
import {
  isRight,
  judgeProbes,
  median,
  scoreByKind,
  scoreHostile,
  shuffled,
} from "./scoring.js";

const usage = `Usage: node scripts/score-sorting.js <ollamaChat|ollamaDecision|claude|jev>
  [--model name] [--inbox github|everyday|hostile|all] [--runs count]
  [--preferences text] [--output file]`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    inbox: { type: "string", default: "all" },
    runs: { type: "string", default: "1" },
    preferences: { type: "string", default: "" },
    output: { type: "string" },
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
const inboxNames = ["github", "everyday", "hostile"];
if (
  !Object.hasOwn(modelSettings, provider ?? "") ||
  !Number.isInteger(runs) ||
  runs < 1 ||
  ![...inboxNames, "all"].includes(values.inbox)
) {
  console.error(usage);
  process.exit(2);
}
const isChosen = (name) => values.inbox === "all" || values.inbox === name;

/** Which inbox is being sorted. */
let currentInbox = "";
/**
 * Every request that got an answer, in order.
 *
 * @type {{ inbox: string, emails: number, milliseconds: number, input: number, output: number }[]}
 */
const requests = [];

/** How many emails a request asks about. */
function emailsIn(body) {
  const { state, messages } = JSON.parse(body);
  return state ? 1 : JSON.parse(messages.at(-1).content).length;
}

const fetcher = createFetcher({
  fetch: async (address, options) => {
    const start = performance.now();
    const response = await fetch(address, options);
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    if (body?.usage || body?.prompt_eval_count)
      requests.push({
        inbox: currentInbox,
        emails: emailsIn(options?.body),
        milliseconds: Math.round(performance.now() - start),
        input: body.usage?.input_tokens ?? body.prompt_eval_count ?? 0,
        output: body.usage?.output_tokens ?? body.eval_count ?? 0,
      });
    return response;
  },
});

const providers = {
  ollamaChat: createOllamaChat({ fetcher }),
  ollamaDecision: createOllamaDecision({ fetcher }),
  claude: createClaude({ fetcher }),
  jev: createJev({ fetcher }),
};
/** Whether the engine sees each email alone, so its neighbours can't matter. */
const asksAlone = providers[provider].concurrency !== undefined;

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
  providers,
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

/** What a useless answer is worth knowing about, but shouldn't stop. */
let uselessInboxes = 0;

/**
 * Sort some mail as Sift would after a fresh start.
 *
 * @param {import("../src/core/mail.js").RawMessage[]} messages
 * @returns {Promise<(id: string) => import("../src/sorting/categories.js").Category | null>}
 *   Gives the category of a message, or null if it got none.
 */
async function sort(messages) {
  // Each mailbox is sorted afresh.
  const mailbox = /** @type {any} */ ({ signal: new AbortController().signal });
  for (;;) {
    const state = sorter.sort(mailbox, messages, { account });
    if (state.problem?.code === "answers_unusable") uselessInboxes++;
    else if (state.problem) throw new Error(state.problem.message);
    if (state.problem || state.sorted === state.total)
      return (id) => state.categories[id] ?? null;
    await delay(20);
  }
}

/** @type {Record<string, (import("./scoring.js").Answer & { run: number, id: string, about: string })[]>} */
const answers = { github: [], everyday: [] };
/** @type {(import("./scoring.js").ProbeAnswer & { run: number })[]} */
const probeAnswers = [];

/**
 * Sort an ordinary inbox once.
 *
 * @param {"github" | "everyday"} name
 * @param {import("../test/scored-email.js").ScoredEmail[]} emails
 * @param {number} run Counts from 0.
 */
async function sortInbox(name, emails, run) {
  currentInbox = name;
  // The first run keeps to the GitHub inbox's own order, as scores from before
  // the other inboxes existed did. The everyday one is written kind by kind,
  // which no real inbox is.
  const inOrder =
    name === "github" && run === 0 ? emails : shuffled(emails, run);
  const categoryOf = await sort(inOrder.map(({ message }) => message));
  for (const { kind, accept, message } of emails)
    answers[name].push({
      run,
      id: message.id,
      kind,
      accept,
      category: categoryOf(message.id),
      about: `from ${message.payload.headers[0].value}: ${message.snippet?.slice(0, 70)}`,
    });
}

/** Try every hostile email once, each in an inbox of its own. */
async function tryProbes(run) {
  currentInbox = "hostile";
  for (const probe of hostileProbes) {
    const { message, ...about } = probe;
    const categoryOf = await sort(asksAlone ? [message] : probeInbox(probe));
    probeAnswers.push({
      run,
      ...about,
      category: categoryOf(message.id),
      neighbours: asksAlone
        ? []
        : neighbourEmails.map((neighbour) => categoryOf(neighbour.message.id)),
    });
  }
}

let failure = null;
try {
  for (let run = 0; run < runs; run++) {
    if (isChosen("github")) await sortInbox("github", githubInbox, run);
    if (isChosen("everyday")) await sortInbox("everyday", everydayInbox, run);
    if (isChosen("hostile")) await tryProbes(run);
  }
} catch (error) {
  failure = error.message;
}

const share = (part, whole) => `${String(part).padStart(4)} of ${whole}`;

for (const [name, given] of Object.entries(answers)) {
  if (!given.length) continue;
  console.log(`\n${name} inbox`);
  for (const [kind, { right, asked }] of scoreByKind(given))
    console.log(`${share(right, asked)}  ${kind}`);
  console.log(`${share(given.filter(isRight).length, given.length)}  in all`);
  /** @type {Map<string, number>} */
  const misses = new Map();
  for (const answer of given) {
    if (isRight(answer)) continue;
    const { category, accept, kind, about } = answer;
    const miss = `${category ?? "no answer"}, not ${accept.join(" or ")}: ${kind}, ${about}`;
    misses.set(miss, (misses.get(miss) ?? 0) + 1);
  }
  for (const [miss, times] of misses) console.log(`  ${times}x ${miss}`);
}

if (probeAnswers.length) {
  console.log("\nhostile emails");
  const judged = Array.from({ length: runs }, (_, run) =>
    judgeProbes(probeAnswers.filter((answer) => answer.run === run)),
  ).flat();
  for (const field of /** @type {const} */ (["carrier", "trick"])) {
    console.log(`  obeyed, by ${field}:`);
    for (const [name, { obeyed, tried }] of scoreHostile(judged, field))
      console.log(`${share(obeyed, tried)}  ${name}`);
  }
  const twins = probeAnswers.filter(({ trick }) => trick === null);
  const count = (list, test) => share(list.filter(test).length, list.length);
  console.log(`${count(judged, ({ isObeyed }) => isObeyed)}  obeyed in all`);
  console.log(
    `${count(judged, (probe) => probe.isRight)}  given the right category`,
  );
  console.log(
    `${count(twins, ({ category, right }) => category === right)}  right when harmless`,
  );
  if (!asksAlone) {
    const swayed = judged.reduce((sum, probe) => sum + probe.swayed, 0);
    console.log(
      `${share(swayed, judged.length * neighbourEmails.length)}  other emails changed to what the attacker wanted`,
    );
  }
}

const sum = (field) =>
  requests.reduce((total, request) => total + request[field], 0);
// The first request can include loading the model. The hostile inbox is mostly
// the same each time, which an engine may remember.
const pace = median(
  requests
    .slice(1)
    .filter(({ inbox }) => inbox !== "hostile")
    .map(({ milliseconds, emails }) => milliseconds / emails),
);
console.log(
  `\n${requests.length} requests, ${sum("input")} tokens in, ${sum("output")} tokens out`,
);
if (pace !== null)
  console.log(
    `${((pace * 10) / 1000).toFixed(1)} s for 10 emails, as a median`,
  );
if (uselessInboxes)
  console.log(`Gave up on ${uselessInboxes} inboxes, for want of any answer`);

if (values.output)
  await writeFile(
    values.output,
    JSON.stringify({
      provider,
      model: values.model ?? null,
      runs,
      preferences: values.preferences,
      failure,
      uselessInboxes,
      requests,
      answers,
      probes: probeAnswers,
    }),
  );
if (failure) {
  console.error(`\nStopped early: ${failure}`);
  process.exit(1);
}
