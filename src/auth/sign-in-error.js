import { statusError } from "../core/errors.js";

/** What went wrong, and what to do about it, for each way sign-in can fail. */
const messages = {
  client_missing: "Add your Google client file first.",
  client_not_json:
    "That isn’t the JSON file from Google. Download it again from Google’s console.",
  client_is_web:
    "That client is for a web application. Create another one with the type “Desktop app”.",
  client_unrecognised: "That file isn’t a Google OAuth client.",
  client_refused:
    "Google no longer accepts this client. It may have been deleted. Create a new one and add its file.",
  consent_declined: "Google says you declined access. Sift needs it to work.",
  scope_missing:
    "Google signed you in without access to Gmail. Try again and leave Gmail access ticked.",
  sign_in_timeout: "Sign-in took too long. Try again when you’re ready.",
  sign_in_cancelled: "Sign-in was cancelled.",
  gmail_api_disabled:
    "The Gmail API is off for your Google project. Turn it on, wait a minute, then sign in again.",
  desktop_only: "Signing in to Gmail only works in the desktop app.",
  google_refused: "Google refused the sign-in. Try again.",
  unexpected:
    "Something went wrong in Sift while signing in. The logs have the details.",
  offline: "Couldn’t reach Google. Check your connection and try again.",
  session_expired: "Google ended this session. Sign in again to carry on.",
  revoke_failed:
    "You’re signed out here, but Google couldn’t be told. Remove Sift’s access from your Google account to finish.",
  credentials_unreadable:
    "Your saved sign-in can’t be read on this computer. Sign in again to replace it.",
};

/** @typedef {keyof typeof messages} SignInProblem */

/**
 * A sign-in problem the user can read and the page can recognise by `code`.
 *
 * @param {SignInProblem} code
 */
export const signInError = (code) => statusError(messages[code], 400, code);

/**
 * The same problem as a notice to show on the sign-in screen.
 *
 * @param {SignInProblem} code
 */
export const signInNotice = (code) => ({ code, message: messages[code] });

/** @param {{ code?: string }} error */
export const isSignInError = (error) =>
  Object.hasOwn(messages, error.code ?? "");
