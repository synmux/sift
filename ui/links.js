/** Where a Google project of the "Personal mode" kind is set up. */
export const googleConsoleUrl =
  "https://console.cloud.google.com/auth/overview/personal";

/** Where a user reviews and removes the access they have given to apps. */
export const googlePermissionsUrl = "https://myaccount.google.com/permissions";

/**
 * The page that turns on the Gmail API.
 *
 * @param {string | null} projectId Without one, Google uses the project last
 *   open in its console.
 */
export const gmailApiUrl = (projectId) =>
  `https://console.cloud.google.com/apis/library/gmail.googleapis.com${
    projectId ? `?project=${encodeURIComponent(projectId)}` : ""
  }`;

/**
 * A conversation in Gmail, whichever other accounts the browser knows.
 *
 * @param {string} account
 * @param {string} threadId
 */
export const gmailThreadUrl = (account, threadId) =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${encodeURIComponent(threadId)}`;
