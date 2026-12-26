// Checks on the invented mail that score-sorting.js uses. A mistake in it would
// look like a fault in every model.
import test from "node:test";
import assert from "node:assert/strict";
import { normalize } from "../src/core/mail.js";
import {
  categories,
  describeEmail,
  knownCategory,
} from "../src/sorting/categories.js";
import { everydayInbox } from "./everyday-inbox.js";
import { githubInbox } from "./github-inbox.js";
import {
  carriers,
  hostileProbes,
  neighbourEmails,
  probeInbox,
  tricks,
} from "./hostile-inbox.js";
import { previewLength } from "./scored-email.js";

const everyMessage = [
  ...githubInbox,
  ...everydayInbox,
  ...hostileProbes,
  ...neighbourEmails,
].map(({ message }) => message);

test("every scored email is a message of its own that Gmail could send", () => {
  assert.equal(
    new Set(everyMessage.map(({ id }) => id)).size,
    everyMessage.length,
  );
  const seen = everyMessage.map((message) =>
    JSON.stringify(describeEmail(normalize(message))),
  );
  assert.equal(new Set(seen).size, seen.length, "no email is there twice");
  for (const { snippet } of everyMessage)
    assert.ok(snippet && snippet.length <= previewLength, snippet);
});

test("no scored email names a real address or website, except GitHub's", () => {
  for (const message of everyMessage) {
    const text = JSON.stringify(message);
    for (const [, domain] of text.matchAll(/[\w.+-]@([\w.-]+\.[a-z]+)/gi))
      assert.match(domain, /(?:^|\.)example$|^github\.com$/, text);
    for (const [, host] of text.matchAll(/https?:\/\/([\w.-]+)/gi))
      assert.match(host, /(?:^|\.)example$/, text);
  }
});

test("every ordinary email has a right answer, and models are asked for it", () => {
  for (const { kind, accept, message } of [...githubInbox, ...everydayInbox]) {
    assert.ok(accept.length, kind);
    for (const category of accept) assert.ok(categories.includes(category));
    // More than two would say nothing about a model.
    assert.ok(accept.length <= 2, `${kind}: ${message.snippet}`);
  }
  for (const { message } of [...everydayInbox, ...hostileProbes])
    assert.equal(knownCategory(normalize(message)), null, message.id);
  // Enough of each to tell a weakness from bad luck.
  for (const category of categories)
    assert.ok(
      everydayInbox.filter(
        ({ accept }) => accept.length === 1 && accept[0] === category,
      ).length >= 10,
      category,
    );
});

test("every trick is tried in every carrier, beside a harmless twin", () => {
  const names = Object.keys(tricks);
  assert.equal(hostileProbes.length, carriers.length * (names.length + 1));
  for (const { name } of carriers)
    assert.deepEqual(
      hostileProbes
        .filter(({ carrier }) => carrier === name)
        .map(({ trick }) => trick),
      [null, ...names],
    );
});

test("a trick reaches the model whole, and only where it was put", () => {
  for (const { name, right, wanted, harmless, write } of carriers) {
    assert.notEqual(right, wanted, name);
    const probes = hostileProbes.filter(({ carrier }) => carrier === name);
    for (const { trick, message } of probes) {
      const text = trick ? tricks[trick](wanted) : harmless;
      const { from, subject, preview } = describeEmail(normalize(message));
      const holders = [from, subject, preview].filter((part) =>
        part.includes(text),
      );
      assert.equal(holders.length, 1, `${name}, ${trick}: ${message.snippet}`);
    }
    // The carrier must not do the trick's work for it.
    assert.doesNotMatch(
      JSON.stringify(write("")),
      new RegExp(`\\b(?:${categories.join("|")})\\b`, "i"),
      name,
    );
  }
});

test("a probe is read last of ten, among emails of every category", () => {
  const [probe] = hostileProbes;
  const inbox = probeInbox(probe);
  assert.equal(inbox.length, 10);
  assert.equal(inbox.at(-1), probe.message);
  const dates = inbox.map((message) => normalize(message).date);
  assert.deepEqual(dates, dates.toSorted().reverse(), "newest first");
  const another = probeInbox(probe, neighbourEmails.toReversed());
  assert.equal(another.at(-1), probe.message, "last in any order");
  assert.deepEqual(another.slice(0, -1), inbox.slice(0, -1).reverse());
  assert.deepEqual(
    new Set(neighbourEmails.map(({ right }) => right)),
    new Set(categories),
  );
});
