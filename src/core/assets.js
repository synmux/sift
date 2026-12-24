import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { themes } from "./preferences.js";

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/** The page's files by path. Nothing outside this list is ever served. */
const files = {
  "/": "index.html",
  ...Object.fromEntries(
    [
      "api.js",
      "app.js",
      "connect.js",
      "dom.js",
      "links.js",
      "progress.js",
      "sorting.js",
      "style.css",
      "theme.js",
      "view.js",
    ].map((name) => [`/${name}`, name]),
  ),
};

const contentSecurityPolicy =
  "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

const themeAttribute = /(<html\b[^>]*\sdata-theme=")[^"]*(?=")/;

/**
 * The page's markup, set to a theme before the browser first paints it.
 *
 * @param {string} markup
 * @param {string | undefined} theme Anything unknown is dark.
 */
const inTheme = (markup, theme) =>
  markup.replace(
    themeAttribute,
    (_match, opening) =>
      `${opening}${themes.find((known) => known === theme) ?? "dark"}`,
  );

/**
 * Serves the page's own files, and nothing else.
 *
 * @param {object} [options]
 * @param {URL} [options.directory]
 * @param {() => import("./preferences.js").Theme} [options.theme] The saved
 *   theme, read each time the page is served.
 * @returns {(pathname: string) => Promise<Response | null>} Null for a path
 *   that is not one of the page's files.
 */
export function createAssets({
  directory = new URL("../../ui/", import.meta.url),
  theme,
} = {}) {
  return async (pathname) => {
    if (!Object.hasOwn(files, pathname)) return null;
    const name = files[pathname];
    let content = await readFile(new URL(name, directory));
    if (pathname === "/")
      content = Buffer.from(inTheme(content.toString(), theme?.()));
    return new Response(content, {
      headers: {
        "Content-Type": contentTypes[extname(name)],
        "Content-Security-Policy": contentSecurityPolicy,
      },
    });
  };
}
