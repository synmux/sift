import { setTimeout as delay } from "node:timers/promises";
import { log, logLabelChange } from "./loggers.js";
import { isUnread } from "./mail.js";
import { parallel } from "./parallel.js";

const messageLimit = 1000;
const batchLimit = 1000;
const loaderCount = 10;
/** Summaries kept for messages that have left the inbox, so undo is cheap. */
const cacheLimit = 5000;
const defaultWaitMs = 2000;
const summaryQuery = new URLSearchParams([
  ["format", "metadata"],
  ...[
    "From",
    "Subject",
    "Date",
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
    "X-GitHub-Reason",
    "X-GitHub-Recipient",
    "X-GitHub-Sender",
  ].map((name) => ["metadataHeaders", name]),
]);

/**
 * @typedef {object} InboxSnapshot
 * @property {import("./mail.js").RawMessage[]} messages Loaded so far, newest
 *   first.
 * @property {number} loaded
 * @property {number} total Unread messages found, loaded or not.
 * @property {boolean} complete
 * @property {boolean} truncated Whether the inbox holds more than Sift reads.
 * @property {string | null} error What stopped the load, if something did.
 */

/**
 * @typedef {object} Mailbox
 * @property {"gmail" | "mock"} kind
 * @property {() => Promise<string | null>} account The mailbox's address.
 * @property {(options?: { refresh?: boolean, waitMs?: number }) => Promise<InboxSnapshot>} unread
 *   Unread inbox messages. `refresh` looks for changes first; `waitMs` bounds
 *   how long to wait for a load to finish.
 * @property {(ids: string[]) => Promise<import("./mail.js").RawMessage[]>} current
 *   Messages to act on, with the labels they have now.
 * @property {(id: string) => Promise<import("./mail.js").RawMessage>} full
 * @property {(ids: string[], add?: string[], remove?: string[]) => Promise<void>} modify
 * @property {() => Promise<{ id: string, name: string }[]>} labels User labels only.
 * @property {(name: string) => Promise<{ id: string, name: string }>} createLabel
 * @property {(raw: string) => Promise<void>} send Send a base64url MIME message.
 * @property {() => void} close Stop any load under way.
 * @property {AbortSignal} signal Aborted when the mailbox closes.
 */

const isGone = (error) => error.gmailStatus === 404;

/** A message after one label change. */
const relabelled = (message, { add, remove }) => ({
  ...message,
  labelIds: [
    ...new Set([
      ...(message.labelIds ?? []).filter((label) => !remove.includes(label)),
      ...add,
    ]),
  ],
});

/**
 * The signed-in user's Gmail inbox.
 *
 * Reading a summary costs quota, so each is read once and kept in memory.
 * Later refreshes ask Gmail's history for label changes instead. Loading runs
 * in the background, because a full inbox takes minutes at Gmail's rate limit.
 *
 * @param {{ client: Pick<ReturnType<typeof import("./gmail-client.js").createGmailClient>, "request"> }} dependencies
 * @returns {Mailbox}
 */
export function createGmailMailbox({ client }) {
  /** @type {Map<string, import("./mail.js").RawMessage>} */
  const cache = new Map();
  /** @type {string[]} Ids of unread inbox messages, newest first. */
  let listed = [];
  let truncated = false;
  /** Whether `listed` is from since the last fresh start. If not, list again. */
  let isListed = false;
  /** @type {string | null} */
  let historyId = null;
  /** @type {Promise<void> | null} */
  let refreshing = null;
  /** @type {Promise<void> | null} */
  let loading = null;
  /** @type {Promise<void> | null} */
  let syncing = null;
  /** @type {(Error & { code?: string }) | null} */
  let failure = null;
  /**
   * Reads under way, each with the label changes seen since it began, and
   * whether it began too early for those to be all of them.
   */
  const reading = new Set();
  const closing = new AbortController();

  const profile = () => client.request("profile");

  async function readSummary(id, options) {
    for (;;) {
      const read = { id, changes: [], isStale: false };
      reading.add(read);
      try {
        const answer = await client.request(
          `messages/${encodeURIComponent(id)}?${summaryQuery}`,
          options,
        );
        if (read.isStale) continue;
        const message = read.changes.reduce(relabelled, answer);
        cache.set(id, message);
        return message;
      } finally {
        reading.delete(read);
      }
    }
  }

  function patchLabels(id, add, remove) {
    const message = cache.get(id);
    if (message) cache.set(id, relabelled(message, { add, remove }));
    // An answer on its way may predate this change.
    for (const read of reading)
      if (read.id === id) read.changes.push({ add, remove });
  }

  /** Bring cached labels up to date with changes made anywhere. */
  async function applyHistory() {
    let page;
    let latest;
    do {
      const query = new URLSearchParams([
        ["startHistoryId", historyId],
        ["historyTypes", "labelAdded"],
        ["historyTypes", "labelRemoved"],
        ["maxResults", "500"],
        ...(page ? [["pageToken", page]] : []),
      ]);
      const batch = await client.request(`history?${query}`);
      for (const record of batch.history ?? []) {
        for (const { message, labelIds } of record.labelsAdded ?? [])
          patchLabels(message.id, labelIds, []);
        for (const { message, labelIds } of record.labelsRemoved ?? [])
          patchLabels(message.id, [], labelIds);
      }
      latest = batch.historyId;
      page = batch.nextPageToken;
    } while (page);
    historyId = latest;
  }

  /** Callers share a sync under way, so that changes apply once, in order. */
  const syncHistory = () =>
    (syncing ??= applyHistory().finally(() => {
      syncing = null;
    }));

  /**
   * Follow Gmail's history from here on. It won't mention earlier changes, so
   * nothing read before now can be relied on, even if it has yet to arrive.
   */
  async function startAfresh() {
    const { historyId: latest } = await profile();
    // Not before the answer. A message read while that is on its way would be
    // kept, though a change to it since then is missing from the new history.
    cache.clear();
    for (const read of reading) read.isStale = true;
    isListed = false;
    historyId = latest;
  }

  async function syncLabels() {
    if (historyId !== null)
      try {
        return await syncHistory();
      } catch (error) {
        if (!isGone(error)) throw error;
        log.inbox.info("Gmail no longer has our history; reloading the inbox");
      }
    await startAfresh();
  }

  async function listUnread() {
    const ids = [];
    let page;
    do {
      const query = new URLSearchParams([
        ["q", "is:unread in:inbox"],
        ["maxResults", "500"],
        ...(page ? [["pageToken", page]] : []),
      ]);
      const batch = await client.request(`messages?${query}`);
      ids.push(...(batch.messages ?? []).map(({ id }) => id));
      page = batch.nextPageToken;
    } while (page && ids.length < messageLimit);
    listed = ids.slice(0, messageLimit);
    truncated = Boolean(page) || ids.length > messageLimit;
    isListed = true;
  }

  function trimCache() {
    const active = new Set(listed);
    for (const id of cache.keys()) {
      if (cache.size <= cacheLimit) return;
      if (!active.has(id)) cache.delete(id);
    }
  }

  async function refresh() {
    await syncLabels();
    await listUnread();
    trimCache();
    failure = null;
    if (!closing.signal.aborted)
      loading ??= loadMissing()
        .catch((error) => {
          failure = error;
        })
        .finally(() => {
          loading = null;
        });
  }

  /** Read every listed summary not yet cached, newest first. */
  async function loadMissing() {
    const { signal } = closing;
    // This load's own reads only. One left over from a load that failed may
    // fail as well, so its messages are not taken care of.
    const underWay = new Set();
    let stopped = false;
    const next = () => {
      const id = listed.find((each) => !cache.has(each) && !underWay.has(each));
      underWay.add(id);
      return id;
    };
    await Promise.all(
      Array.from({ length: loaderCount }, async () => {
        for (let id = next(); id && !stopped && !signal.aborted; id = next())
          try {
            await readSummary(id, { background: true, signal });
          } catch (error) {
            // Closing the mailbox is no failure, and must not hide a real one.
            if (signal.aborted && error.name === "AbortError") return;
            if (!isGone(error)) {
              stopped = true;
              throw error;
            }
            // Deleted since it was listed.
            listed = listed.filter((each) => each !== id);
          } finally {
            underWay.delete(id);
          }
      }),
    );
  }

  /** @returns {InboxSnapshot} */
  function snapshot() {
    const waiting = listed.filter((id) => !cache.has(id)).length;
    const messages = listed.flatMap((id) => cache.get(id) ?? []);
    const unread = messages.filter(isUnread);
    return {
      messages: unread,
      loaded: unread.length,
      total: unread.length + waiting,
      complete: waiting === 0,
      truncated,
      error: failure?.message ?? null,
    };
  }

  return {
    kind: "gmail",
    account: async () => (await profile()).emailAddress,
    async unread({ refresh: wanted = false, waitMs = defaultWaitMs } = {}) {
      if (wanted || !isListed)
        await (refreshing ??= refresh().finally(() => {
          refreshing = null;
        }));
      if (loading) {
        const timer = new AbortController();
        await Promise.race([
          loading,
          delay(waitMs, undefined, { signal: timer.signal }).catch(() => {}),
        ]);
        timer.abort();
      }
      const result = snapshot();
      // Mail that has loaded is worth showing, unless nobody is signed in.
      if (failure && (!result.loaded || failure.code === "signed_out"))
        throw failure;
      return result;
    },
    async current(ids) {
      let known = historyId !== null;
      try {
        if (known) await syncHistory();
      } catch (error) {
        if (!isGone(error)) throw error;
        // The next refresh starts afresh. Until then, ask about each message.
        known = false;
      }
      return parallel(
        ids,
        async (id) => (known && cache.get(id)) || readSummary(id),
      );
    },
    full: (id) =>
      client.request(`messages/${encodeURIComponent(id)}?format=full`),
    async modify(ids, add = [], remove = []) {
      logLabelChange(ids, add, remove);
      // If this fails, the next sync picks up whatever Gmail did apply.
      for (let start = 0; start < ids.length; start += batchLimit) {
        const batch = ids.slice(start, start + batchLimit);
        await client.request("messages/batchModify", {
          method: "POST",
          body: JSON.stringify({
            ids: batch,
            addLabelIds: add,
            removeLabelIds: remove,
          }),
        });
        for (const id of batch) patchLabels(id, add, remove);
      }
    },
    labels: async () =>
      (await client.request("labels")).labels.filter(
        (label) => label.type === "user",
      ),
    createLabel: (name) =>
      client.request("labels", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    async send(raw) {
      await client.request("messages/send", {
        method: "POST",
        body: JSON.stringify({ raw }),
      });
    },
    close: () => closing.abort(),
    signal: closing.signal,
  };
}
