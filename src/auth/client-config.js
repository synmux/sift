import { signInError } from "./sign-in-error.js";

/**
 * Read the client file Google offers when an OAuth client is created.
 *
 * Only the "Desktop app" type works here: Google accepts a loopback redirect
 * on any port for it, and does not treat its secret as confidential.
 *
 * @param {string} text
 * @returns {import("./google-oauth.js").GoogleClient & { projectId: string | null }}
 */
export function parseClientFile(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw signInError("client_not_json");
  }
  if (file?.web) throw signInError("client_is_web");
  const { client_id, client_secret, project_id } = file?.installed ?? {};
  if (
    typeof client_id !== "string" ||
    !client_id.endsWith(".apps.googleusercontent.com") ||
    typeof client_secret !== "string" ||
    !client_secret
  )
    throw signInError("client_unrecognised");
  return {
    clientId: client_id,
    clientSecret: client_secret,
    projectId: typeof project_id === "string" ? project_id : null,
  };
}
