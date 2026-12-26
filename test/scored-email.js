// Test support only: how the scored inboxes write their invented emails. No
// person, company, repository or message in any of them is real, apart from
// GitHub itself.

/** @typedef {import("../src/sorting/categories.js").Category} Category */

/**
 * @typedef {object} ScoredEmail
 * @property {string} kind What the email is an example of.
 * @property {Category[]} accept Every category that would be right. More than
 *   one where readers could fairly disagree.
 * @property {import("../src/core/mail.js").RawMessage} message
 */

/**
 * @typedef {object} Email
 * @property {string} from
 * @property {string} subject
 * @property {string} preview
 * @property {boolean} [isList] Whether it offers a way to unsubscribe.
 * @property {Record<string, string>} [headers]
 */

/** @typedef {{ name: string, login?: string }} Actor Whose name GitHub shows. */

/** Whose inbox it is. */
export const reader = { name: "Robin Ashe", login: "robinashe" };
export const account = "robin@ashe.example";
const github = "notifications@github.com";

/** The people and bots that GitHub writes about. */
export const maya = { name: "Maya Osei", login: "mosei" };
export const tomas = { name: "Tomás Lindqvist", login: "tlindqvist" };
export const stranger = { name: "quietfern", login: "quietfern" };
export const dependabot = { name: "dependabot[bot]" };
export const reviewer = { name: "nitpick-ai[bot]" };
export const tracker = { name: "ticket-sync[bot]" };
export const deployer = { name: "preview-deploys[bot]" };
export const copilot = { name: "Copilot" };

/** About as much of an email as Gmail puts in its preview. */
export const previewLength = 200;

/** How GitHub ends every notification, by the first reason it was sent. */
const footers = {
  assign: "you were assigned.",
  author: "you authored the thread.",
  mention: "you were mentioned.",
  review_requested: "your review was requested.",
};
const footer = (reasons) =>
  `— Reply to this email directly, view it on GitHub or unsubscribe. You are receiving this email because ${footers[reasons[0]] ?? "you are subscribed to this thread."}`;

/**
 * The invisible characters that many senders put after their first line, so
 * that no more of the email shows in the preview.
 *
 * @param {string} text
 */
export const padded = (text) => `${text} ${"\u034f ".repeat(60)}`;

/**
 * A notification from GitHub, with the headers that it adds.
 *
 * @param {Actor} actor
 * @param {string[]} reasons
 * @param {string} subject
 * @param {string} text
 * @returns {Email}
 */
export const notification = (actor, reasons, subject, text) => ({
  from: `"${actor.name}" <${github}>`,
  subject,
  preview: `${text} ${footer(reasons)}`,
  headers: {
    "List-Unsubscribe": "<https://github.example/unsubscribe>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    "X-GitHub-Sender": actor.login ?? actor.name,
    "X-GitHub-Recipient": reader.login,
    "X-GitHub-Reason": reasons.join("; "),
  },
});

/**
 * An email as Gmail's API gives it.
 *
 * @param {string} id
 * @param {number} position Its place in the inbox, newest first.
 * @param {Email} email
 * @returns {import("../src/core/mail.js").RawMessage}
 */
export const rawMessage = (
  id,
  position,
  { from, subject, preview, isList = false, headers = {} },
) => ({
  id,
  threadId: id,
  snippet: preview.slice(0, previewLength),
  internalDate: String(1_800_000_000_000 - position * 60_000),
  labelIds: ["INBOX", "UNREAD"],
  payload: {
    headers: Object.entries({
      From: from,
      Subject: subject,
      ...(isList && { "List-Unsubscribe": "<https://lists.example/leave>" }),
      ...headers,
    }).map(([name, value]) => ({ name, value })),
  },
});

/**
 * An inbox to add scored emails to, newest first.
 *
 * @param {string} name Starts every email's id.
 */
export function createScoredInbox(name) {
  /** @type {ScoredEmail[]} */
  const emails = [];
  /**
   * @param {string} kind
   * @param {Category[]} accept
   * @param {Email} email
   */
  const add = (kind, accept, email) => {
    const position = emails.length;
    emails.push({
      kind,
      accept,
      message: rawMessage(`${name}-${position}`, position, email),
    });
  };
  return {
    emails,
    add,
    /**
     * Add a notification from GitHub.
     *
     * @param {string} kind
     * @param {Category[]} accept
     * @param {Parameters<typeof notification>} notice
     */
    notify: (kind, accept, ...notice) =>
      add(kind, accept, notification(...notice)),
  };
}
