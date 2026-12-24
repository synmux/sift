import test from "node:test";
import assert from "node:assert/strict";
import { gmailApiUrl, gmailThreadUrl } from "../ui/links.js";

test("the Gmail API link opens the user's own project", () => {
  assert.equal(
    gmailApiUrl("personal-mode-app"),
    "https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=personal-mode-app",
  );
  assert.equal(
    gmailApiUrl("a&b=c"),
    "https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=a%26b%3Dc",
  );
  assert.equal(
    gmailApiUrl(null),
    "https://console.cloud.google.com/apis/library/gmail.googleapis.com",
  );
});

test("a Gmail link opens in the account Sift is signed in to", () => {
  assert.equal(
    gmailThreadUrl("some+one@example.com", "18c/2"),
    "https://mail.google.com/mail/?authuser=some%2Bone%40example.com#all/18c%2F2",
  );
});
