import test from "node:test";
import assert from "node:assert/strict";
import { isSamePlace, keepPlace } from "../ui/view.js";

const group = (email, ...ids) => ({
  email,
  messages: ids.map((id) => ({ id })),
});

test("the current sender and message survive a reordered inbox", () => {
  const place = {
    index: 0,
    focus: 1,
    email: "b@x",
    messageId: "b2",
    selected: new Set(["a@x", "gone@x"]),
  };
  const groups = [
    group("a@x", "a1", "a2"),
    group("c@x", "c1"),
    group("b@x", "b3", "b2", "b1"),
  ];
  const next = keepPlace(place, groups, groups);
  assert.deepEqual(next, { index: 2, focus: 1, selected: new Set(["a@x"]) });
});

test("a sender that has gone leaves the cursor, and its reach, where they were", () => {
  const place = {
    index: 1,
    focus: 0,
    email: "gone@x",
    messageId: "x1",
    selected: new Set(),
  };
  const [ada, bob] = [group("a@x", "a1"), group("b@x", "b1", "b2")];
  // One message was in reach, so one still is, not all of the next sender's.
  assert.deepEqual(keepPlace(place, [ada, bob], [ada, bob]), {
    index: 1,
    focus: 0,
    selected: new Set(),
  });
  assert.deepEqual(keepPlace({ ...place, index: 9, focus: 5 }, [ada], [ada]), {
    index: 0,
    focus: 0,
    selected: new Set(),
  });
  const whole = { ...place, focus: -1, messageId: undefined };
  assert.equal(keepPlace(whole, [ada, bob], [ada, bob]).focus, -1);
  assert.deepEqual(keepPlace(place, [], []), {
    index: 0,
    focus: -1,
    selected: new Set(),
  });
});

test("a focused message that has gone never widens the focus to its sender", () => {
  const place = {
    index: 0,
    focus: 1,
    email: "a@x",
    messageId: "gone",
    selected: new Set(),
  };
  const groups = [group("a@x", "a1", "a2", "a3")];
  assert.equal(keepPlace(place, groups, groups).focus, 1);
  assert.equal(keepPlace({ ...place, focus: 5 }, groups, groups).focus, 2);
});

test("a place is the same only if the next action would hit the same mail", () => {
  const place = (changes) => ({
    index: 0,
    focus: -1,
    email: "a@x",
    messageId: undefined,
    selected: new Set(["b@x"]),
    ...changes,
  });
  assert.equal(isSamePlace(place(), place({ index: 4 })), true);
  assert.equal(isSamePlace(place(), place({ email: "c@x" })), false);
  assert.equal(isSamePlace(place(), place({ messageId: "a1" })), false);
  assert.equal(isSamePlace(place(), place({ selected: new Set() })), false);
  assert.equal(
    isSamePlace(place(), place({ selected: new Set(["c@x"]) })),
    false,
  );
});

test("a selected sender hidden by the filter stays selected", () => {
  const place = {
    index: 0,
    focus: -1,
    email: "b@x",
    selected: new Set(["a@x", "gone@x"]),
  };
  const [ada, bob] = [group("a@x", "a1"), group("b@x", "b1")];
  assert.deepEqual(
    keepPlace(place, [bob], [ada, bob]).selected,
    new Set(["a@x"]),
  );
});
