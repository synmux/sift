import { log } from "../core/loggers.js";
import { claudeModels } from "./claude.js";

/**
 * @typedef {object} SortingSettings
 * @property {boolean} enabled
 * @property {"ollamaChat" | "ollamaDecision" | "lmStudioChat" | "claude" | "jev"} provider
 * @property {string} ollamaChatModel
 * @property {string} ollamaDecisionModel
 * @property {string} lmStudioChatModel
 * @property {boolean} thinking Whether a language model on this computer may
 *   think before it answers.
 * @property {keyof typeof claudeModels} claudeModel
 * @property {string} preferences The user's own rules about their mail, in
 *   plain words, or nothing.
 */

/** As many characters as the preferences may have. The page allows no more. */
const maxPreferences = 2000;

/** @type {SortingSettings} */
export const defaultSettings = {
  enabled: false,
  provider: "ollamaChat",
  ollamaChatModel: "gemma4:e4b-it-qat",
  ollamaDecisionModel: "pplx-decider-flash:4b",
  // The same model as Ollama's, by LM Studio's name for it.
  lmStudioChatModel: "google/gemma-4-e4b-qat",
  // It gets a few more emails right, but takes many times as long.
  thinking: false,
  claudeModel: "haiku",
  preferences: "",
};

/**
 * Whether `name` could name a model on this computer: `name:tag` or a path for
 * Ollama, and `publisher/name`, perhaps with `@variant`, for LM Studio.
 */
const isModelName = (name) =>
  typeof name === "string" && /^[\w.:/@-]{1,200}$/.test(name);

/**
 * The settings in `value`, or null if any is missing or wrong.
 *
 * @param {any} value
 * @returns {SortingSettings | null}
 */
export function parseSettings(value) {
  const {
    enabled,
    provider,
    ollamaChatModel,
    ollamaDecisionModel,
    lmStudioChatModel,
    thinking,
    claudeModel,
    preferences,
  } = value ?? {};
  return typeof enabled === "boolean" &&
    ["ollamaChat", "ollamaDecision", "lmStudioChat", "claude", "jev"].includes(
      provider,
    ) &&
    isModelName(ollamaChatModel) &&
    isModelName(ollamaDecisionModel) &&
    isModelName(lmStudioChatModel) &&
    typeof thinking === "boolean" &&
    Object.hasOwn(claudeModels, claudeModel) &&
    typeof preferences === "string" &&
    preferences.length <= maxPreferences
    ? {
        enabled,
        provider,
        ollamaChatModel,
        ollamaDecisionModel,
        lmStudioChatModel,
        thinking,
        claudeModel,
        preferences,
      }
    : null;
}

/**
 * Keeps the sorting settings in a section of the preferences. The API keys are
 * secrets, and live in a credential store instead.
 *
 * @param {import("../core/stores.js").Section} section
 */
export function createSettingsStore(section) {
  return {
    /** @returns {Promise<SortingSettings>} */
    async load() {
      const value = section.read();
      if (value === undefined) return defaultSettings;
      // Older settings lack what Sift didn't know then: a model for LM Studio,
      // and whether to let one think. Calling them damaged would lose the
      // user's preferences.
      const { lmStudioChatModel, thinking } = defaultSettings;
      const settings = parseSettings({
        lmStudioChatModel,
        thinking,
        ...value,
      });
      if (settings) return settings;
      // Whoever wrote the settings may have turned sorting off, so stay off.
      log.sorting.warning("The sorting settings are damaged; sorting is off");
      return { ...defaultSettings, enabled: false };
    },
    /** @param {SortingSettings} settings */
    async save(settings) {
      section.write(settings);
    },
  };
}
