import { decode as decodeEntities } from "he";
import { isExternalLink } from "./external-links.js";

/**
 * @typedef {object} RawMessage A Gmail API message resource.
 * @property {string} id
 * @property {string} threadId
 * @property {string} [snippet]
 * @property {string} [internalDate]
 * @property {string[]} [labelIds]
 * @property {any} [payload]
 */

/**
 * @typedef {object} UnsubscribeOptions
 * @property {boolean} hasOneClick
 * @property {string | null} mailto
 * @property {string | null} http
 */

/**
 * @typedef {object} GitHubNotice What GitHub says about a notification.
 * @property {string[]} reasons Why the reader gets mail about this thread, such
 *   as `review_requested`. Most are repeated on every later email about it, so
 *   they don't say what this one asks for.
 * @property {"reader" | "person" | "bot" | null} actor Who did what the email
 *   reports, or null if GitHub doesn't say.
 * @property {boolean} ownProject Whether the repository is in the reader's own
 *   account. One in an organisation isn't, whatever they do there.
 */

/**
 * @typedef {object} Message
 * @property {string} id
 * @property {string} threadId
 * @property {string} subject
 * @property {string} snippet
 * @property {string} date
 * @property {string[]} labelIds
 * @property {string} email
 * @property {string} displayName
 * @property {UnsubscribeOptions} unsubscribe
 * @property {GitHubNotice | null} github Null unless GitHub sent it as a
 *   notification.
 */

/**
 * Whether a message is still waiting in the inbox.
 *
 * @param {{ labelIds?: string[] }} message
 */
export const isUnread = ({ labelIds = [] }) =>
  labelIds.includes("INBOX") && labelIds.includes("UNREAD");

const header = (message, name) =>
  message.payload?.headers?.find(
    (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
  )?.value || "";

/**
 * The email that a `mailto:` link asks for.
 *
 * @param {string} address
 * @returns {{ recipient: string, subject: string, body: string } | null} Null
 *   if it isn't such a link, or mail can't be sent to it.
 */
export function readMailto(address) {
  if (!address.startsWith("mailto:") || !URL.canParse(address)) return null;
  const { pathname, searchParams } = new URL(address);
  let recipient;
  try {
    recipient = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const subject = searchParams.get("subject") || "Unsubscribe";
  // A line break would let the link add headers of its own.
  if (!/[^\s@]@[^\s@]/.test(recipient) || /[\r\n]/.test(recipient + subject))
    return null;
  return { recipient, subject, body: searchParams.get("body") || "" };
}

/**
 * Addresses offered by a message's `List-Unsubscribe` header, in order. Those
 * that mail can't go to, and links that no browser should be given, are left
 * out.
 *
 * @param {Pick<RawMessage, "payload">} message
 * @returns {string[]}
 */
const unsubscribeUrls = (message) =>
  (header(message, "List-Unsubscribe").match(/<([^>]+)>/g) || [])
    .map((entry) =>
      entry
        .slice(1, -1)
        .trim()
        // Capitals mean nothing in a scheme, but can matter in what follows.
        .replace(/^[a-z]+:/i, (scheme) => scheme.toLowerCase()),
    )
    .filter(
      (address) => readMailto(address) !== null || isExternalLink(address),
    );

/**
 * Where to send a one-click unsubscribe (RFC 8058), if the sender offers it.
 *
 * @param {Pick<RawMessage, "payload">} message
 * @returns {string | null}
 */
export const oneClickUrl = (message) =>
  (/^List-Unsubscribe=One-Click$/i.test(
    header(message, "List-Unsubscribe-Post").trim(),
  ) &&
    unsubscribeUrls(message).find((address) =>
      address.startsWith("https://"),
    )) ||
  null;

/**
 * Remove the spaces that an address may have around its dots and its @, such as
 * those that a comment leaves behind. A quoted part keeps its own.
 *
 * @param {string} address
 */
const foldSpaces = (address) =>
  address.includes("@")
    ? address.replace(
        /"(?:\\.?|[^"\\])*(?:"|$)|\s+/gs,
        (part, /** @type {number} */ offset) => {
          const around = [address[offset - 1], address[offset + part.length]];
          const isSpare =
            !part.startsWith('"') &&
            around.some((character) => character === "@" || character === ".");
          return isSpare ? "" : part;
        },
      )
    : address;

/**
 * The address in the angle brackets that open at `start`, without any comments.
 * Its first part can be quoted, and then hold a bracket of its own.
 *
 * @param {string} from
 * @param {number} start
 */
function addressIn(from, start) {
  let address = "";
  let quoted = false;
  let commentDepth = 0;
  let end = start + 1;
  for (; end < from.length; end++) {
    const character = from[end];
    const inComment = commentDepth > 0;
    if (character === "\\" && (quoted || inComment)) {
      const escaped = from[++end] ?? "";
      if (!inComment) address += character + escaped;
      continue;
    }
    if (character === ">" && !quoted && !inComment) break;
    if (character === '"' && !inComment) quoted = !quoted;
    if (character === "(" && !quoted) commentDepth++;
    else if (character === ")" && inComment) commentDepth--;
    else if (!inComment) address += character;
  }
  // With a quote that never closes, the first bracket has to do. The same goes
  // for a comment that never closes, unless the address came before it.
  if (quoted || (commentDepth > 0 && !address.trim()))
    address = from.slice(start + 1, end).split(">", 1)[0];
  return foldSpaces(address.trim());
}

/**
 * Read a `From` header. A quoted name or a comment can hold anything, even
 * another address, so only angle brackets outside both hold the sender's own.
 * This never goes back over what it has read, as the header can be long and
 * hostile.
 *
 * @param {string} from
 * @returns {{ address: string, name: string }} The name is empty without one.
 */
function readSender(from) {
  let name = "";
  let withoutComments = "";
  let quoted = false;
  let commentDepth = 0;
  let hasAt = false;
  for (let position = 0; position < from.length; position++) {
    const character = from[position];
    const inComment = commentDepth > 0;
    if (character === "\\" && (quoted || inComment)) {
      const escaped = from[++position] ?? "";
      name += escaped;
      if (!inComment) withoutComments += character + escaped;
      continue;
    }
    if (character === '"' && !inComment) quoted = !quoted;
    else {
      if (character === "<" && !quoted && !inComment) {
        const address = addressIn(from, position);
        if (address) return { address, name: name.trim() };
      }
      name += character;
    }
    if (character === "@" && !quoted && !inComment) hasAt = true;
    if (character === "(" && !quoted) commentDepth++;
    if (!inComment && commentDepth === 0) withoutComments += character;
    if (character === ")" && inComment) commentDepth--;
  }
  const bare = foldSpaces(withoutComments.trim());
  const isComplete = !quoted && commentDepth === 0;
  const lastBracket = from.lastIndexOf("<");
  if (
    lastBracket < 0 ||
    (isComplete && hasAt) ||
    /^[^\s@<>"]+@[^\s@<>"]+$/.test(bare)
  )
    return { address: bare || from.trim(), name: "" };
  // Not valid, such as a quote that never closes. The address comes last.
  return {
    address: addressIn(from, lastBracket) || from.trim(),
    name: from.slice(0, lastBracket).replaceAll('"', "").trim(),
  };
}

const githubSender = "notifications@github.com";
/** Accounts that act by themselves, though they aren't named `…[bot]`. */
const githubBots = ["github", "copilot"];

/**
 * Read the headers that GitHub adds to its notifications. It puts the name of
 * whoever acted on each one, so the sender alone makes them look personal.
 *
 * GitHub documents the reasons, but not these headers. Without them, this says
 * only that GitHub sent the email.
 *
 * @param {Pick<RawMessage, "payload">} message
 * @param {string} email The sender's address, in lower case.
 * @returns {GitHubNotice | null}
 */
function readGitHubNotice(message, email) {
  // Anyone can add the headers, or forge this address. GitHub asks mail services
  // to treat forgeries as spam, and Sift loads only the inbox. One that got
  // through could gain only a wrong category.
  if (email !== githubSender) return null;
  const login = (name) => header(message, name).trim().toLowerCase();
  const reasons = header(message, "X-GitHub-Reason")
    .split(";")
    .map((reason) => reason.trim())
    .filter((reason) => /^[a-z_]{1,40}$/.test(reason))
    .slice(0, 20);
  const actor = login("X-GitHub-Sender");
  const isBot =
    actor.endsWith("[bot]") ||
    githubBots.includes(actor) ||
    // The reader set off the run, but the news is how it went.
    reasons.includes("ci_activity");
  const reader = login("X-GitHub-Recipient");
  // GitHub starts the subject with the repository, before any text of others.
  const owner = /^(?:re: *)?\[([\w-]+)\/[\w.-]+\]/i.exec(
    header(message, "Subject"),
  )?.[1];
  return {
    reasons,
    actor: !actor
      ? null
      : isBot
        ? "bot"
        : actor === reader
          ? "reader"
          : "person",
    ownProject: Boolean(reader) && owner?.toLowerCase() === reader,
  };
}

/**
 * Reduce a Gmail message to what the page shows and sorting needs.
 *
 * @param {Pick<RawMessage, "id" | "threadId"> & Partial<RawMessage>} message
 * @returns {Message}
 */
export function normalize(message) {
  const sender = readSender(header(message, "From"));
  const email = sender.address.toLowerCase();
  const addresses = unsubscribeUrls(message);
  return {
    id: message.id,
    threadId: message.threadId,
    subject: header(message, "Subject") || "(No subject)",
    snippet: decodeEntities(message.snippet || ""),
    date: new Date(
      Number(message.internalDate) || Date.parse(header(message, "Date")) || 0,
    ).toISOString(),
    labelIds: message.labelIds || [],
    email,
    displayName: sender.name || email,
    unsubscribe: {
      hasOneClick: oneClickUrl(message) !== null,
      mailto:
        addresses.find((address) => address.startsWith("mailto:")) || null,
      http: addresses.find((address) => /^https?:\/\//.test(address)) || null,
    },
    github: readGitHubNotice(message, email),
  };
}

// Both treat an unclosed tag as running to the end, as a browser does. Without
// that, a hostile message could make every tag search the rest of the text.
const hiddenContent = /<(script|style)\b[^>]*(?:>[\s\S]*?(?:<\/\1\s*>|$)|$)/gi;
const tag = /<(?=[a-z/!?])[^>]*(?:>|$)/gi;

/**
 * Readable text of a message: its plain-text part, or its HTML part with the
 * markup stripped and its entities decoded. Escape it before showing it.
 *
 * @param {any} payload
 * @returns {string}
 */
export function bodyText(payload) {
  const find = (part, mimeType) => {
    if (part.mimeType === mimeType && part.body?.data)
      return Buffer.from(part.body.data, "base64url").toString();
    for (const child of part.parts || []) {
      const text = find(child, mimeType);
      if (text) return text;
    }
    return "";
  };
  return (
    find(payload, "text/plain") ||
    // Decoding comes last, or text about HTML would be taken for markup.
    decodeEntities(
      find(payload, "text/html").replace(hiddenContent, "").replace(tag, " "),
    ).replaceAll("\u00a0", " ")
  );
}

/**
 * Group messages by sender: most messages first, then newest.
 *
 * @param {RawMessage[]} messages
 */
export function groupMessages(messages) {
  const groups = new Map();
  for (const raw of messages) {
    const message = normalize(raw);
    if (!groups.has(message.email))
      groups.set(message.email, {
        email: message.email,
        displayName: message.displayName,
        messages: [],
      });
    groups.get(message.email).messages.push(message);
  }
  return [...groups.values()]
    .map((group) => {
      group.messages.sort((first, second) =>
        second.date.localeCompare(first.date),
      );
      return {
        ...group,
        count: group.messages.length,
        newestDate: group.messages[0].date,
        unsubscribe: group.messages[0].unsubscribe,
      };
    })
    .sort(
      (first, second) =>
        second.count - first.count ||
        second.newestDate.localeCompare(first.newestDate),
    );
}
