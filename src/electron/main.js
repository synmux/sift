import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { app, dialog, protocol, shell } from "electron";
import ElectronStore from "electron-store";
import { parseClientFile } from "../auth/client-config.js";
import { createCredentialStore } from "../auth/credential-store.js";
import { createSessionRoutes } from "../auth/session-routes.js";
import { createSession } from "../auth/session.js";
import { createApi } from "../core/api.js";
import { createAssets } from "../core/assets.js";
import { createFetcher } from "../core/http.js";
import { log } from "../core/loggers.js";
import { configureLogging } from "../core/logging.js";
import {
  createPreferenceRoutes,
  createThemeStore,
} from "../core/preferences.js";
import { createStores } from "../core/stores.js";
import { createClaude } from "../sorting/claude.js";
import { createJev } from "../sorting/jev.js";
import { createLmStudioChat } from "../sorting/lm-studio.js";
import { createOllamaChat, createOllamaDecision } from "../sorting/ollama.js";
import { createSettingsStore } from "../sorting/settings.js";
import { createSorter } from "../sorting/sorter.js";
import { createSortingRoutes } from "../sorting/sorting-routes.js";
import { installMenu } from "./menu.js";
import { createSecureStorage } from "./secure-storage.js";
import { startUpdates } from "./updater.js";
import {
  createWindow,
  matchTheme,
  openInBrowser,
  pageUrl,
  pressButton,
  restrictWebContents,
} from "./window.js";

// Never `await` the app's readiness at the top level here: Electron only
// becomes ready once this module has finished, so it would wait for ever.

const { protocol: pageProtocol, host: pageHost } = new URL(pageUrl);
const scheme = pageProtocol.slice(0, -1);
/** `--hidden` runs without showing a window, for automated tests. */
const hidden = app.commandLine.hasSwitch("hidden");

protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

/** The project's own Google client, present only in builds that ship one. */
async function readBuiltInClient() {
  try {
    return parseClientFile(
      await readFile(
        new URL("../../oauth-client.json", import.meta.url),
        "utf8",
      ),
    );
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function start() {
  const fetcher = createFetcher();
  const cipher = createSecureStorage();
  const stores = createStores({
    openStore: (name, options) => new ElectronStore({ ...options, name }),
  });
  const themeStore = createThemeStore(stores.section("theme"));
  /** The saved theme, which the window has to match whenever it is used. */
  const useSavedTheme = () => {
    const theme = themeStore.load();
    matchTheme(theme);
    return theme;
  };
  useSavedTheme();
  const session = createSession({
    store: createCredentialStore({ slot: stores.slot("google"), cipher }),
    fetcher,
    openBrowser: (url) => shell.openExternal(url),
    builtInClient: await readBuiltInClient(),
  });
  // The system may ask the user before it unlocks their credentials. Open the
  // window meanwhile, and hold back only the answers that depend on them.
  const sorter = createSorter({
    settingsStore: createSettingsStore(stores.section("sorting")),
    keyStore: createCredentialStore({ slot: stores.slot("sorting"), cipher }),
    providers: {
      ollamaChat: createOllamaChat({ fetcher }),
      ollamaDecision: createOllamaDecision({ fetcher }),
      lmStudioChat: createLmStudioChat({ fetcher }),
      claude: createClaude({ fetcher }),
      jev: createJev({ fetcher }),
    },
  });
  const restored = Promise.all([
    session.restore().catch((error) => {
      log.app.error("Could not restore the last session: {error}", { error });
    }),
    sorter.restore().catch((error) => {
      log.app.error("Could not read the sorting settings: {error}", { error });
    }),
  ]);
  const handle = createApi({
    getWorkspace: session.workspace,
    assets: createAssets({ theme: useSavedTheme }),
    routes: {
      ...createSessionRoutes(session),
      ...createSortingRoutes(sorter, session),
      ...createPreferenceRoutes({
        ...themeStore,
        save(theme) {
          // First, as the page keeps the theme even if it can't be saved.
          matchTheme(theme);
          themeStore.save(theme);
        },
      }),
    },
  });

  protocol.handle(scheme, async (request) => {
    const { host, pathname } = new URL(request.url);
    if (host !== pageHost) return new Response(null, { status: 404 });
    if (pathname.startsWith("/api/")) await restored;
    return handle(request);
  });
  restrictWebContents();
  const openWindow = () => createWindow({ hidden, onFailed: crash });
  let window = openWindow();
  const showWindow = () => {
    if (window.isDestroyed()) window = openWindow();
    if (window.isMinimized()) window.restore();
    if (!hidden) window.show();
  };
  installMenu({
    openLink: openInBrowser,
    openLogs: () => shell.openPath(app.getPath("logs")),
    openSettings() {
      showWindow();
      pressButton(window, "aiSettings");
    },
  });
  app.on("second-instance", showWindow);
  if (!hidden) startUpdates({ openLink: openInBrowser });
  app.on("activate", showWindow);
}

/** Record a failure nothing else handled, tell the user, and stop. */
function crash(error) {
  log.app.fatal("Sift stopped unexpectedly: {error}", { error });
  if (!hidden)
    dialog.showErrorBox(
      "Sift stopped unexpectedly",
      `${error.message}\n\nThe details are in ${app.getPath("logs")}.`,
    );
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  process.on("uncaughtException", crash);
  // Closing the terminal Sift was started from breaks these. The log file
  // still has everything, so carry on.
  for (const stream of [process.stdout, process.stderr])
    stream.on("error", () => {});
  process.on("unhandledRejection", crash);
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  // Windows shows notifications only from an app it can match to a shortcut.
  // This is the `appId` in electron-builder.yml, which the installer gives it.
  if (process.platform === "win32") app.setAppUserModelId("as.syn.sift");
  // Tests should not take the keyboard away from whoever runs them.
  if (hidden && process.platform === "darwin")
    app.setActivationPolicy("accessory");
  // On macOS logs live outside the profile. Keep a separate one self-contained.
  if (app.commandLine.hasSwitch("user-data-dir"))
    app.setAppLogsPath(join(app.getPath("userData"), "logs"));
  const { level } = await configureLogging({
    logFile: join(app.getPath("logs"), "sift.log"),
  });
  app
    .whenReady()
    .then(() => {
      log.app.info("Sift {version} starting (log level {level})", {
        version: app.getVersion(),
        level,
        electron: process.versions.electron,
        platform: process.platform,
        architecture: process.arch,
      });
      return start();
    })
    .catch(crash);
}
