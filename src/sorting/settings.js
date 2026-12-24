import { log } from "../core/loggers.js";
import { claudeModels } from "./claude.js";

/**
 * @typedef {object} SortingSettings
 * @property {boolean} enabled
 * @property {"ollamaChat" | "ollamaDecision" | "claude" | "jev"} provider
 * @property {string} ollamaChatModel
 * @property {string} ollamaDecisionModel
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
  ollamaChatModel: "inkling-2-mini:26b-a5b-dflash2-nvfp4",
  ollamaDecisionModel: "pplx-decider-flash:4b",
  claudeModel: "haiku",
  preferences: "",
};

/** Whether `name` could name an Ollama model, as `name:tag` or a path. */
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
    claudeModel,
    preferences,
  } = value ?? {};
  return typeof enabled === "boolean" &&
    ["ollamaChat", "ollamaDecision", "claude", "jev"].includes(provider) &&
    isModelName(ollamaChatModel) &&
    isModelName(ollamaDecisionModel) &&
    Object.hasOwn(claudeModels, claudeModel) &&
    typeof preferences === "string" &&
    preferences.length <= maxPreferences
    ? {
        enabled,
        provider,
        ollamaChatModel,
        ollamaDecisionModel,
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
      const settings = parseSettings(value);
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
