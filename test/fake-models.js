// Test support only: Ollama, the Claude API and TypeSafe, in memory.
import { defaultSettings } from "../src/sorting/settings.js";

const json = (data, status = 200) => Response.json(data, { status });

/** The category for an email, by a word in its subject. */
const bySubject = (subject) =>
  /tea|coffee|urgent/i.test(subject) ? "important" : "bulk";

/** One question's answer. */
const answer = (choice) => ({
  type: "choice",
  choice,
  probabilities: { [choice]: 0.9 },
  confidence: 0.88,
});

/**
 * A decision, in the shape Ollama and TypeSafe both answer with.
 *
 * @param {string} model
 * @param {string} choice
 * @param {string} [ruling] The answer about the reader's rules, if any.
 */
const decision = (model, choice, ruling) => ({
  model,
  answers: {
    category: answer(choice),
    ...(ruling && { byRules: answer(ruling) }),
  },
  usage: { input_tokens: 300, output_tokens: 0 },
});

/** Models that sort by a word in the subject, or as `answer` says. */
export function createFakeModels() {
  const models = {
    /** Whether Ollama is running. */
    ollama: false,
    installed: [
      { name: defaultSettings.ollamaChatModel, capabilities: ["completion"] },
      { name: defaultSettings.ollamaDecisionModel, capabilities: ["decision"] },
    ],
    /** The status Ollama answers a decision request with. */
    decisionStatus: 200,
    /**
     * The status for a decision request about one email.
     *
     * @type {(state: { subject: string }) => number}
     */
    decisionStatusOf: () => models.decisionStatus,
    /**
     * The status for a request to Ollama's language model about some emails.
     *
     * @type {(emails: { subject: string }[]) => number}
     */
    chatStatusOf: () => 200,
    /** The status Claude answers with. */
    claudeStatus: 200,
    claudeError: "refused",
    stopReason: "end_turn",
    /** Whether TypeSafe can be reached. */
    typesafe: true,
    /** The status TypeSafe answers with. */
    jevStatus: 200,
    /** What TypeSafe says when it refuses. Its real errors can echo input. */
    jevError: "refused",
    /**
     * When set, TypeSafe holds each request until this settles, then answers
     * even if the request was aborted meanwhile, as an answer can cross an
     * abort on the way.
     *
     * @type {Promise<void> | null}
     */
    hold: null,
    /** Every prompt received so far. */
    prompts: [],
    /** @type {((emails: any[]) => string | Promise<string>) | null} */
    answer: null,
    /**
     * The choice of a decision model about one email.
     *
     * @type {(state: { subject: string }) => string}
     */
    decide: ({ subject }) => bySubject(subject),
    /**
     * When set, a decision model answers the question about the reader's rules
     * too, if asked one.
     *
     * @type {((state: { subject: string }) => string) | null}
     */
    ruling: null,
    /** A decision model's response to one request. */
    decided: (body) =>
      decision(
        body.model,
        models.decide(body.state),
        body.questions.byRules && models.ruling?.(body.state),
      ),

    /** Whether this address belongs to one of them. */
    owns: (address) =>
      [
        "http://127.0.0.1:11434",
        "http://localhost:11434",
        "https://api.anthropic.com",
        "https://api.typesafe.ai",
      ].includes(new URL(address).origin),

    reply(body) {
      const text = body.messages.at(-1).content;
      const emails = JSON.parse(text);
      if (models.answer) return models.answer(emails);
      return JSON.stringify(
        Object.fromEntries(
          emails.map(({ number, subject }) => [number, bySubject(subject)]),
        ),
      );
    },

    async fetch(address, options = {}) {
      options.signal?.throwIfAborted();
      const url = new URL(address);
      if (url.hostname === "api.typesafe.ai")
        return models.typesafeFetch(url, options);
      if (url.hostname !== "api.anthropic.com") {
        if (!models.ollama) throw new TypeError("fetch failed");
        if (url.pathname === "/api/tags")
          return json({ models: models.installed });
        const body = JSON.parse(options.body);
        if (url.pathname === "/v1/systemone") {
          models.prompts.push({ to: "ollama-decision", body });
          const status = models.decisionStatusOf(body.state);
          if (status !== 200) return json({ error: "refused" }, status);
          return json(models.decided(body));
        }
        models.prompts.push({ to: "ollama", body });
        const status = models.chatStatusOf(
          JSON.parse(body.messages.at(-1).content),
        );
        if (status !== 200) return json({ error: "refused" }, status);
        return json({ message: { content: await models.reply(body) } });
      }
      const body = JSON.parse(options.body);
      models.prompts.push({
        to: "claude",
        body,
        headers: Object.fromEntries(new Headers(options.headers)),
      });
      if (models.claudeStatus !== 200)
        return json(
          {
            type: "error",
            error: { type: "error", message: models.claudeError },
          },
          models.claudeStatus,
        );
      return json({
        type: "message",
        role: "assistant",
        stop_reason: models.stopReason,
        content: [{ type: "text", text: await models.reply(body) }],
      });
    },

    /**
     * TypeSafe's decision endpoint.
     *
     * @param {URL} url
     * @param {RequestInit} options
     */
    async typesafeFetch(url, options) {
      if (!models.typesafe) throw new TypeError("fetch failed");
      if (url.pathname !== "/v1/systemone" || options.method !== "POST")
        return json({ detail: "Not Found" }, 404);
      const body = JSON.parse(String(options.body));
      models.prompts.push({
        to: "jev",
        body,
        headers: Object.fromEntries(new Headers(options.headers)),
        signal: options.signal,
      });
      if (models.hold) await models.hold;
      if (models.jevStatus !== 200)
        return json({ detail: { message: models.jevError } }, models.jevStatus);
      return json(models.decided(body));
    },
  };
  return models;
}
