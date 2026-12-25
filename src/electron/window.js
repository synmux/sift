import { app, BrowserWindow, nativeTheme, session, shell } from "electron";
import { isExternalLink } from "../core/external-links.js";
import { log } from "../core/loggers.js";
import { hostOf } from "../core/logging.js";
import { createReloadLimit } from "../core/reload-limit.js";

export const pageUrl = "app://sift/";
/** Each theme's `--bg`, so the window never flashes another colour. */
const backgroundColors = { dark: "#1e1e2e", light: "#fcfcfc" };
/** How long the page may take before an empty window is better than none. */
const slowStartMs = 1000;

/** Open a link in the user's browser, if it is safe to. */
export async function openInBrowser(link) {
  if (!isExternalLink(link)) {
    log.app.warning("Refused to open a link that is not a web address");
    return;
  }
  try {
    await shell.openExternal(link);
  } catch (error) {
    log.app.error("Could not open a link to {destination}: {reason}", {
      destination: hostOf(link),
      reason: error.message,
    });
  }
}

/**
 * Hold every page to Sift's own content: no permissions, no navigation, no
 * new windows, no embedded pages, no spelling dictionary from Google. Links go
 * to the user's browser.
 */
export function restrictWebContents() {
  session.defaultSession.setPermissionRequestHandler(
    (_contents, _permission, decide) => decide(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  // With a language set, Electron asks Google for its spelling dictionary at
  // each start, even when no window checks spelling. Does nothing on macOS.
  session.defaultSession.setSpellCheckerLanguages([]);
  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      openInBrowser(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event) => {
      if (event.url !== pageUrl) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}

/**
 * Match what the system draws, such as the title bar and dialogs, to Sift's
 * theme. Windows that open later match it too.
 *
 * @param {import("../core/preferences.js").Theme} theme
 */
export function matchTheme(theme) {
  nativeTheme.themeSource = theme;
  for (const window of BrowserWindow.getAllWindows())
    window.setBackgroundColor(backgroundColors[theme]);
}

/**
 * Press a button on the page, if it is on show and no dialog is in the way. A
 * page that has only just opened is given time to choose its screen.
 *
 * @param {BrowserWindow} window
 * @param {string} id
 */
export async function pressButton(window, id) {
  try {
    // Ends in nothing, as Sift takes no answers from the page.
    await window.webContents.executeJavaScript(`(async () => {
      for (let wait = 0; wait < 100 && !document.body.dataset.screen; wait++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const button = document.getElementById(${JSON.stringify(id)});
      const isCovered = document.querySelector("dialog[open]") !== null;
      if (button?.checkVisibility() && !isCovered) button.click();
    })()`);
  } catch {
    // Without the error: the page may have put what a message says in it.
    log.app.error("Could not press a button on the page");
  }
}

/**
 * Open Sift's window, where the user last left it.
 *
 * @param {object} options
 * @param {boolean} [options.hidden]
 * @param {(error: Error) => void} options.onFailed Called when the page keeps
 *   stopping, however often it is loaded again.
 * @returns {BrowserWindow}
 */
export function createWindow({ hidden = false, onFailed }) {
  const window = new BrowserWindow({
    // Electron keeps the window's place under this name.
    name: "main",
    windowStatePersistence: true,
    width: 1240,
    height: 820,
    minWidth: 480,
    minHeight: 400,
    show: false,
    backgroundColor:
      backgroundColors[nativeTheme.shouldUseDarkColors ? "dark" : "light"],
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Sift has nothing to spell-check.
      spellcheck: false,
    },
  });
  if (!hidden) {
    // A first start can be slow, while the system checks the app.
    const show = () =>
      window.isDestroyed() || window.isVisible() || window.show();
    window.once("ready-to-show", show);
    setTimeout(show, slowStartMs);
  }
  window.webContents.once("did-finish-load", () =>
    log.app.info("Sift window ready"),
  );
  const mayReload = createReloadLimit();
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    log.app.error("The page stopped: {reason}", { reason });
    if (reason === "clean-exit") return;
    if (mayReload()) window.reload();
    else onFailed(new Error("The page keeps stopping"));
  });
  window.loadURL(pageUrl);
  return window;
}
