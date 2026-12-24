/**
 * @typedef {object} Place Where the user is, and so what an action applies to.
 * @property {number} index Position of the current sender.
 * @property {number} focus Position of the focused message, or -1.
 * @property {string} [email] The current sender.
 * @property {string} [messageId] The focused message, if any.
 * @property {Set<string>} selected Addresses of the selected senders.
 */

/**
 * Whether the same action would apply to the same mail from both places.
 *
 * @param {Place} first
 * @param {Place} second
 */
export const isSamePlace = (first, second) =>
  first.email === second.email &&
  first.messageId === second.messageId &&
  first.selected.symmetricDifference(second.selected).size === 0;

/**
 * Find the user's place again after the inbox changes underneath them.
 *
 * @param {Place} place
 * @param {{ email: string, messages: { id: string }[] }[]} groups The new
 *   sender groups, as shown.
 * @param {{ email: string }[]} everyone Every sender group, including those the
 *   filter hides, as actions apply to those too once selected.
 * @returns {{ index: number, focus: number, selected: Set<string> }}
 */
export function keepPlace(
  { index, focus, email, messageId, selected },
  groups,
  everyone,
) {
  const position = groups.findIndex((group) => group.email === email);
  const present = new Set(everyone.map((group) => group.email));
  const nextIndex =
    position >= 0 ? position : Math.max(0, Math.min(index, groups.length - 1));
  const messages = groups[nextIndex]?.messages ?? [];
  const message = messages.findIndex(({ id }) => id === messageId);
  return {
    index: nextIndex,
    // Without the message, stay on its neighbour, even if that is from another
    // sender. A whole sender would be more than the user chose.
    focus:
      messageId === undefined || message >= 0
        ? message
        : Math.min(focus, messages.length - 1),
    selected: new Set([...selected].filter((address) => present.has(address))),
  };
}
