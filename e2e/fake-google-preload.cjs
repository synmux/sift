// Test support only. Loaded into the app's main process ahead of Sift, so
// that no test can reach the real Google, a real model, or the user's browser.
const { shell } = require("electron");
const { createFakeGoogle } = require("../test/fake-google.js");
const { createFakeModels } = require("../test/fake-models.js");

const google = createFakeGoogle();
for (const grant of JSON.parse(process.env.FAKE_GOOGLE_GRANTS ?? "[]"))
  google.grants.add(grant);
google.messages.push({
  id: "18c2",
  threadId: "18c2",
  internalDate: "1700000000000",
  labelIds: ["INBOX", "UNREAD"],
  snippet: "Bring biscuits.",
  payload: {
    headers: [
      { name: "From", value: "Ada <ada@example.com>" },
      { name: "Subject", value: "Tea at four" },
    ],
  },
});
globalThis.google = google;
const models = createFakeModels();
globalThis.models = models;
globalThis.openedLinks = [];

const realFetch = globalThis.fetch;
globalThis.fetch = (address, options) =>
  models.owns(address)
    ? models.fetch(address, options)
    : new URL(address).hostname === "127.0.0.1"
      ? realFetch(address, options)
      : google.fetch(address, options);

shell.openExternal = async (link) => {
  globalThis.openedLinks.push(link);
  if (new URL(link).hostname === "accounts.google.com")
    await google.openBrowser(link);
};
