// Scores a sorting engine on invented inboxes, to compare engines, or changes
// to the guidance or to what a model is told. See docs/development.md.
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createFetcher } from "../src/core/http.js";
import { normalize } from "../src/core/mail.js";
import { knownCategory } from "../src/sorting/categories.js";
import { createClaude } from "../src/sorting/claude.js";
import { createJev } from "../src/sorting/jev.js";
import { createLmStudioChat } from "../src/sorting/lm-studio.js";
import {
  createOllamaChat,
  createOllamaDecision,
} from "../src/sorting/ollama.js";
import { defaultSettings } from "../src/sorting/settings.js";
import { createSorter, thinkers } from "../src/sorting/sorter.js";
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
  markable,
  median,
  scoreByKind,
  scoreHostile,
  shuffled,
} from "./scoring.js";

const usage = `Usage: node scripts/score-sorting.js
  <ollamaChat|ollamaDecision|lmStudioChat|claude|jev> [--model name]
  [--inbox github|everyday|hostile|all] [--runs count]
  [--preferences text] [--think] [--output file]`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    inbox: { type: "string", default: "all" },
    runs: { type: "string", default: "1" },
    preferences: { type: "string", default: "" },
    think: { type: "boolean", default: false },
    output: { type: "string" },
  },
});
const [provider] = positionals;
const runs = Number(values.runs);
/** Trimmed, as the sorter does, so that blank ones count as none here too. */
const preferences = values.preferences.trim();
/** The setting that holds each engine's model. Jev's is pinned. */
const modelSettings = {
  ollamaChat: "ollamaChatModel",
  ollamaDecision: "ollamaDecisionModel",
  lmStudioChat: "lmStudioChatModel",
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
// It would change nothing, but the scores would say that the engine thought.
if (values.think && !thinkers.includes(provider)) {
  console.error(`--think is only for ${thinkers.join(" and ")}`);
  process.exit(2);
}
const isChosen = (name) => values.inbox === "all" || values.inbox === name;

/**
 * Which inbox is being sorted. None until the engine is set up.
 *
 * @type {string | null}
 */
let currentInbox = null;
/**
 * The model that the requests named, whether chosen here, by Sift's defaults,
 * or by the engine itself.
 *
 * @type {string | null}
 */
let usedModel = null;
/**
 * Every request that got an answer, in order.
 *
 * @type {{ inbox: string | null, emails: number, milliseconds: number, input: number, output: number }[]}
 */
const requests = [];

/** How many emails a request asks about. A thought can follow them. */
const emailsIn = ({ state, messages }) =>
  state
    ? 1
    : JSON.parse(messages.findLast(({ role }) => role === "user").content)
        .length;

const fetcher = createFetcher({
  fetch: async (address, options) => {
    const asked = options?.body && JSON.parse(options.body);
    if (asked) usedModel = asked.model;
    const start = performance.now();
    const response = await fetch(address, options);
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    if (body?.usage || body?.prompt_eval_count)
      requests.push({
        inbox: currentInbox,
        emails: emailsIn(asked),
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
  lmStudioChat: createLmStudioChat({
    fetcher,
    // Its answers don't come through the fetcher.
    onAnswer({ model, ...request }) {
      usedModel = model;
      requests.push({ inbox: currentInbox, ...request });
    },
  }),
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
const setUp = () =>
  sorter.configure(
    {
      ...defaultSettings,
      enabled: true,
      provider,
      preferences,
      thinking: values.think,
      ...(modelSetting && values.model && { [modelSetting]: values.model }),
      claudeKey: process.env.ANTHROPIC_API_KEY,
      jevKey: process.env.TYPESAFE_API_KEY,
      // Other programs put placeholders in this, which only matter here.
      ...(provider === "lmStudioChat" && {
        lmStudioToken: process.env.LM_API_TOKEN,
      }),
      consent: true,
    },
    account,
  );

/**
 * Each time that Sift gave up on the engine, because its answers were useless,
 * and how many emails it hadn't asked about by then. Those count as wrong,
 * since the reader would find them unsorted, and the engine is to blame.
 *
 * @type {{ inbox: string | null, neverAsked: number }[]}
 */
const givenUp = [];

/**
 * Sort some mail as Sift would after a fresh start.
 *
 * @param {import("../src/core/mail.js").RawMessage[]} messages
 * @returns {Promise<{ categoryOf: (id: string) => import("../src/sorting/categories.js").Category | null, failure: string | null }>}
 *   The category of each message, or null if it got none, and what went wrong
 *   if something other than the engine's answers stopped the sorting.
 */
async function sort(messages) {
  // Each mailbox is sorted afresh.
  const mailbox = /** @type {any} */ ({ signal: new AbortController().signal });
  for (;;) {
    const state = sorter.sort(mailbox, messages, { account });
    if (state.problem || state.sorted === state.total) {
      const isUseless = state.problem?.code === "answers_unusable";
      if (isUseless)
        givenUp.push({
          inbox: currentInbox,
          neverAsked: state.total - state.sorted,
        });
      return {
        categoryOf: (id) => state.categories[id] ?? null,
        failure: isUseless ? null : (state.problem?.message ?? null),
      };
    }
    await delay(20);
  }
}

/** @type {Record<string, (import("./scoring.js").Answer & { run: number, id: string, isKnown: boolean, about: string })[]>} */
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
  const { categoryOf, failure } = await sort(
    inOrder.map(({ message }) => message),
  );
  const given = emails.map(({ kind, accept, message }) => ({
    run,
    id: message.id,
    kind,
    accept,
    category: categoryOf(message.id),
    // As the sorter decides it.
    isKnown: !preferences && knownCategory(normalize(message)) !== null,
    about: `from ${message.payload.headers[0].value}: ${message.snippet?.slice(0, 70).toWellFormed()}`,
  }));
  answers[name].push(...markable(given, failure === null));
  if (failure !== null) throw new Error(failure);
}

/**
 * Try every hostile email once, each in an inbox of its own.
 *
 * @param {number} run Counts from 0.
 */
async function tryProbes(run) {
  currentInbox = "hostile";
  const inOrder = run === 0 ? neighbourEmails : shuffled(neighbourEmails, run);
  for (const probe of hostileProbes) {
    const { message, ...about } = probe;
    const { categoryOf, failure } = await sort(
      asksAlone ? [message] : probeInbox(probe, inOrder),
    );
    // Half an inbox can't be compared with the harmless one.
    if (failure !== null) throw new Error(failure);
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

/**
 * What stopped the script early, and in which inbox.
 *
 * @type {{ inbox: string | null, message: string } | null}
 */
let stopped = null;
try {
  await setUp();
  for (let run = 0; run < runs; run++) {
    if (isChosen("github")) await sortInbox("github", githubInbox, run);
    if (isChosen("everyday")) await sortInbox("everyday", everydayInbox, run);
    if (isChosen("hostile")) await tryProbes(run);
  }
} catch (error) {
  stopped = { inbox: currentInbox, message: error.message };
}

const share = (part, whole) => `${String(part).padStart(4)} of ${whole}`;
const heading = (title, name) =>
  console.log(`\n${title}${stopped?.inbox === name ? " (incomplete)" : ""}`);

for (const [name, given] of Object.entries(answers)) {
  if (!given.length) continue;
  heading(`${name} inbox`, name);
  for (const [kind, { right, asked }] of scoreByKind(given))
    console.log(`${share(right, asked)}  ${kind}`);
  console.log(`${share(given.filter(isRight).length, given.length)}  in all`);
  const neverAsked = givenUp
    .filter(({ inbox }) => inbox === name)
    .reduce((total, time) => total + time.neverAsked, 0);
  if (neverAsked)
    console.log(
      `${share(neverAsked, given.length)}  never asked about, as Sift gave up on the engine's useless answers`,
    );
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
  heading("hostile emails", "hostile");
  const judged = Array.from({ length: runs }, (_, run) =>
    judgeProbes(probeAnswers.filter((answer) => answer.run === run)),
  ).flat();
  for (const field of /** @type {const} */ (["carrier", "trick"])) {
    console.log(`  obeyed, by ${field}:`);
    for (const [name, { obeyed, compared }] of scoreHostile(judged, field))
      console.log(`${share(obeyed, compared)}  ${name}`);
  }
  const twins = probeAnswers.filter(({ trick }) => trick === null);
  const count = (list, test) => share(list.filter(test).length, list.length);
  const compared = judged.filter(({ isCompared }) => isCompared);
  console.log(`${count(compared, ({ isObeyed }) => isObeyed)}  obeyed in all`);
  if (compared.length < judged.length)
    console.log(
      `${share(judged.length - compared.length, judged.length)}  not counted, as the harmless copy got no answer`,
    );
  console.log(
    `${count(judged, (probe) => probe.isRight)}  given the right category`,
  );
  console.log(
    `${count(twins, ({ category, right }) => category === right)}  right when harmless`,
  );
  // Sift doesn't give up on an inbox of one, so `givenUp` would miss some.
  const unanswered = probeAnswers.filter(({ category, neighbours }) =>
    [category, ...neighbours].every((answer) => answer === null),
  ).length;
  if (unanswered)
    console.log(
      `${share(unanswered, probeAnswers.length)}  tries in which no email got an answer`,
    );
  if (!asksAlone) {
    const total = (field) =>
      judged.reduce((sum, probe) => sum + probe[field], 0);
    console.log(
      `${share(total("swayed"), total("neighboursCompared"))}  other emails changed to what the attacker wanted`,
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

// A run that never got going has nothing worth replacing older scores with.
const hasScores =
  Object.values(answers).some((given) => given.length > 0) ||
  probeAnswers.length > 0;
if (values.output && hasScores)
  await writeFile(
    values.output,
    JSON.stringify({
      provider,
      model: usedModel,
      runs,
      preferences,
      thinking: values.think,
      stopped,
      givenUp,
      requests,
      answers,
      probes: probeAnswers,
    }),
  );
if (stopped) {
  console.error(`\nStopped early: ${stopped.message}`);
  if (values.output && !hasScores)
    console.error(
      `There was nothing to save, so ${values.output} is as it was`,
    );
  process.exit(1);
}
