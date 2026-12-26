import { describeMail, instructionsFor } from "./categories.js";

/**
 * How Sift uses a language model on this computer. Every app that runs one gets
 * the same, so that a model sorts alike in each.
 */
export const localChat = {
  /** How many emails to ask about at once. */
  batchSize: 10,
  /** Tokens for the instructions, the emails, and the answer together. */
  contextLength: 8192,
  maxAnswerTokens: 1000,
  /** The same answer each time, as far as the model allows. */
  temperature: 0,
  /** Loading a large model from disk can take minutes. */
  patienceMs: 5 * 60_000,
};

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
