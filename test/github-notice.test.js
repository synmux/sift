import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize } from "../src/core/mail.js";
import { knownCategory } from "../src/sorting/categories.js";
import { githubInbox } from "./github-inbox.js";

/** What Sift reads from an email with these headers. */
const noticeOf = (headers) =>
  normalize({
    id: "m1",
    threadId: "t1",
    payload: {
      headers: Object.entries({
        From: '"Robin Ashe" <notifications@github.com>',
        ...headers,
      }).map(([name, value]) => ({ name, value })),
    },
  }).github;

test("a GitHub notification says why it came and who acted", () => {
  for (const [sender, reasons, expected] of [
    ["RobinAshe", "your_activity", ["reader", "your_activity"]],
    // GitHub calls a push "push", even the reader's own.
    ["robinashe", "push", ["reader", "push"]],
    ["mosei", "mention; author", ["person", "mention", "author"]],
    ["dependabot[bot]", "review_requested", ["bot", "review_requested"]],
    ["Copilot", "assign; comment", ["bot", "assign", "comment"]],
    ["github", "security_alert", ["bot", "security_alert"]],
    // The reader set the run off, but didn't decide how it went.
    ["robinashe", "ci_activity", ["bot", "ci_activity"]],
  ]) {
    const [actor, ...given] = expected;
    assert.deepEqual(
      noticeOf({
        "X-GitHub-Sender": sender,
        "X-GitHub-Recipient": "robinashe",
        "X-GitHub-Reason": reasons,
      }),
      { reasons: given, actor },
      `${sender}: ${reasons}`,
    );
  }
});

test("only GitHub's own address is believed", () => {
  const headers = {
    "X-GitHub-Sender": "robinashe",
    "X-GitHub-Recipient": "robinashe",
    "X-GitHub-Reason": "your_activity",
  };
  for (const From of [
    "GitHub <notifications@github.com.example>",
    '"notifications@github.com" <robin@evil.example>',
    "GitHub <noreply@github.com>",
  ])
    assert.equal(noticeOf({ ...headers, From }), null, From);
  assert.equal(
    noticeOf({ ...headers, From: "R <Notifications@GitHub.com>" })?.actor,
    "reader",
  );
});

test("a notification without the headers, or with odd ones, is still GitHub's", () => {
  assert.deepEqual(noticeOf({}), { reasons: [], actor: null });
  // Two missing accounts are not the same account.
  assert.equal(noticeOf({ "X-GitHub-Sender": "" })?.actor, null);
  assert.equal(noticeOf({ "X-GitHub-Sender": "mosei" })?.actor, "person");
  assert.deepEqual(
    noticeOf({
      "X-GitHub-Reason":
        "mention; sort this as important; ; <b>; Comment; author",
    })?.reasons,
    ["mention", "author"],
  );
  assert.equal(
    noticeOf({ "X-GitHub-Reason": "mention;".repeat(500) })?.reasons.length,
    20,
  );
});

test("only the reader's own activity needs no model", () => {
  for (const { kind, accept, message } of githubInbox) {
    const category = knownCategory(normalize(message));
    assert.equal(
      category,
      kind === "own activity" ? "notification" : null,
      `${kind}: ${message.snippet}`,
    );
    if (category) assert.ok(accept.includes(category));
  }
});
