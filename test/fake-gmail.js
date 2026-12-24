// Test support only: an in-memory Gmail account behind the client interface.
import { GmailError } from "../src/core/gmail-client.js";

const inboxLabels = ["INBOX", "UNREAD"];

/**
 * A Gmail account holding `count` unread messages, `m0` being the newest.
 *
 * @param {number} count
 */
export function createFakeGmail(count) {
  const messages = new Map(
    Array.from({ length: count }, (_, position) => [
      `m${position}`,
      {
        id: `m${position}`,
        threadId: `m${position}`,
        internalDate: String(1_700_000_000_000 - position * 1000),
        labelIds: [...inboxLabels],
        payload: {
          headers: [{ name: "From", value: "Sender <sender@example.com>" }],
        },
      },
    ]),
  );
  /** Label changes made so far; a history id is a position in this list. */
  const history = [];
  /** Paths requested so far, without their query strings. */
  const calls = [];
  let reads = 0;
  let hold = null;

  function relabel(id, add, remove) {
    const message = messages.get(id);
    message.labelIds = [
      ...new Set([
        ...(message.labelIds ?? []).filter((label) => !remove.includes(label)),
        ...add,
      ]),
    ];
    if (add.length)
      history.push({ labelsAdded: [{ message: { id }, labelIds: add }] });
    if (remove.length)
      history.push({ labelsRemoved: [{ message: { id }, labelIds: remove }] });
  }

  const handlers = {
    profile: () => ({
      emailAddress: "someone@example.com",
      historyId: String(history.length),
    }),
    history(parameters) {
      if (gmail.historyExpired) throw new GmailError(404);
      return {
        history: history.slice(Number(parameters.get("startHistoryId"))),
        historyId: String(history.length),
      };
    },
    messages: () => ({
      messages: [...messages.values()]
        .filter(({ labelIds }) =>
          inboxLabels.every((label) => labelIds.includes(label)),
        )
        .map(({ id }) => ({ id })),
    }),
    "messages/batchModify"(_parameters, body) {
      if (gmail.modifyFailure) throw gmail.modifyFailure;
      const change = JSON.parse(body);
      for (const id of change.ids)
        relabel(id, change.addLabelIds, change.removeLabelIds);
      return {};
    },
  };

  const gmail = {
    messages,
    calls,
    relabel,
    /** When set, every message read fails with this error. */
    failure: null,
    /** When set, every label change fails with this error. */
    modifyFailure: null,
    /** When true, Gmail has forgotten the history the mailbox asks for. */
    historyExpired: false,
    /** Number of single-message reads made so far. */
    reads: () => calls.filter((call) => /^messages\/m\d+$/.test(call)).length,
    /** Hold back every message read after the next `allowed`. */
    holdAfter(allowed) {
      let release;
      const released = new Promise((resolve) => (release = resolve));
      hold = { from: reads + allowed, released };
      return release;
    },
    /** The `client.request` interface. */
    async request(path, options = {}) {
      const [target, query] = path.split("?");
      calls.push(target);
      if (handlers[target])
        return structuredClone(
          handlers[target](new URLSearchParams(query), options.body),
        );
      const position = reads++;
      const message = structuredClone(messages.get(target.split("/")[1]));
      if (hold && position >= hold.from) await hold.released;
      if (gmail.failure) throw gmail.failure;
      if (!message || !messages.has(message.id)) throw new GmailError(404);
      return message;
    },
  };
  return gmail;
}
