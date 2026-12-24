import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import he from "he";
import { createHash } from "node:crypto";
import { getLogger, withContext } from "@logtape/logtape";
import {
  appCategory,
  configureLogging,
  countOf,
  domainOf,
  hostOf,
  labelList,
} from "./logging.js";
const log = {
  server: getLogger([appCategory, "server"]),
  requests: getLogger([appCategory, "requests"]),
  oauth: getLogger([appCategory, "oauth"]),
  gmail: getLogger([appCategory, "gmail"]),
  unsubscribe: getLogger([appCategory, "unsubscribe"]),
  inbox: getLogger([appCategory, "inbox"]),
  actions: getLogger([appCategory, "actions"]),
};
const elapsedMs = (started) => Math.round(performance.now() - started);
const mock = process.env.SIFT_MOCK === "1";
const configured = [
  "GMAIL_REFRESH_TOKEN",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
].every((k) => process.env[k]);
let token,
  expiry = 0;
let tokenRefresh;
const metadataCache = new Map();
const metadataTtl = 30_000;
const stack = [];
let labels = [
  { id: "Label_1", name: "Read later", type: "user" },
  { id: "Label_2", name: "Work", type: "user" },
];
const sources = [
  [
    "The Daily Brief",
    "hello@dailybrief.example",
    12,
    "A little perspective for your Monday",
  ],
  [
    "Linear",
    "notifications@linear.example",
    7,
    "Your team’s weekly project update",
  ],
  [
    "Maya Chen",
    "maya@studio.example",
    4,
    "Re: A few thoughts on the next chapter",
  ],
  [
    "Field Notes",
    "letters@fieldnotes.example",
    6,
    "Issue 042 — Make room for good work",
  ],
  [
    "GitHub",
    "notifications@github.example",
    3,
    "[sift] Pull request ready for review",
  ],
  ["Are.na", "noreply@are.na.example", 2, "New connections in your channels"],
  ["Oliver Park", "oliver@studio.example", 1, "Coffee next week?"],
  [
    "Notion",
    "team@email.notion.example",
    5,
    "What’s new: a calmer way to organize",
  ],
];
const messages = sources.flatMap(([name, email, count, subject], i) =>
  Array.from({ length: count }, (_, j) => ({
    id: `mock-${i}-${j}`,
    threadId: `thread-${i}-${j}`,
    snippet:
      "A few things worth your attention. Here is what has been happening this week.",
    internalDate: String(Date.now() - (i * 47 + j * 170) * 60000),
    labelIds: ["INBOX", "UNREAD"],
    payload: {
      headers: [
        { name: "From", value: `${name} <${email}>` },
        { name: "Subject", value: j ? `${subject} · ${j + 1}` : subject },
        {
          name: "Date",
          value: new Date(
            Date.now() - (i * 47 + j * 170) * 60000,
          ).toUTCString(),
        },
        ...(i % 3 !== 2
          ? [
              {
                name: "List-Unsubscribe",
                value:
                  i === 1
                    ? "<mailto:leave@news.example?subject=Unsubscribe&body=Please%20remove%20me>"
                    : i === 3
                      ? " <https://news.example/unsubscribe/3>"
                      : `<https://news.example/unsubscribe/${i}>, <mailto:leave@news.example?subject=Unsubscribe>`,
              },
              {
                name: "List-Unsubscribe-Post",
                value: i === 1 || i === 3 ? "" : "List-Unsubscribe=One-Click",
              },
            ]
          : []),
      ],
      mimeType: "text/plain",
      body: {
        data: Buffer.from(
          `Hello,\n\n${subject}\n\nA few things worth your attention. We have been working on making everyday work a little more thoughtful, and wanted to share the latest with you.\n\nTake your time. The best ideas are worth sitting with.\n\nThanks,\n${name}`,
        ).toString("base64url"),
      },
    },
  })),
);
/**
 * `fetch` that logs one outbound call: its outcome at debug, or a network
 * failure at error. `trace.target` is logged in place of the URL, so each
 * caller decides how much of the address is safe to record.
 *
 * @param {string} url
 * @param {RequestInit} options
 * @param {{ logger: import("@logtape/logtape").Logger, target: string }} trace
 * @returns {Promise<Response>}
 */
async function tracedFetch(url, options, { logger, target }) {
  const method = options.method ?? "GET";
  const started = performance.now();
  try {
    const response = await fetch(url, options);
    logger.debug("{method} {target} {status} in {durationMs} ms", {
      method,
      target,
      status: response.status,
      durationMs: elapsedMs(started),
    });
    return response;
  } catch (error) {
    logger.error("{method} {target} failed after {durationMs} ms: {reason}", {
      method,
      target,
      durationMs: elapsedMs(started),
      reason: error.message,
    });
    throw error;
  }
}
const maxRetries = 3;
async function fetchWithBackoff(url, options, trace) {
  for (let attempt = 0; ; attempt++) {
    const response = await tracedFetch(url, options, trace);
    if (
      (response.status !== 429 && response.status < 500) ||
      attempt >= maxRetries
    ) {
      return response;
    }
    const retryAfter = response.headers.get("retry-after");
    const seconds = retryAfter === null ? NaN : Number(retryAfter);
    const serverDelay = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(retryAfter) - Date.now();
    const backoff = 500 * 2 ** attempt + Math.random() * 250;
    const delayMs = Math.round(
      Math.min(
        30_000,
        Math.max(0, Number.isFinite(serverDelay) ? serverDelay : backoff),
      ),
    );
    trace.logger.warning(
      "{target} returned {status}; retry {attempt} of {maxRetries} in {delayMs} ms",
      {
        target: trace.target,
        status: response.status,
        attempt: attempt + 1,
        maxRetries,
        delayMs,
      },
    );
    await response.body?.cancel();
    await delay(delayMs);
  }
}
async function accessToken() {
  if (token && Date.now() <= expiry) return token;
  if (!tokenRefresh) {
    tokenRefresh = (async () => {
      log.oauth.debug("Exchanging the refresh token for an access token");
      const r = await fetchWithBackoff(
        "https://oauth2.googleapis.com/token",
        {
          method: "POST",
          body: new URLSearchParams({
            client_id: process.env.GMAIL_CLIENT_ID,
            client_secret: process.env.GMAIL_CLIENT_SECRET,
            refresh_token: process.env.GMAIL_REFRESH_TOKEN,
            grant_type: "refresh_token",
          }),
        },
        { logger: log.oauth, target: "oauth2.googleapis.com/token" },
      );
      const data = await r.json();
      if (!r.ok) {
        const error =
          typeof data.error === "string"
            ? data.error.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 100)
            : "unknown_error";
        log.oauth.error("Gmail token exchange failed: {error}", {
          error,
          status: r.status,
        });
        throw new Error(`Gmail token exchange failed: ${error}`);
      }
      token = data.access_token;
      expiry = Date.now() + (data.expires_in - 60) * 1000;
      log.oauth.info("Access token refreshed; valid for {expiresInSeconds} s", {
        expiresInSeconds: data.expires_in,
      });
      return token;
    })().finally(() => {
      tokenRefresh = null;
    });
  }
  return tokenRefresh;
}
async function gmail(path, options = {}, retry = true) {
  if (!configured)
    throw Object.assign(new Error("Gmail credentials not configured"), {
      status: 503,
    });
  const usedToken = await accessToken();
  const request =
    !options.method || path === "messages/batchModify"
      ? fetchWithBackoff
      : tracedFetch;
  const target = path.split("?")[0];
  const r = await request(
    `https://gmail.googleapis.com/gmail/v1/users/me/${path}`,
    {
      ...options,
      headers: {
        Authorization: `Bearer ${usedToken}`,
        "Content-Type": "application/json",
      },
    },
    { logger: log.gmail, target },
  );
  if (r.status === 401 && retry) {
    log.gmail.warning(
      "Gmail rejected the access token for {target}; refreshing it and retrying once",
      { target },
    );
    if (token === usedToken) token = null;
    return gmail(path, options, false);
  }
  if (!r.ok) throw new Error(`Gmail request failed (${r.status})`);
  return r.status === 204 ? {} : r.json();
}
const header = (m, n) =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === n.toLowerCase())
    ?.value || "";
const urls = (m) =>
  (header(m, "List-Unsubscribe").match(/<([^>]+)>/g) || []).map((s) =>
    s.slice(1, -1),
  );
export function normalize(m) {
  const from = header(m, "From"),
    email = (from.match(/<([^>]+)>/)?.[1] || from).trim().toLowerCase();
  return {
    id: m.id,
    threadId: m.threadId,
    subject: header(m, "Subject") || "(No subject)",
    snippet: he.decode(m.snippet || ""),
    date: new Date(
      Number(m.internalDate) || Date.parse(header(m, "Date")) || 0,
    ).toISOString(),
    labelIds: m.labelIds || [],
    email,
    displayName: from.includes("<")
      ? from.split("<")[0].trim().replace(/^"|"$/g, "")
      : email,
    unsubscribe: {
      hasOneClick:
        /^List-Unsubscribe=One-Click$/i.test(
          header(m, "List-Unsubscribe-Post").trim(),
        ) && urls(m).some((u) => u.startsWith("https://")),
      mailto: urls(m).find((u) => u.startsWith("mailto:")) || null,
      http: urls(m).find((u) => /^https?:\/\//.test(u)) || null,
    },
  };
}
async function parallel(items, fn) {
  let index = 0;
  const out = [];
  await Promise.all(
    Array.from({ length: Math.min(10, items.length) }, async () => {
      while (index < items.length) {
        const i = index++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}
const metadata = (id) =>
  mock
    ? Promise.resolve(
        structuredClone(
          messages.find((m) => m.id === id) ||
            (() => {
              throw Object.assign(new Error("Message not found"), {
                status: 404,
              });
            })(),
        ),
      )
    : gmail(
        `messages/${encodeURIComponent(id)}?format=metadata&${["From", "Subject", "Date", "List-Unsubscribe", "List-Unsubscribe-Post"].map((h) => `metadataHeaders=${h}`).join("&")}`,
      );
async function unread() {
  let raw,
    cachedCount = 0,
    evictedCount = 0,
    truncated = false;
  if (mock)
    raw = messages.filter((m) =>
      ["INBOX", "UNREAD"].every((l) => m.labelIds.includes(l)),
    );
  else {
    let ids = [],
      page;
    do {
      const d = await gmail(
        `messages?q=${encodeURIComponent("is:unread in:inbox")}&maxResults=500${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`,
      );
      ids.push(...(d.messages || []));
      page = d.nextPageToken;
    } while (page && ids.length < 1000);
    truncated = Boolean(page);
    const activeIds = new Set(ids.map((m) => m.id));
    for (const id of metadataCache.keys())
      if (!activeIds.has(id)) {
        metadataCache.delete(id);
        evictedCount++;
      }
    raw = await parallel(ids.slice(0, 1000), async (m) => {
      const cached = metadataCache.get(m.id);
      if (cached && cached.expires > Date.now()) {
        cachedCount++;
        return cached.message;
      }
      const message = await metadata(m.id);
      metadataCache.set(m.id, { message, expires: Date.now() + metadataTtl });
      return message;
    });
  }
  const groups = new Map();
  for (const m of raw) {
    const n = normalize(m);
    if (!groups.has(n.email))
      groups.set(n.email, {
        email: n.email,
        displayName: n.displayName,
        messages: [],
      });
    groups.get(n.email).messages.push(n);
  }
  const sorted = [...groups.values()]
    .map((g) => {
      g.messages.sort((a, b) => b.date.localeCompare(a.date));
      return {
        ...g,
        count: g.messages.length,
        newestDate: g.messages[0].date,
        unsubscribe: g.messages[0].unsubscribe,
      };
    })
    .sort(
      (a, b) => b.count - a.count || b.newestDate.localeCompare(a.newestDate),
    );
  log.inbox.debug("Read {messages} ({cached} cached) into {groups}", {
    messages: countOf(raw.length, "unread message"),
    groups: countOf(sorted.length, "sender group"),
    messageCount: raw.length,
    fetched: raw.length - cachedCount,
    cached: cachedCount,
    evicted: evictedCount,
    truncated,
    groupCount: sorted.length,
    source: mock ? "mock" : "gmail",
  });
  return sorted;
}
async function modify(ids, add = [], remove = []) {
  log.inbox.debug(
    "Updating labels on {messages}: add {added}, remove {removed}",
    {
      messages: countOf(ids.length, "message"),
      added: labelList(add),
      removed: labelList(remove),
      messageCount: ids.length,
      add,
      remove,
    },
  );
  for (const id of ids) metadataCache.delete(id);
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    if (mock) {
      for (const m of messages.filter((m) => chunk.includes(m.id)))
        m.labelIds = [
          ...new Set([
            ...m.labelIds.filter((l) => !remove.includes(l)),
            ...add,
          ]),
        ];
    } else
      await gmail("messages/batchModify", {
        method: "POST",
        body: JSON.stringify({
          ids: chunk,
          addLabelIds: add,
          removeLabelIds: remove,
        }),
      });
  }
}
async function getLabels() {
  return mock
    ? labels
    : (await gmail("labels")).labels.filter((l) => l.type === "user");
}
async function action(data, record = true) {
  const { action, ids } = data;
  if (
    !["done", "read", "star", "label", "unsubscribe"].includes(action) ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((id) => typeof id !== "string") ||
    ids.length > 10000
  )
    throw Object.assign(new Error("Invalid action or message ids"), {
      status: 400,
    });
  let add = [],
    remove = [],
    method,
    url;
  const before = await parallel([...new Set(ids)], metadata);
  if (action === "unsubscribe") {
    const buckets = new Map();
    for (const m of before) {
      const email = normalize(m).email;
      if (!buckets.has(email)) buckets.set(email, []);
      buckets.get(email).push(m.id);
    }
    if (buckets.size > 1) {
      for (const groupIds of buckets.values()) {
        const newest = before
          .filter((m) => groupIds.includes(m.id))
          .sort((a, b) =>
            normalize(b).date.localeCompare(normalize(a).date),
          )[0];
        const info = normalize(newest).unsubscribe;
        if (!info.hasOneClick && !info.mailto && !info.http)
          throw Object.assign(
            new Error("One selected sender has no unsubscribe link"),
            { status: 400 },
          );
      }
      const results = [];
      try {
        for (const groupIds of buckets.values())
          results.push(await actionForGroup(groupIds));
      } catch (e) {
        log.actions.error(
          "Unsubscribe failed after {completedCount} of {senders}; reversing their archives: {reason}",
          {
            senders: countOf(buckets.size, "sender"),
            completedCount: results.length,
            senderCount: buckets.size,
            reason: e.message,
          },
        );
        for (const result of results)
          await parallel(result.undo.changes, (c) =>
            modify([c.id], c.add, c.remove),
          );
        throw new Error(
          `${e.message}. Archives reversed; any completed unsubscribe cannot be undone.`,
        );
      }
      const entry = { action, changes: results.flatMap((r) => r.undo.changes) };
      if (record) {
        stack.push(entry);
        if (stack.length > 20) stack.shift();
      }
      return {
        ok: true,
        action,
        method: results.map((r) => r.method).join(", "),
        urls: results.map((r) => r.url).filter(Boolean),
        undo: entry,
      };
    }
    async function actionForGroup(groupIds) {
      return actionCall({ action: "unsubscribe", ids: groupIds }, false);
    }
  }
  if (action === "done" || action === "unsubscribe")
    remove = ["UNREAD", "INBOX"];
  if (action === "read") remove = ["UNREAD"];
  if (action === "star") add = ["STARRED"];
  if (action === "label") {
    let id = data.labelId;
    const all = await getLabels();
    if (!id) {
      const name = data.labelName?.trim();
      if (!name || name.length > 225)
        throw Object.assign(new Error("A label name is required"), {
          status: 400,
        });
      let label = all.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (!label) {
        label = mock
          ? { id: `Label_${Date.now()}`, name, type: "user" }
          : await gmail("labels", {
              method: "POST",
              body: JSON.stringify({ name }),
            });
        if (mock) labels.push(label);
        log.actions.info("Created label {labelName}", {
          labelName: label.name,
          labelId: label.id,
        });
      }
      id = label.id;
    }
    if (!id || !(await getLabels()).some((l) => l.id === id))
      throw Object.assign(new Error("Unknown user label"), { status: 400 });
    add = [id];
  }
  if (action === "unsubscribe") {
    const newest = [...before].sort((a, b) =>
      normalize(b).date.localeCompare(normalize(a).date),
    )[0];
    const info = normalize(newest).unsubscribe;
    if (info.hasOneClick) {
      method = "one-click";
      const oneClickUrl = info.http.startsWith("https://")
        ? info.http
        : urls(newest).find((u) => u.startsWith("https://"));
      // Rejected here so fetch never echoes the tokenised URL in its error.
      if (!URL.canParse(oneClickUrl))
        throw new Error("Unsubscribe link is not a valid URL");
      // Unsubscribe paths usually carry a per-recipient token: log the host only.
      const destination = hostOf(oneClickUrl);
      if (!mock) {
        const r = await tracedFetch(
          oneClickUrl,
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "List-Unsubscribe=One-Click",
            redirect: "error",
            signal: AbortSignal.timeout(15000),
          },
          { logger: log.unsubscribe, target: destination },
        );
        if (!r.ok) {
          log.unsubscribe.warning(
            "One-click unsubscribe to {destination} returned {status}",
            { destination, status: r.status },
          );
          throw new Error("Unsubscribe request failed");
        }
      }
      log.unsubscribe.info(
        mock
          ? "Mock mode: skipped one-click unsubscribe to {destination}"
          : "Sent one-click unsubscribe to {destination}",
        { method, destination },
      );
    } else if (info.mailto) {
      method = "mailto";
      const u = new URL(info.mailto);
      const to = decodeURIComponent(u.pathname),
        subject = u.searchParams.get("subject") || "Unsubscribe",
        body = u.searchParams.get("body") || "";
      if (/[\r\n]/.test(to + subject))
        throw new Error("Invalid unsubscribe email");
      // The local part can identify the recipient: log the domain only.
      const destination = domainOf(to);
      if (!mock)
        await gmail("messages/send", {
          method: "POST",
          body: JSON.stringify({
            raw: Buffer.from(
              `To: ${to}\r\nSubject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${body}`,
            ).toString("base64url"),
          }),
        });
      log.unsubscribe.info(
        mock
          ? "Mock mode: skipped unsubscribe email to {destination}"
          : "Sent unsubscribe email to {destination}",
        { method, destination },
      );
    } else if (info.http) {
      method = "http";
      url = info.http;
      log.unsubscribe.info(
        "Unsubscribe for {destination} needs the browser; returning the link",
        { method, destination: hostOf(url) },
      );
    } else
      throw Object.assign(new Error("This sender has no unsubscribe link"), {
        status: 400,
      });
  }
  const changes = before.map((m) => ({
    id: m.id,
    add: m.labelIds.filter((l) => remove.includes(l)),
    remove: add.filter((l) => !m.labelIds.includes(l)),
  }));
  await modify(ids, add, remove);
  const entry = { action, changes };
  if (record) {
    stack.push(entry);
    if (stack.length > 20) stack.shift();
  }
  log.actions.info("Applied {action} to {messages}", {
    action,
    messages: countOf(before.length, "message"),
    messageCount: before.length,
    method,
  });
  return { ok: true, action, method, url, undo: entry };
}
const actionCall = action;
export function bodyText(p) {
  const find = (part, mime) => {
    if (part.mimeType === mime && part.body?.data)
      return Buffer.from(part.body.data, "base64url").toString();
    for (const child of part.parts || []) {
      const text = find(child, mime);
      if (text) return text;
    }
    return "";
  };
  return (
    find(p, "text/plain") ||
    find(p, "text/html")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
  );
}
let mutation = Promise.resolve();
let requestCount = 0;
/** Route one request. Thrown errors are answered and logged by `serveRequest`. */
async function route(req, res, send) {
  const url = new URL(req.url, "http://sift");
  if (req.method === "GET" && url.pathname === "/api/unread")
    return send(200, {
      groups: await unread(),
      mock,
      refreshedAt: new Date().toISOString(),
    });
  if (req.method === "GET" && url.pathname === "/api/labels")
    return send(200, {
      labels: (await getLabels()).sort((a, b) => a.name.localeCompare(b.name)),
    });
  if (req.method === "GET" && url.pathname.startsWith("/api/message/")) {
    const id = decodeURIComponent(url.pathname.slice(13));
    const m = mock
      ? await metadata(id)
      : await gmail(`messages/${encodeURIComponent(id)}?format=full`);
    return send(200, {
      id,
      text: bodyText(m.payload) || m.snippet || "(No text content)",
    });
  }
  if (
    req.method === "POST" &&
    ["/api/action", "/api/undo"].includes(url.pathname)
  ) {
    if (
      req.headers.origin &&
      req.headers.origin !== `http://${req.headers.host}` &&
      req.headers.origin !== `https://${req.headers.host}`
    )
      return send(403, { error: "Cross-origin request rejected" });
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 200000)
        return send(413, { error: "Request too large" });
    }
    let data;
    try {
      data = JSON.parse(body || "{}");
    } catch {
      return send(400, { error: "Invalid JSON" });
    }
    const work = mutation.then(async () => {
      if (url.pathname === "/api/action") return action(data);
      const entry = stack.at(-1);
      if (!entry)
        throw Object.assign(new Error("Nothing to undo"), { status: 400 });
      await parallel(entry.changes, (c) => modify([c.id], c.add, c.remove));
      stack.pop();
      log.actions.info(
        "Undid {action} on {messages}; {remaining} left in undo history",
        {
          action: entry.action,
          messages: countOf(entry.changes.length, "message"),
          restoredCount: entry.changes.length,
          remaining: stack.length,
        },
      );
      return {
        ok: true,
        action: entry.action,
        restored: entry.changes.length,
        note:
          entry.action === "unsubscribe"
            ? "Archive reversed; unsubscribe cannot be undone."
            : undefined,
      };
    });
    mutation = work.catch(() => {});
    return send(200, await work);
  }
  // index.html declares no icon, so browsers probe this path on every load;
  // answer it quietly rather than logging a 404 warning each time.
  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    res.writeHead(204, { "Cache-Control": "max-age=86400" });
    return res.end();
  }
  const files = {
    "/": "index.html",
    "/app.js": "app.js",
    "/style.css": "style.css",
  };
  if (req.method === "GET" && files[url.pathname]) {
    const content = await readFile(
      fileURLToPath(new URL(files[url.pathname], import.meta.url)),
    );
    const themeScript =
      url.pathname === "/"
        ? content
            .toString()
            .match(/<script id="theme-init">([\s\S]*?)<\/script>/)?.[1]
        : null;
    const scriptPolicy = themeScript
      ? ` 'sha256-${createHash("sha256").update(themeScript).digest("base64")}'`
      : "";
    res.writeHead(200, {
      "Content-Type": url.pathname.endsWith(".js")
        ? "text/javascript"
        : url.pathname.endsWith(".css")
          ? "text/css"
          : "text/html",
      "Content-Security-Policy": `default-src 'self'; style-src 'self'; script-src 'self'${scriptPolicy}; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
    });
    return res.end(content);
  }
  send(404, { error: "Not found" });
}
/**
 * Answer one request and log its outcome once: info on success, warning on
 * a client error (with the thrown reason, if any), error on a server error
 * (with the Error itself, so the stack is printed). Query strings are never
 * logged.
 */
async function serveRequest(req, res) {
  const started = performance.now();
  const send = (status, data) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  let failure;
  try {
    await route(req, res, send);
  } catch (error) {
    failure = error;
    send(error.status || 502, { error: error.message });
  }
  const status = res.statusCode;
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
      method: req.method,
      path: (req.url ?? "/").split("?")[0],
      status,
      durationMs: elapsedMs(started),
      ...detail.properties,
    },
  );
}
const server = http.createServer((req, res) =>
  withContext({ requestId: ++requestCount }, () => serveRequest(req, res)),
);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { level } = await configureLogging();
  const port = process.env.PORT || 8080;
  const host = process.env.HOST || "127.0.0.1";
  if (!mock && !configured)
    log.server.warning(
      "Gmail credentials are not configured; inbox requests will fail with 503 until GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN are set",
    );
  server.once("error", (error) => {
    log.server.fatal("Could not listen on {host}:{port}: {reason}", {
      host,
      port,
      reason: error.message,
    });
    process.exitCode = 1;
  });
  server.listen(port, host, () =>
    log.server.info(
      "Sift listening on http://{host}:{port} ({mode}, log level {level})",
      { host, port, mode: mock ? "mock inbox" : "Gmail", level },
    ),
  );
}
export { server, unread, action };
