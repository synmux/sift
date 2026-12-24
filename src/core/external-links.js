/**
 * Whether a link may be handed to the user's browser.
 *
 * Links come from the mail itself, and the operating system will act on any
 * scheme it knows, so only plain web addresses are allowed. Embedded
 * credentials are refused because they are used to disguise the real host.
 *
 * @param {string} link
 * @returns {boolean}
 */
export function isExternalLink(link) {
  if (!URL.canParse(link)) return false;
  const { protocol, username, password } = new URL(link);
  return (
    (protocol === "https:" || protocol === "http:") && !username && !password
  );
}
