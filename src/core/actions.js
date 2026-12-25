import { explained, statusError } from "./errors.js";
import { log } from "./loggers.js";
import { countOf, domainOf, hostOf } from "./logging.js";
import { normalize, oneClickUrl, readMailto } from "./mail.js";
import { notPublic } from "./public-fetch.js";

const actionNames = ["done", "read", "star", "label", "unsubscribe"];
const undoLimit = 20;
const oneClickTimeoutMs = 15_000;

/**
 * @typedef {{ id: string, add: string[], remove: string[] }} LabelChange What
 *   to add and remove to put one message back as it was.
 * @typedef {{ action: string, changes: LabelChange[] }} UndoEntry
 */

const newestOf = (messages) =>
  [...messages].sort((first, second) =>
    normalize(second).date.localeCompare(normalize(first).date),
  )[0];

/**
 * Everything that changes the mailbox, with undo. Calls run one at a time, in
 * the order they arrive.
 *
 * @param {object} dependencies
 * @param {import("./mailbox-gmail.js").Mailbox} dependencies.mailbox
 * @param {Pick<import("./http.js").Fetcher, "tracedFetch">} dependencies.publicFetcher
 *   Follows links that come from mail, so it must be made with
 *   `createPublicFetch`.
 */
export function createActions({ mailbox, publicFetcher }) {
  /** @type {UndoEntry[]} */
  const undoStack = [];
  const isMock = mailbox.kind === "mock";
  let queue = Promise.resolve();

  const enqueue = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  const remember = (entry) => {
    undoStack.push(entry);
    if (undoStack.length > undoLimit) undoStack.shift();
  };

  /**
   * Reverse label changes, with one call for each distinct change. Messages
   * the action left as they were need nothing.
   */
  async function restore(changes) {
    const alike = Object.groupBy(
      changes.filter(({ add, remove }) => add.length || remove.length),
      ({ add, remove }) => JSON.stringify([add, remove]),
    );
    for (const group of Object.values(alike)) {
      if (!group) continue;
      const [{ add, remove }] = group;
      await mailbox.modify(
        group.map(({ id }) => id),
        add,
        remove,
      );
    }
  }

  /** Find the label named in a request, creating it if it is new. */
  async function resolveLabel({ labelId, labelName }) {
    const known = await mailbox.labels();
    if (labelId) {
      if (!known.some((label) => label.id === labelId))
        throw statusError("Unknown user label", 400);
      return labelId;
    }
    const name = typeof labelName === "string" ? labelName.trim() : "";
    if (!name || name.length > 225)
      throw statusError("A label name is required", 400);
    const existing = known.find(
      (label) => label.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) return existing.id;
    const created = await mailbox.createLabel(name);
    // What people call their labels is as private as the mail inside them.
    log.actions.info("Created label {labelId}", { labelId: created.id });
    return created.id;
  }

  /** @param {string} address */
  async function sendOneClick(address) {
    // Unsubscribe paths usually carry a per-recipient token: log the host only.
    const destination = hostOf(address);
    if (!isMock) {
      const response = await publicFetcher
        .tracedFetch(
          address,
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "List-Unsubscribe=One-Click",
            redirect: "error",
            signal: AbortSignal.timeout(oneClickTimeoutMs),
          },
          { logger: log.unsubscribe, target: destination },
        )
        .catch((error) => {
          if (error.code !== notPublic)
            throw new Error("Unsubscribe request failed", { cause: error });
          throw statusError(
            "This sender’s unsubscribe link leads to a private address, so Sift didn’t use it",
            400,
          );
        });
      if (!response.ok) {
        log.unsubscribe.warning(
          "One-click unsubscribe to {destination} returned {status}",
          { destination, status: response.status },
        );
        throw new Error("Unsubscribe request failed");
      }
    }
    log.unsubscribe.info(
      isMock
        ? "Mock mode: skipped one-click unsubscribe to {destination}"
        : "Sent one-click unsubscribe to {destination}",
      { method: "one-click", destination },
    );
  }

  async function sendUnsubscribeEmail(mailto) {
    const email = readMailto(mailto);
    if (!email) throw new Error("Invalid unsubscribe email");
    const { recipient, subject, body } = email;
    // The local part can identify the recipient: log the domain only.
    const destination = domainOf(recipient);
    if (!isMock)
      await mailbox.send(
        Buffer.from(
          `To: ${recipient}\r\nSubject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${body}`,
        ).toString("base64url"),
      );
    log.unsubscribe.info(
      isMock
        ? "Mock mode: skipped unsubscribe email to {destination}"
        : "Sent unsubscribe email to {destination}",
      { method: "mailto", destination },
    );
  }

  /** Unsubscribe from one sender by the best method its newest message offers. */
  async function unsubscribe(messages) {
    const newest = newestOf(messages);
    const { mailto, http } = normalize(newest).unsubscribe;
    const oneClick = oneClickUrl(newest);
    if (oneClick) {
      await sendOneClick(oneClick);
      return { method: "one-click" };
    }
    if (mailto) {
      await sendUnsubscribeEmail(mailto);
      return { method: "mailto" };
    }
    if (http) {
      log.unsubscribe.info(
        "Unsubscribe for {destination} needs the browser; returning the link",
        { method: "http", destination: hostOf(http) },
      );
      return { method: "http", url: http };
    }
    throw statusError("This sender has no unsubscribe link", 400);
  }

  /**
   * Apply label changes to `before` and describe how to reverse them.
   *
   * @param {object} change
   * @param {string} change.action
   * @param {import("./mail.js").RawMessage[]} change.before
   * @param {string[]} change.add
   * @param {string[]} change.remove
   * @param {string} [change.method] How an unsubscribe was made.
   * @param {string} [change.url] A page to open to finish an unsubscribe.
   */
  async function relabel({ action, before, add, remove, method, url }) {
    const changes = before.map(({ id, labelIds = [] }) => ({
      id,
      add: labelIds.filter((label) => remove.includes(label)),
      remove: add.filter((label) => !labelIds.includes(label)),
    }));
    await mailbox.modify(
      before.map((message) => message.id),
      add,
      remove,
    );
    log.actions.info("Applied {action} to {messages}", {
      action,
      messages: countOf(before.length, "message"),
      messageCount: before.length,
      method,
    });
    return { ok: true, action, method, url, undo: { action, changes } };
  }

  async function unsubscribeAndArchive(messages) {
    const { method, url } = await unsubscribe(messages);
    try {
      return await relabel({
        action: "unsubscribe",
        before: messages,
        add: [],
        remove: ["UNREAD", "INBOX"],
        method,
        url,
      });
    } catch (error) {
      // With a page to open, nothing has been sent yet.
      if (url) throw error;
      throw explained(
        error,
        `The unsubscribe request was sent, so don’t send it again. Archiving failed: ${error.message}`,
      );
    }
  }

  /** Unsubscribe from several senders, un-archiving them all if one fails. */
  async function unsubscribeFromSenders(senders) {
    for (const messages of senders) {
      const { hasOneClick, mailto, http } = normalize(
        newestOf(messages),
      ).unsubscribe;
      if (!hasOneClick && !mailto && !http)
        throw statusError("One selected sender has no unsubscribe link", 400);
    }
    const results = [];
    try {
      for (const messages of senders)
        results.push(await unsubscribeAndArchive(messages));
    } catch (error) {
      log.actions.error(
        "Unsubscribe failed after {completedCount} of {senders}; reversing their archives: {reason}",
        {
          senders: countOf(senders.length, "sender"),
          completedCount: results.length,
          senderCount: senders.length,
          reason: error.message,
        },
      );
      // Nothing was archived, so there is nothing to add.
      if (!results.length) throw error;
      let reversal = "Archives reversed";
      for (const result of results)
        try {
          await restore(result.undo.changes);
        } catch (failure) {
          // What went wrong first, and what was sent, matter more than this.
          reversal = "Some archives could not be reversed";
          log.actions.error("Could not reverse an archive: {reason}", {
            reason: failure.message,
          });
        }
      throw explained(
        error,
        `${error.message}. ${reversal}; any completed unsubscribe cannot be undone.`,
      );
    }
    return {
      ok: true,
      action: "unsubscribe",
      method: results.map((result) => result.method).join(", "),
      urls: results.map((result) => result.url).filter(Boolean),
      undo: {
        action: "unsubscribe",
        changes: results.flatMap((result) => result.undo.changes),
      },
    };
  }

  async function apply(data) {
    const { action, ids } = data;
    if (
      !actionNames.includes(action) ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some((id) => typeof id !== "string") ||
      ids.length > 10_000
    )
      throw statusError("Invalid action or message ids", 400);
    const before = await mailbox.current([...new Set(ids)]);
    if (action === "unsubscribe") {
      const senders = Object.values(
        Object.groupBy(before, (message) => normalize(message).email),
      );
      return senders.length > 1
        ? unsubscribeFromSenders(senders)
        : unsubscribeAndArchive(before);
    }
    const [add, remove] = {
      done: [[], ["UNREAD", "INBOX"]],
      read: [[], ["UNREAD"]],
      star: [["STARRED"], []],
      label: [[], []],
    }[action];
    if (action !== "label") return relabel({ action, before, add, remove });
    const labelId = await resolveLabel(data);
    const result = await relabel({ action, before, add: [labelId], remove });
    // The page may not know a label that this created.
    return { ...result, labelId };
  }

  return {
    /**
     * Apply one action to some messages.
     *
     * @param {{ action: string, ids: string[], labelId?: string, labelName?: string }} data
     */
    perform: (data) =>
      enqueue(async () => {
        const result = await apply(data);
        remember(result.undo);
        return result;
      }),

    /** Reverse the label changes of the latest action. */
    undo: () =>
      enqueue(async () => {
        const entry = undoStack.at(-1);
        if (!entry) throw statusError("Nothing to undo", 400);
        await restore(entry.changes);
        undoStack.pop();
        log.actions.info(
          "Undid {action} on {messages}; {remaining} left in undo history",
          {
            action: entry.action,
            messages: countOf(entry.changes.length, "message"),
            restoredCount: entry.changes.length,
            remaining: undoStack.length,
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
      }),
  };
}
