import { withContext } from "@logtape/logtape";
import { statusError } from "./errors.js";
import { json, readJson } from "./json.js";
import { elapsedMs, log } from "./loggers.js";
import { countOf } from "./logging.js";
import { bodyText, groupMessages } from "./mail.js";

/**
 * @typedef {object} Workspace The mailbox in use, and the actions on it.
 * @property {import("./mailbox-gmail.js").Mailbox} mailbox
 * @property {ReturnType<typeof import("./actions.js").createActions>} actions
 */

async function readInbox(mailbox, refresh) {
  const { messages, loaded, total, complete, truncated, error } =
    await mailbox.unread({ refresh });
  const groups = groupMessages(messages);
  log.inbox.debug("Read {messages} of {total} into {groups}", {
    messages: countOf(messages.length, "unread message"),
    groups: countOf(groups.length, "sender group"),
    messageCount: messages.length,
    total,
    complete,
    truncated,
    groupCount: groups.length,
    source: mailbox.kind,
  });
  return {
    groups,
    loaded,
    total,
    complete,
    truncated,
    error,
    mock: mailbox.kind === "mock",
    refreshedAt: new Date().toISOString(),
  };
}

/**
 * Sift's whole HTTP surface as one function, so that a dev server and
 * Electron's private scheme can both serve it.
 *
 * @param {object} dependencies
 * @param {() => Workspace} dependencies.getWorkspace Throws when there is no
 *   mailbox to work on.
 * @param {(pathname: string) => Promise<Response | null>} dependencies.assets
 * @param {Record<string, (request: Request) => Promise<Response>>} [dependencies.routes]
 *   Further routes, keyed by method and path.
 * @returns {(request: Request) => Promise<Response>}
 */
export function createApi({ getWorkspace, assets, routes: extraRoutes }) {
  let requestCount = 0;

  /** @type {Record<string, (request: Request) => Promise<Response>>} */
  const routes = {
    // Listing the inbox again on every progress check would waste quota, so
    // `?continue=1` only reports on the load already under way.
    "GET /api/unread": async (request) =>
      json(
        await readInbox(
          getWorkspace().mailbox,
          !new URL(request.url).searchParams.has("continue"),
        ),
      ),
    "GET /api/labels": async () =>
      json({
        labels: (await getWorkspace().mailbox.labels()).sort((first, second) =>
          first.name.localeCompare(second.name),
        ),
      }),
    // index.html declares no icon, so browsers probe this path on every load;
    // answer it quietly rather than logging a 404 warning each time.
    "GET /favicon.ico": async () =>
      new Response(null, {
        status: 204,
        headers: { "Cache-Control": "max-age=86400" },
      }),
    "POST /api/action": async (request) =>
      json(await getWorkspace().actions.perform(await readJson(request))),
    "POST /api/undo": async () => json(await getWorkspace().actions.undo()),
    ...extraRoutes,
  };

  /** @param {string} encodedId As it is in the address. */
  async function readMessage(encodedId) {
    let id = "";
    try {
      id = decodeURIComponent(encodedId).trim();
    } catch {
      // Reported below, as an empty one is.
    }
    if (!id) throw statusError("Invalid message id", 400);
    const message = await getWorkspace().mailbox.full(id);
    return json({
      id,
      text: bodyText(message.payload) || message.snippet || "(No text content)",
    });
  }

  async function route(request) {
    const { pathname } = new URL(request.url);
    const key = `${request.method} ${pathname}`;
    if (Object.hasOwn(routes, key)) return routes[key](request);
    if (request.method === "GET") {
      if (pathname.startsWith("/api/message/"))
        return readMessage(pathname.slice("/api/message/".length));
      const asset = await assets(pathname);
      if (asset) return asset;
    }
    return json({ error: "Not found" }, 404);
  }

  /**
   * Answer one request and log its outcome once: info on success, warning on
   * a client error (with the thrown reason, if any), error on a server error
   * (with the Error itself, so the stack is printed). Query strings are never
   * logged.
   */
  async function answer(request) {
    const started = performance.now();
    let response;
    let failure;
    try {
      response = await route(request);
    } catch (error) {
      failure = error;
      response = json(
        // Only our own status errors carry a code meant for the page.
        {
          error: error.message,
          ...(error.status && error.code && { code: error.code }),
          // What was already done matters, whatever the error came from.
          ...(error.mustShow && { mustShow: true }),
        },
        error.status || 502,
      );
    }
    const { status } = response;
    const level = status >= 500 ? "error" : status >= 400 ? "warning" : "info";
    const detail =
      failure === undefined
        ? { suffix: "", properties: {} }
        : status >= 500
          ? { suffix: ": {error}", properties: { error: failure } }
          : { suffix: ": {reason}", properties: { reason: failure.message } };
    log.requests[level](
      `{method} {path} {status} in {durationMs} ms${detail.suffix}`,
      {
        method: request.method,
        path: new URL(request.url).pathname,
        status,
        durationMs: elapsedMs(started),
        ...detail.properties,
      },
    );
    return response;
  }

  return (request) =>
    withContext({ requestId: ++requestCount }, () => answer(request));
}
