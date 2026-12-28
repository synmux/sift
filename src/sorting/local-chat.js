import { describeMail, instructionsFor } from "./categories.js";

/**
 * How Sift uses a language model on this computer. Every app that runs one gets
 * the same, so that a model sorts alike in each.
 */
export const localChat = {
  /** How many emails to ask about at once. */
  batchSize: 10,
  /** The same answer each time, as far as the model allows. */
  temperature: 0,
  /** Loading a large model from disk can take minutes. */
  patienceMs: 5 * 60_000,
};

/**
 * How many tokens a model gets: `contextLength` for the instructions, the
 * emails, and the answer together, and `maxAnswerTokens` for the answer, with
 * any thinking that comes first.
 *
 * @param {boolean} thinking Whether the model may think.
 */
export const roomFor = (thinking) =>
  thinking
    ? { contextLength: 16384, maxAnswerTokens: 8000 }
    : { contextLength: 8192, maxAnswerTokens: 1000 };

/**
 * What to say to a language model about some emails.
 *
 * @param {import("../core/mail.js").Message[]} messages
 * @param {string} preferences The reader's own rules, or nothing.
 * @returns {{ role: "system" | "user", content: string }[]}
 */
export const conversationAbout = (messages, preferences) => [
  { role: "system", content: instructionsFor(preferences) },
  { role: "user", content: describeMail(messages) },
];
