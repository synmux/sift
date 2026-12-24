import Anthropic from "@anthropic-ai/sdk";
import { log } from "../core/loggers.js";
import {
  answerSchema,
  describeMail,
  instructionsFor,
  readAnswer,
} from "./categories.js";
import { sortingError } from "./problem.js";

/** The names Sift offers, and the model each stands for. */
export const claudeModels = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-6",
  opus: "claude-opus-5-6",
};

/** Express a failure from Claude as one the user can act on. */
function explain(error) {
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  )
    return sortingError("claude_key_refused");
  if (
    error instanceof Anthropic.PaymentRequiredError ||
    (error instanceof Anthropic.BadRequestError &&
      /credit balance/i.test(error.message))
  )
    return sortingError("credit_needed");
  if (
    error instanceof Anthropic.RateLimitError ||
    error instanceof Anthropic.InternalServerError
  )
    return sortingError("claude_busy");
  if (error instanceof Anthropic.APIConnectionError)
    return sortingError("claude_offline");
  if (error instanceof Anthropic.APIError) return sortingError("claude_failed");
  return error;
}

/**
 * Sorts mail with Claude, using the user's own API key.
 *
 * @param {{ fetcher: Pick<import("../core/http.js").Fetcher, "tracedFetch"> }} dependencies
 * @returns {import("./sorter.js").Provider}
 */
export function createClaude({ fetcher }) {
  return {
    batchSize: 20,
    async ask(messages, { model, apiKey, preferences, signal }) {
      // Without a key, the SDK looks for someone's credentials by itself.
      if (!apiKey) throw sortingError("claude_key_missing");
      // The SDK can also read an address and credentials from the environment.
      // Set them here, so mail goes only to Anthropic, with the user's key.
      const client = new Anthropic({
        apiKey,
        authToken: null,
        baseURL: "https://api.anthropic.com",
        logLevel: "off",
        fetch: (url, options) =>
          fetcher.tracedFetch(String(url), options ?? {}, {
            logger: log.sorting,
            target: "Claude",
          }),
      });
      try {
        const response = await client.messages.create(
          {
            model: claudeModels[model],
            max_tokens: 4000,
            system: instructionsFor(preferences),
            messages: [{ role: "user", content: describeMail(messages) }],
            output_config: {
              effort: "low",
              format: {
                type: "json_schema",
                schema: answerSchema(messages.length),
              },
            },
          },
          { signal },
        );
        // Any other ending, such as a refusal, leaves nothing to rely on.
        const text =
          response.stop_reason === "end_turn"
            ? response.content
                .flatMap((block) => (block.type === "text" ? [block.text] : []))
                .join("")
            : "";
        return readAnswer(text, messages.length);
      } catch (error) {
        throw explain(error);
      }
    },
  };
}
