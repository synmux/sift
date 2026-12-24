import test from "node:test";
import assert from "node:assert/strict";
import { costOf, createQuota } from "../src/core/quota.js";

/** A clock that only moves when something sleeps on it. */
function fakeClock() {
  let time = 0;
  const sleepers = [];
  return {
    now: () => time,
    sleep: (milliseconds) =>
      new Promise((wake) => sleepers.push({ at: time + milliseconds, wake })),
    /** Move time forward, waking sleepers in order. */
    async advance(milliseconds) {
      const end = time + milliseconds;
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        sleepers.sort((first, second) => first.at - second.at);
        if (!sleepers.length || sleepers[0].at > end) break;
        const { at, wake } = sleepers.shift();
        time = at;
        wake();
      }
      time = end;
    },
  };
}

test("background work stops at its share and resumes as the window slides", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock });
  let granted = 0;
  const all = Promise.all(
    Array.from({ length: 1000 }, () =>
      quota.spend(20, { background: true }).then(() => granted++),
    ),
  );
  await clock.advance(0);
  assert.equal(granted, 200, "4,000 units buy 200 summaries at once");
  await clock.advance(59_999);
  assert.equal(granted, 200, "nothing more within the same minute");
  await clock.advance(1);
  assert.equal(granted, 400);
  await clock.advance(180_000);
  await all;
  assert.equal(granted, 1000, "1,000 summaries take four minutes");
});

test("an interactive request is granted while background work waits", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock });
  const background = Array.from({ length: 300 }, () =>
    quota.spend(20, { background: true }),
  );
  await clock.advance(0);
  let granted = false;
  const interactive = quota.spend(50).then(() => (granted = true));
  await clock.advance(0);
  assert.equal(granted, true);
  await interactive;
  await clock.advance(120_000);
  await Promise.all(background);
});

test("requests in one lane are granted in order, and never exceed the limit", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock, perMinute: 100 });
  const order = [];
  const all = Promise.all(
    [60, 60, 10].map((units, position) =>
      quota.spend(units).then(() => order.push([position, clock.now()])),
    ),
  );
  await clock.advance(60_000);
  await all;
  assert.deepEqual(order, [
    [0, 0],
    [1, 60_000],
    [2, 60_000],
  ]);
});

test("a request larger than its share is refused rather than waiting for ever", async () => {
  const quota = createQuota({ perMinute: 100, backgroundPerMinute: 50 });
  await assert.rejects(quota.spend(60, { background: true }), RangeError);
});

test("a wait that is given up spends nothing, and lets the next one through", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock, perMinute: 100 });
  const giveUp = new AbortController();
  await quota.spend(100);
  const abandoned = quota.spend(100, { signal: giveUp.signal });
  let granted = false;
  const next = quota.spend(100).then(() => (granted = true));
  const refused = assert.rejects(abandoned, { name: "AbortError" });
  await clock.advance(0);
  giveUp.abort();
  await clock.advance(60_000);
  await refused;
  assert.equal(granted, true, "the abandoned units are free for the next");
  await next;
});

test("a wait that is given up ends at once", async () => {
  const quota = createQuota({ perMinute: 100 });
  const giveUp = new AbortController();
  await quota.spend(100);
  const started = performance.now();
  const abandoned = quota.spend(100, { signal: giveUp.signal });
  setTimeout(() => giveUp.abort(), 10);
  await assert.rejects(abandoned, { name: "AbortError" });
  assert.ok(performance.now() - started < 5000);
});

test("giving up while queued behind another wait ends at once", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock, perMinute: 100 });
  await quota.spend(100);
  const order = [];
  const first = quota.spend(60).then(() => order.push("first"));
  const giveUp = new AbortController();
  const queued = quota.spend(40, { signal: giveUp.signal });
  const last = quota.spend(40).then(() => order.push("last"));
  const refused = assert.rejects(queued, { name: "AbortError" });
  giveUp.abort();
  // Without the clock moving at all.
  await refused;
  await assert.rejects(quota.spend(1, { signal: giveUp.signal }), {
    name: "AbortError",
  });
  assert.deepEqual(order, []);
  await clock.advance(60_000);
  await Promise.all([first, last]);
  assert.deepEqual(order, ["first", "last"], "nothing was spent on the other");
});

test("a call that is sent late is counted from then, and only once", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock, perMinute: 100 });
  const countFromNow = await quota.spend(60);
  await quota.spend(40);
  // The first of these is already asleep when the late call is sent.
  const waiting = [40, 60, 40].map((units) =>
    quota.spend(units).then(() => clock.now()),
  );
  await clock.advance(30_000);
  await countFromNow();
  await clock.advance(180_000);
  assert.deepEqual(await Promise.all(waiting), [
    60_000, // when the call that was not late is a minute old
    90_000, // when the late one is
    120_000, // and no sooner, as neither gives back its units twice
  ]);
});

test("a call sent after its minute is over has to be paid for again", async () => {
  const clock = fakeClock();
  const quota = createQuota({ ...clock, perMinute: 100 });
  const countFromNow = await quota.spend(100);
  await clock.advance(60_000);
  await quota.spend(100);
  const sent = countFromNow().then(() => clock.now());
  await clock.advance(120_000);
  assert.equal(await sent, 120_000, "others have used the room it had");
});

test("each Gmail call costs what Google charges for it", () => {
  for (const [method, path, units] of [
    ["GET", "messages/abc?format=metadata&metadataHeaders=From", 20],
    ["GET", "messages/abc?format=full", 60],
    ["GET", "messages?q=is%3Aunread&maxResults=500", 5],
    ["GET", "history?startHistoryId=1", 2],
    ["GET", "profile", 1],
    ["GET", "labels", 1],
    ["POST", "labels", 5],
    ["POST", "messages/batchModify", 50],
    ["POST", "messages/send", 100],
  ])
    assert.equal(costOf(method, path), units, `${method} ${path}`);
  assert.throws(() => costOf("GET", "drafts"), /No quota cost/);
});
