// How the user likes the page. The page cannot keep this itself, so it asks
// Sift to, and is served already dressed the way it was left.
import { statusError } from "./errors.js";
import { json, readJson } from "./json.js";
import { log } from "./loggers.js";

/** @typedef {"dark" | "light"} Theme */

/** @type {readonly Theme[]} */
export const themes = ["dark", "light"];

/** Log the code alone, as the rest of the error names the file's path. */
const logFailure = (attempt, error) =>
  log.app.warning("Could not {attempt} the theme: {code}", {
    attempt,
    code: error.code ?? error.name,
  });

/** @param {import("./stores.js").Section} section */
export function createThemeStore(section) {
  return {
    /**
     * The page is served in this, so a file that can't be read must not stop
     * it.
     *
     * @returns {Theme} Dark, unless a theme Sift knows was saved.
     */
    load() {
      try {
        const saved = section.read();
        return themes.find((theme) => theme === saved) ?? "dark";
      } catch (error) {
        logFailure("read", error);
        return "dark";
      }
    },
    /** @param {Theme} theme */
    save(theme) {
      try {
        section.write(theme);
      } catch (error) {
        logFailure("save", error);
        throw statusError("Sift couldn’t save the theme", 500);
      }
    },
  };
}

/**
 * The page's preferences as API routes, for `createApi`.
 *
 * @param {ReturnType<typeof createThemeStore>} themeStore
 * @returns {Record<string, (request: Request) => Promise<Response>>}
 */
export const createPreferenceRoutes = (themeStore) => ({
  "GET /api/preferences": async () => json({ theme: themeStore.load() }),
  "POST /api/preferences/theme": async (request) => {
    const body = await readJson(request);
    const theme = themes.find((known) => known === body?.theme);
    if (!theme) throw statusError("Unknown theme", 400);
    themeStore.save(theme);
    return json({ theme });
  },
});
