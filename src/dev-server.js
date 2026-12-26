// Serves the page with the sample inbox over HTTP, for UI work and tests.
// Real Gmail access exists only in the desktop app: this server has no
// sign-in, so it must never hold a real mailbox.
import http from "node:http";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createSessionRoutes } from "./auth/session-routes.js";
import { createSession } from "./auth/session.js";
import { signInError } from "./auth/sign-in-error.js";
import { createApi } from "./core/api.js";
import { createAssets } from "./core/assets.js";
import { createFetcher } from "./core/http.js";
import { json } from "./core/json.js";
import { log } from "./core/loggers.js";
import { configureLogging } from "./core/logging.js";
import {
  createPreferenceRoutes,
  createThemeStore,
} from "./core/preferences.js";
import { createMemoryStore, createStores } from "./core/stores.js";
import { createLmStudioChat } from "./sorting/lm-studio.js";
import { createOllamaChat, createOllamaDecision } from "./sorting/ollama.js";
import { createClaude } from "./sorting/claude.js";
import { createJev } from "./sorting/jev.js";
import { createSettingsStore } from "./sorting/settings.js";
import { createSorter } from "./sorting/sorter.js";
import { createSortingRoutes } from "./sorting/sorting-routes.js";

/**
 * The same request for a handler. Throws for one that `fetch` could not make.
 *
 * @param {http.IncomingMessage} incoming
 */
function requestFrom(incoming) {
  const hasBody = !["GET", "HEAD"].includes(incoming.method ?? "");
  return new Request(new URL(incoming.url ?? "/", "http://sift"), {
    method: incoming.method,
    headers: Object.entries(incoming.headersDistinct).flatMap(
      ([name, values = []]) => values.map((value) => [name, value]),
    ),
    ...(hasBody && {
      body: /** @type {ReadableStream} */ (Readable.toWeb(incoming)),
      duplex: "half",
    }),
  });
}

/**
 * Whether a request could be from another site that is open in the browser. It
 * would act with whatever this server holds, such as an API key.
 *
 * @param {http.IncomingHttpHeaders} headers
 * @param {string} ownName The name this server was told to listen on.
 */
function isFromElsewhere(headers, ownName) {
  const { host = "", origin } = headers;
  const address = `http://${host}`;
  if (!URL.canParse(address)) return true;
  const name = new URL(address).hostname.replace(/^\[|\]$/g, "");
  // Any other name could be one that its owner has pointed at this computer.
  if (!isIP(name) && name !== "localhost" && name !== ownName) return true;
  if (origin !== undefined && origin !== address) return true;
  // The only sign of a GET made by another site's image or link.
  const site = headers["sec-fetch-site"] ?? "none";
  return site !== "same-origin" && site !== "none";
}

/**
 * Serve a `Request` → `Response` handler over HTTP. Only its own page, or
 * something that is not a web page, can use the API.
 *
 * @param {(request: Request) => Promise<Response>} handle
 * @param {{ host?: string }} [options]
 * @returns {http.Server}
 */
export function createDevServer(handle, { host = "localhost" } = {}) {
  /** @param {http.IncomingMessage} incoming */
  async function answer(incoming) {
    let request;
    try {
      request = requestFrom(incoming);
    } catch {
      return json({ error: "Bad request" }, 400);
    }
    const { pathname } = new URL(request.url);
    if (
      pathname.startsWith("/api/") &&
      isFromElsewhere(incoming.headers, host)
    ) {
      log.requests.warning("Refused {method} {path} from another site", {
        method: request.method,
        path: pathname,
      });
      return json({ error: "Only Sift’s own page can do that" }, 403);
    }
    return handle(request);
  }
  return http.createServer(async (incoming, outgoing) => {
    const response = await answer(incoming);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body) return outgoing.end();
    // A browser that goes away mid-response is not an error worth reporting.
    const body = /** @type {import("node:stream/web").ReadableStream} */ (
      response.body
    );
    await pipeline(Readable.fromWeb(body), outgoing).catch(() =>
      outgoing.destroy(),
    );
  });
}

/** Credentials that last as long as the process. */
function createMemoryCredentialStore() {
  let credentials = {};
  return {
    load: async () => ({ credentials, unreadable: false }),
    save: async (next) => void (credentials = next),
    clear: async () => void (credentials = {}),
    isPersistent: async () => false,
  };
}

/**
 * The API with the sample inbox open. Signing out shows the sign-in screen,
 * but signing in for real is refused.
 */
export function createSampleApi() {
  const session = createSession({
    store: createMemoryCredentialStore(),
    fetcher: createFetcher(),
    openBrowser: async () => {
      throw signInError("desktop_only");
    },
  });
  session.startDemo();
  const fetcher = createFetcher();
  // Forgotten when the server stops.
  const stores = createStores({ openStore: createMemoryStore });
  const themeStore = createThemeStore(stores.section("theme"));
  const sorter = createSorter({
    settingsStore: createSettingsStore(stores.section("sorting")),
    keyStore: createMemoryCredentialStore(),
    providers: {
      ollamaChat: createOllamaChat({ fetcher }),
      ollamaDecision: createOllamaDecision({ fetcher }),
      lmStudioChat: createLmStudioChat({ fetcher }),
      claude: createClaude({ fetcher }),
      jev: createJev({ fetcher }),
    },
  });
  return createApi({
    getWorkspace: session.workspace,
    assets: createAssets({ theme: themeStore.load }),
    routes: {
      ...createSessionRoutes(session),
      ...createSortingRoutes(sorter, session),
      ...createPreferenceRoutes(themeStore),
    },
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { level } = await configureLogging();
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || "127.0.0.1";
  const server = createDevServer(createSampleApi(), { host });
  server.once("error", (error) => {
    log.app.fatal("Could not listen on {host}:{port}: {reason}", {
      host,
      port,
      reason: error.message,
    });
    process.exitCode = 1;
  });
  server.listen(port, host, () =>
    log.app.info(
      "Sift sample inbox on http://{host}:{port} (log level {level})",
      { host, port, level },
    ),
  );
}
