import { parallel } from "../core/parallel.js";
import {
  categories,
  describeEmail,
  descriptions,
  guidance,
} from "./categories.js";

/**
 * @typedef {object} DecisionRequest A body for `POST /v1/systemone`, which
 *   Ollama and TypeSafe both accept.
 * @property {string} model
 * @property {ReturnType<typeof describeEmail>} state One email.
 * @property {object} questions The options of each are the keys of its
 *   `criteria`, in order.
 * @property {{ type: "choice", instructions: { task: string, rules: string[] }, criteria: Record<import("./categories.js").Category, string> }} questions.category
 * @property {{ type: "choice", instructions: { reader_rules: string, task: string }, criteria: Record<import("./categories.js").Category | "none", string | null> }} [questions.byRules]
 *   Asked only when the reader has preferences.
 */

/**
 * @callback Send Sends one request.
 * @param {DecisionRequest} request
 * @param {AbortSignal} signal Aborted when the batch stops.
 * @returns {Promise<any>} The parsed body, or null after a failure that
 *   concerns this email alone. Throws a sorting error when the failure
 *   concerns every email, which stops the batch.
 */

/** How sure a model must be that a rule applies before the rule wins. */
const ruleThreshold = 0.5;

/**
 * The reader's rules as a question of their own, which small decision models
 * follow far better than rules added to the other one.
 *
 * @param {string} preferences
 */
const askByRules = (preferences) => ({
  type: /** @type {const} */ ("choice"),
  instructions: {
    reader_rules: preferences,
    task: "Do the reader's rules say which category this email belongs in? Choose that category, or none if no rule is about this email.",
  },
  criteria: {
    .../** @type {Record<import("./categories.js").Category, null>} */ (
      Object.fromEntries(categories.map((name) => [name, null]))
    ),
    none: "no rule is about this email",
  },
});

/**
 * The questions about one email. Each email goes alone, so a hostile one can
 * only mislead the model about itself.
 *
 * @param {import("../core/mail.js").Message} message
 * @param {{ model: string, preferences?: string }} options The preferences are
 *   trusted, so they go in `instructions`, never in `state`.
 * @returns {DecisionRequest}
 */
export const decisionRequest = (message, { model, preferences = "" }) => ({
  model,
  state: describeEmail(message),
  questions: {
    category: {
      type: "choice",
      instructions: {
        task: "Which category fits this email?",
        rules: [...guidance],
      },
      criteria: { ...descriptions },
    },
    ...(preferences && { byRules: askByRules(preferences) }),
  },
});

/** The category a choice names, if it names one. */
const known = (choice) => categories.find((name) => name === choice) ?? null;

/**
 * Read a decision. A rule of the reader's that the model is sure enough about
 * wins. Anything but a known category counts as no answer.
 *
 * @param {any} answers The `answers` of a response.
 * @returns {import("./categories.js").Category | null}
 */
export function readDecision(answers) {
  const ruled = known(answers?.byRules?.choice);
  const probability = ruled && answers.byRules.probabilities?.[ruled];
  return Number.isFinite(probability) && probability >= ruleThreshold
    ? ruled
    : known(answers?.category?.choice);
}

/**
 * Asks about each email of a batch in its own request.
 *
 * Every answer that comes back is kept, as the user may have paid for it. When
 * a failure concerns every email, no more requests start, those in flight are
 * aborted, and the error is thrown once they have settled, with the answers so
 * far in `error.answers`: a sparse array, by position in the batch. It isn't
 * enumerable, so logging the error never shows them.
 *
 * @param {object} dependencies
 * @param {Send} dependencies.send
 * @param {number} dependencies.concurrency How many requests to make at once.
 * @returns {(messages: import("../core/mail.js").Message[], options: { model: string, preferences?: string, signal: AbortSignal }) => Promise<(import("./categories.js").Category | null)[]>}
 */
export function createDecider({ send, concurrency }) {
  return async (messages, { model, preferences, signal }) => {
    const stopping = new AbortController();
    const batchSignal = AbortSignal.any([signal, stopping.signal]);
    /** @type {(import("./categories.js").Category | null)[]} */
    const answers = [];
    /**
     * The first stopped the batch. Any others come from the requests it
     * stopped, so they say nothing new.
     *
     * @type {any[]}
     */
    const failures = [];
    await parallel(
      messages.map((message, position) => ({ message, position })),
      async ({ message, position }) => {
        if (batchSignal.aborted) return;
        try {
          const body = await send(
            decisionRequest(message, { model, preferences }),
            batchSignal,
          );
          answers[position] = readDecision(body?.answers);
        } catch (error) {
          failures.push(error);
          stopping.abort();
        }
      },
      concurrency,
    );
    // Stopping on purpose is not a failure of sorting.
    signal.throwIfAborted();
    if (failures.length) {
      const [failure] = failures;
      // Not enumerable, so that no log of the error can show the categories.
      if (failure && typeof failure === "object")
        Reflect.defineProperty(failure, "answers", {
          value: answers,
          configurable: true,
        });
      throw failure;
    }
    return answers;
  };
}
