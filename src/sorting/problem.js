import { statusError } from "../core/errors.js";

/** Why sorting stopped, and what to do about it. */
const messages = {
  ollama_offline: "Ollama isn’t running. Start or install it, then refresh.",
  ollama_failed: "Ollama couldn’t sort your mail. Its own logs may say why.",
  model_missing:
    "Ollama doesn’t have this model. Download it, or choose another, then refresh.",
  model_remote:
    "That Ollama model runs in the cloud. Choose one that runs on this computer.",
  model_not_chat:
    "That Ollama model only makes decisions. Choose it as an Ollama decision model instead.",
  model_not_decision:
    "That Ollama model can’t make decisions. Choose a decision model, such as pplx-decider-flash:4b.",
  lm_studio_offline: "LM Studio isn’t open. Open or install it, then refresh.",
  lm_studio_failed:
    "LM Studio couldn’t sort your mail. Its own logs may say why.",
  lm_studio_locked:
    "LM Studio wants an API token. Select AI settings to add one.",
  lm_studio_token_invalid: "That doesn’t look like an LM Studio API token.",
  lm_studio_token_refused:
    "LM Studio refused this API token. Check it, or create another.",
  lm_studio_model_missing:
    "LM Studio doesn’t have this model. Download it, or choose another, then refresh.",
  lm_studio_model_remote:
    "That LM Studio model is on another of your devices. Choose one that is on this computer.",
  lm_studio_model_not_chat:
    "That LM Studio model can’t sort mail. Choose a language model, such as google/gemma-4-e4b-qat.",
  claude_key_missing: "Add a Claude API key first.",
  claude_key_invalid: "That doesn’t look like a Claude API key.",
  claude_key_refused:
    "Claude refused this API key. Check it, or create another.",
  credit_needed:
    "Your Claude account has no API credit. Add some, then refresh.",
  claude_busy: "Claude is busy, or you’ve reached its limit. Refresh later.",
  claude_offline: "Couldn’t reach Claude. Check your connection, then refresh.",
  claude_failed: "Claude couldn’t sort your mail. Refresh to try again.",
  claude_consent_needed:
    "Sift needs your agreement before it sends this account’s mail to Claude. Select AI settings to choose.",
  jev_key_missing: "Add a Jev API key first.",
  jev_key_invalid: "That doesn’t look like a Jev API key.",
  jev_key_refused:
    "TypeSafe refused this API key. Check it, or create another.",
  jev_busy: "TypeSafe is busy, or you’ve reached its limit. Refresh later.",
  jev_offline: "Couldn’t reach TypeSafe. Check your connection, then refresh.",
  jev_failed: "Jev couldn’t sort your mail. Refresh to try again.",
  jev_consent_needed:
    "Sift needs your agreement before it sends this account’s mail to TypeSafe. Select AI settings to choose.",
  answers_unusable: "The model’s answers made no sense. Try a different model.",
  not_saved:
    "Sift couldn’t save those settings, so sorting is off for now. Try again.",
  settings_invalid: "Those settings aren’t valid.",
  unexpected:
    "Something went wrong in Sift while sorting. The logs have the details.",
};

/** @typedef {keyof typeof messages} SortingProblem */

/** Problems that are Sift's own fault, not that of what it was asked. */
const ownFaults = new Set(["not_saved", "unexpected"]);

/** @param {SortingProblem} code */
export const sortingError = (code) =>
  statusError(messages[code], ownFaults.has(code) ? 500 : 400, code);

/** @param {{ code?: string }} error */
export const isSortingError = (error) =>
  Object.hasOwn(messages, error.code ?? "");
