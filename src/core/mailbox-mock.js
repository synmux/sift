import { statusError } from "./errors.js";
import { logLabelChange } from "./loggers.js";
import { isUnread } from "./mail.js";

const senders = [
  {
    name: "The Daily Brief",
    email: "hello@dailybrief.example",
    count: 12,
    subject: "A little perspective for your Monday",
    unsubscribe: "one-click",
  },
  {
    name: "Linear",
    email: "notifications@linear.example",
    count: 7,
    subject: "Your team’s weekly project update",
    unsubscribe: "mailto",
  },
  {
    name: "Maya Chen",
    email: "maya@studio.example",
    count: 4,
    subject: "Re: A few thoughts on the next chapter",
  },
  {
    name: "Field Notes",
    email: "letters@fieldnotes.example",
    count: 6,
    subject: "Issue 042 — Make room for good work",
    unsubscribe: "browser",
  },
  {
    name: "GitHub",
    email: "notifications@github.example",
    count: 3,
    subject: "[sift] Pull request ready for review",
    unsubscribe: "one-click",
  },
  {
    name: "Are.na",
    email: "noreply@are.na.example",
    count: 2,
    subject: "New connections in your channels",
  },
  {
    name: "Oliver Park",
    email: "oliver@studio.example",
    count: 1,
    subject: "Coffee next week?",
    unsubscribe: "one-click",
  },
  {
    name: "Notion",
    email: "team@email.notion.example",
    count: 5,
    subject: "What’s new: a calmer way to organise",
    unsubscribe: "one-click",
  },
];

const minuteMs = 60_000;

/** `List-Unsubscribe` headers for a sender's unsubscribe method, if any. */
function unsubscribeHeaders(method, position) {
  const page = `https://news.example/unsubscribe/${position}`;
  const addresses = {
    "one-click": `<${page}>, <mailto:leave@news.example?subject=Unsubscribe>`,
    mailto:
      "<mailto:leave@news.example?subject=Unsubscribe&body=Please%20remove%20me>",
    browser: ` <${page}>`,
  }[method];
  if (!addresses) return [];
  return [
    { name: "List-Unsubscribe", value: addresses },
    {
      name: "List-Unsubscribe-Post",
      value: method === "one-click" ? "List-Unsubscribe=One-Click" : "",
    },
  ];
}

const sampleMessages = (now) =>
  senders.flatMap(({ name, email, count, subject, unsubscribe }, position) =>
    Array.from({ length: count }, (_, age) => {
      const sent = now - (position * 47 + age * 170) * minuteMs;
      return {
        id: `mock-${position}-${age}`,
        threadId: `thread-${position}-${age}`,
        snippet:
          "A few things worth your attention. Here is what has been happening this week.",
        internalDate: String(sent),
        labelIds: ["INBOX", "UNREAD"],
        payload: {
          headers: [
            { name: "From", value: `${name} <${email}>` },
            {
              name: "Subject",
              value: age ? `${subject} · ${age + 1}` : subject,
            },
            { name: "Date", value: new Date(sent).toUTCString() },
            ...unsubscribeHeaders(unsubscribe, position),
          ],
          mimeType: "text/plain",
          body: {
            data: Buffer.from(
              `Hello,\n\n${subject}\n\nA few things worth your attention. We have been working on making everyday work a little more thoughtful, and wanted to share the latest with you.\n\nTake your time. The best ideas are worth sitting with.\n\nThanks,\n${name}`,
            ).toString("base64url"),
          },
        },
      };
    }),
  );

/**
 * An in-memory sample inbox. It never touches the network, and forgets every
 * change when dropped.
 *
 * @returns {import("./mailbox-gmail.js").Mailbox}
 */
export function createMockMailbox() {
  const messages = sampleMessages(Date.now());
  const closing = new AbortController();
  const labels = [
    { id: "Label_1", name: "Read later", type: "user" },
    { id: "Label_2", name: "Work", type: "user" },
  ];
  const find = async (id) => {
    const message = messages.find((candidate) => candidate.id === id);
    if (!message) throw statusError("Message not found", 404);
    return structuredClone(message);
  };
  return {
    kind: "mock",
    account: async () => null,
    async unread() {
      const unread = messages.filter(isUnread);
      return {
        messages: unread,
        loaded: unread.length,
        total: unread.length,
        complete: true,
        truncated: false,
        error: null,
      };
    },
    current: (ids) => Promise.all(ids.map(find)),
    full: find,
    async modify(ids, add = [], remove = []) {
      logLabelChange(ids, add, remove);
      for (const message of messages)
        if (ids.includes(message.id))
          message.labelIds = [
            ...new Set([
              ...message.labelIds.filter((label) => !remove.includes(label)),
              ...add,
            ]),
          ];
    },
    labels: async () => [...labels],
    async createLabel(name) {
      const label = { id: `Label_${Date.now()}`, name, type: "user" };
      labels.push(label);
      return label;
    },
    send: async () => {},
    close: () => closing.abort(),
    signal: closing.signal,
  };
}
