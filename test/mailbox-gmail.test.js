import test from "node:test";
import assert from "node:assert/strict";
import { createActions } from "../src/core/actions.js";
import { statusError } from "../src/core/errors.js";
import { GmailError } from "../src/core/gmail-client.js";
import { createGmailMailbox } from "../src/core/mailbox-gmail.js";
import { createFakeGmail } from "./fake-gmail.js";

const patience = 5000;
const refresh = (mailbox) =>
  mailbox.unread({ refresh: true, waitMs: patience });
const idsOf = ({ messages }) => messages.map(({ id }) => id);

test("a slow load reports progress newest first, then finishes without repeats", async () => {
  const gmail = createFakeGmail(30);
  const mailbox = createGmailMailbox({ client: gmail });
  const release = gmail.holdAfter(10);
  const partial = await mailbox.unread({ refresh: true, waitMs: 20 });
  assert.deepEqual(
    { ...partial, messages: idsOf(partial) },
    {
      messages: Array.from({ length: 10 }, (_, position) => `m${position}`),
      loaded: 10,
      total: 30,
      complete: false,
      truncated: false,
      error: null,
    },
  );
  release();
  const finished = await mailbox.unread({ waitMs: patience });
  assert.equal(finished.complete, true);
  assert.equal(finished.loaded, 30);
  assert.equal(gmail.reads(), 30);
});

test("each summary asks for the headers that sorting needs, and no text", async () => {
  const gmail = createFakeGmail(1);
  const queries = [];
  const client = {
    ...gmail,
    request(path, ...rest) {
      if (path.startsWith("messages/m"))
        queries.push(new URL(path, "https://gmail.example/").searchParams);
      return gmail.request(path, ...rest);
    },
  };
  await refresh(createGmailMailbox({ client }));
  assert.equal(queries.length, 1);
  assert.equal(queries[0].get("format"), "metadata");
  assert.deepEqual(queries[0].getAll("metadataHeaders").sort(), [
    "Date",
    "From",
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
    "Subject",
    "X-GitHub-Reason",
    "X-GitHub-Recipient",
    "X-GitHub-Sender",
  ]);
});

test("a repeated refresh reads no message again", async () => {
  const gmail = createFakeGmail(25);
  const mailbox = createGmailMailbox({ client: gmail });
  await refresh(mailbox);
  assert.equal((await refresh(mailbox)).loaded, 25);
  assert.equal(gmail.reads(), 25);
});

test("a message deleted between listing and loading is skipped", async () => {
  const gmail = createFakeGmail(5);
  const mailbox = createGmailMailbox({ client: gmail });
  const release = gmail.holdAfter(0);
  await mailbox.unread({ refresh: true, waitMs: 10 });
  gmail.messages.delete("m2");
  release();
  const result = await mailbox.unread({ waitMs: patience });
  assert.deepEqual(idsOf(result), ["m0", "m1", "m3", "m4"]);
  assert.equal(result.complete, true);
  assert.equal(result.total, 4);
});

test("losing the connection keeps loaded messages, and a refresh resumes", async () => {
  const gmail = createFakeGmail(30);
  const mailbox = createGmailMailbox({ client: gmail });
  const release = gmail.holdAfter(12);
  await mailbox.unread({ refresh: true, waitMs: 20 });
  gmail.failure = new TypeError("fetch failed");
  release();
  const interrupted = await mailbox.unread({ waitMs: patience });
  assert.equal(interrupted.loaded, 12);
  assert.equal(interrupted.complete, false);
  assert.equal(interrupted.error, "fetch failed");
  gmail.failure = null;
  const readsBefore = gmail.reads();
  const resumed = await refresh(mailbox);
  assert.equal(resumed.loaded, 30);
  assert.equal(resumed.error, null);
  assert.equal(gmail.reads() - readsBefore, 18, "only the missing are fetched");
});

test("a failure before anything loads is thrown", async () => {
  const gmail = createFakeGmail(3);
  gmail.failure = new TypeError("fetch failed");
  await assert.rejects(
    refresh(createGmailMailbox({ client: gmail })),
    /fetch failed/,
  );
});

test("label changes made elsewhere arrive through history", async () => {
  const gmail = createFakeGmail(3);
  const mailbox = createGmailMailbox({ client: gmail });
  await refresh(mailbox);
  gmail.relabel("m0", ["STARRED"], []);
  gmail.relabel("m1", [], ["UNREAD"]);
  const result = await refresh(mailbox);
  assert.deepEqual(idsOf(result), ["m0", "m2"]);
  assert.ok(result.messages[0].labelIds.includes("STARRED"));
  assert.equal(gmail.reads(), 3);
});

test("expired history reloads everything", async () => {
  const gmail = createFakeGmail(3);
  const mailbox = createGmailMailbox({ client: gmail });
  await refresh(mailbox);
  gmail.relabel("m0", ["STARRED"], []);
  gmail.historyExpired = true;
  const result = await refresh(mailbox);
  assert.ok(result.messages[0].labelIds.includes("STARRED"));
  assert.equal(gmail.reads(), 6);
});

test("a cleared message leaves the inbox at once, even mid-load", async () => {
  const gmail = createFakeGmail(20);
  const mailbox = createGmailMailbox({ client: gmail });
  const release = gmail.holdAfter(5);
  await mailbox.unread({ refresh: true, waitMs: 20 });
  await mailbox.modify(["m0"], [], ["UNREAD", "INBOX"]);
  const partial = await mailbox.unread({ waitMs: 10 });
  assert.deepEqual(idsOf(partial), ["m1", "m2", "m3", "m4"]);
  assert.equal(partial.total, 19);
  release();
  await mailbox.unread({ waitMs: patience });
});

test("closing the mailbox stops the load", async () => {
  const gmail = createFakeGmail(40);
  const mailbox = createGmailMailbox({ client: gmail });
  const release = gmail.holdAfter(10);
  await mailbox.unread({ refresh: true, waitMs: 20 });
  mailbox.close();
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(gmail.reads(), 20, "only the ten reads in flight finish");
});

test("undoing one change to many messages takes one Gmail call", async () => {
  const gmail = createFakeGmail(300);
  const mailbox = createGmailMailbox({ client: gmail });
  const { messages } = await refresh(mailbox);
  gmail.relabel("m7", ["STARRED"], []);
  await refresh(mailbox);
  const actions = createActions({ mailbox, publicFetcher: null });
  await actions.perform({
    action: "star",
    ids: messages.map(({ id }) => id),
  });
  const before = gmail.calls.length;
  assert.equal((await actions.undo()).restored, 300);
  assert.deepEqual(gmail.calls.slice(before), ["messages/batchModify"]);
  assert.ok(!gmail.messages.get("m0").labelIds.includes("STARRED"));
  assert.ok(
    gmail.messages.get("m7").labelIds.includes("STARRED"),
    "a star that was there before stays",
  );
});

test("a message with no labels left can still be starred, and unstarred again", async () => {
  const gmail = createFakeGmail(1);
  // Gmail leaves the field out altogether once a message has no labels.
  delete gmail.messages.get("m0").labelIds;
  const actions = createActions({
    mailbox: createGmailMailbox({ client: gmail }),
    publicFetcher: null,
  });
  await actions.perform({ action: "star", ids: ["m0"] });
  assert.deepEqual(gmail.messages.get("m0").labelIds, ["STARRED"]);
  await actions.undo();
  assert.deepEqual(gmail.messages.get("m0").labelIds, []);
});

test("a failed action keeps every loaded message, and the load still finishes", async () => {
  const gmail = createFakeGmail(30);
  const release = gmail.holdAfter(12);
  const mailbox = createGmailMailbox({ client: gmail });
  const actions = createActions({ mailbox, publicFetcher: null });
  const before = await mailbox.unread({ refresh: true, waitMs: 20 });
  gmail.modifyFailure = new GmailError(503);
  await assert.rejects(
    actions.perform({ action: "done", ids: ["m0", "m1"] }),
    GmailError,
  );
  gmail.modifyFailure = null;
  const after = await mailbox.unread({ waitMs: 1 });
  assert.deepEqual(
    after.messages.map(({ id }) => id),
    before.messages.map(({ id }) => id),
  );
  release();
  const { loaded, complete } = await mailbox.unread({ waitMs: 1000 });
  assert.deepEqual({ loaded, complete }, { loaded: 30, complete: true });
});

test("undo leaves alone what was changed on another device", async () => {
  const gmail = createFakeGmail(3);
  const mailbox = createGmailMailbox({ client: gmail });
  const actions = createActions({ mailbox, publicFetcher: null });
  await mailbox.unread({ refresh: true });
  gmail.relabel("m0", [], ["INBOX", "UNREAD"]);
  gmail.relabel("m1", ["STARRED"], []);
  await actions.perform({ action: "done", ids: ["m0"] });
  await actions.undo();
  await actions.perform({ action: "star", ids: ["m1"] });
  await actions.undo();
  assert.deepEqual(gmail.messages.get("m0").labelIds, []);
  assert.ok(gmail.messages.get("m1").labelIds.includes("STARRED"));
  assert.equal(gmail.reads(), 3, "no message is read again");
});

test("an action still knows the labels once Gmail has dropped the history", async () => {
  const gmail = createFakeGmail(3);
  const mailbox = createGmailMailbox({ client: gmail });
  const actions = createActions({ mailbox, publicFetcher: null });
  await mailbox.unread({ refresh: true });
  gmail.relabel("m0", ["STARRED"], []);
  gmail.historyExpired = true;
  await actions.perform({ action: "star", ids: ["m0"] });
  await actions.undo();
  assert.ok(gmail.messages.get("m0").labelIds.includes("STARRED"));
  assert.equal((await mailbox.unread()).loaded, 3, "nothing is dropped");
});

test("a label changed while its message is being read is not lost", async () => {
  const gmail = createFakeGmail(3);
  const release = gmail.holdAfter(1);
  const mailbox = createGmailMailbox({ client: gmail });
  await mailbox.unread({ refresh: true, waitMs: 5 });
  gmail.relabel("m2", ["STARRED"], []);
  await mailbox.unread({ refresh: true, waitMs: 5 });
  release();
  const { messages } = await mailbox.unread({ waitMs: 1000 });
  assert.ok(
    messages.find(({ id }) => id === "m2").labelIds.includes("STARRED"),
  );
});

test("a refresh reads what a failed load was still retrying", async () => {
  const gmail = createFakeGmail(30);
  const slow = new Set(["m21", "m22", "m23"]);
  const retrying = Promise.withResolvers();
  const mailbox = createGmailMailbox({
    client: {
      async request(path, options) {
        const id = path.match(/^messages\/(m\d+)/)?.[1];
        if (id === "m20" && !gmail.recovered) throw new GmailError(503);
        if (slow.delete(id)) {
          await retrying.promise;
          throw new GmailError(503);
        }
        return gmail.request(path, options);
      },
    },
  });
  await mailbox.unread({ refresh: true, waitMs: patience });
  assert.ok((await mailbox.unread()).error);
  gmail.recovered = true;
  const { loaded, complete, error } = await refresh(mailbox);
  retrying.resolve();
  assert.deepEqual(
    { loaded, complete, error },
    { loaded: 30, complete: true, error: null },
  );
});

test("a read from before Gmail dropped the history is not believed", async () => {
  const gmail = createFakeGmail(3);
  const release = gmail.holdAfter(1);
  const mailbox = createGmailMailbox({ client: gmail });
  await mailbox.unread({ refresh: true, waitMs: 5 });
  // The answer about m2 is on its way, without this star.
  gmail.relabel("m2", ["STARRED"], []);
  gmail.historyExpired = true;
  await mailbox.unread({ refresh: true, waitMs: 5 });
  release();
  const { messages, complete } = await mailbox.unread({ waitMs: patience });
  assert.equal(complete, true);
  assert.ok(
    messages.find(({ id }) => id === "m2").labelIds.includes("STARRED"),
  );
});

test("a read that ends while the history starts afresh is not kept", async () => {
  const gmail = createFakeGmail(3);
  let asked;
  let answer = () => {};
  const mailbox = createGmailMailbox({
    client: {
      async request(path, options) {
        if (path === "profile" && asked) {
          asked();
          await new Promise((resolve) => (answer = () => resolve(null)));
        }
        return gmail.request(path, options);
      },
    },
  });
  await refresh(mailbox);
  gmail.historyExpired = true;
  const waiting = new Promise((resolve) => (asked = () => resolve(null)));
  const refreshed = refresh(mailbox);
  await waiting;
  await mailbox.current(["m1"]);
  gmail.relabel("m1", ["STARRED"], []);
  answer();
  await refreshed;
  gmail.historyExpired = false;
  const [message] = await mailbox.current(["m1"]);
  assert.ok(message.labelIds.includes("STARRED"));
});

/** A mailbox whose next listing fails when `failing.listing` is set. */
function createUnreliable(count) {
  const gmail = createFakeGmail(count);
  const failing = { listing: false };
  const mailbox = createGmailMailbox({
    client: {
      async request(path, options) {
        if (failing.listing && path.startsWith("messages?"))
          throw new GmailError(503);
        return gmail.request(path, options);
      },
    },
  });
  return { gmail, mailbox, failing };
}

test("a first load that could not list the inbox does not pass for an empty one", async () => {
  const { mailbox, failing } = createUnreliable(3);
  failing.listing = true;
  await assert.rejects(refresh(mailbox), GmailError);
  await assert.rejects(mailbox.unread(), GmailError);
  failing.listing = false;
  const { loaded, complete } = await mailbox.unread({ waitMs: patience });
  assert.deepEqual({ loaded, complete }, { loaded: 3, complete: true });
});

test("a reload that could not list the inbox starts again when next asked", async () => {
  const { gmail, mailbox, failing } = createUnreliable(3);
  await refresh(mailbox);
  gmail.historyExpired = true;
  failing.listing = true;
  await assert.rejects(refresh(mailbox), GmailError);
  gmail.historyExpired = false;
  failing.listing = false;
  const { loaded, complete } = await mailbox.unread({ waitMs: patience });
  assert.deepEqual({ loaded, complete }, { loaded: 3, complete: true });
});

test("the end of the session is reported even if some mail has loaded", async () => {
  const gmail = createFakeGmail(30);
  const mailbox = createGmailMailbox({ client: gmail });
  const release = gmail.holdAfter(12);
  await mailbox.unread({ refresh: true, waitMs: 20 });
  gmail.failure = statusError("Sign in to see your mail", 401, "signed_out");
  release();
  await assert.rejects(mailbox.unread({ waitMs: patience }), {
    code: "signed_out",
  });
});
