import { pause, unlessAborted } from "./pause.js";

const windowMs = 60_000;

/**
 * Units Google charges per call, from
 * https://developers.google.com/workspace/gmail/api/reference/quota
 */
const costs = {
  "GET messages": 5,
  "GET history": 2,
  "GET profile": 1,
  "GET labels": 1,
  "POST labels": 5,
  "POST messages/batchModify": 50,
  "POST messages/send": 100,
};
const summaryCost = 20;
const fullMessageCost = 60;

/**
 * Quota units one Gmail call costs. Throws for a call missing from the table,
 * so a new endpoint cannot go uncounted.
 *
 * @param {string} method
 * @param {string} path Relative to `users/me/`.
 * @returns {number}
 */
export function costOf(method, path) {
  const [target, query] = path.split("?");
  const known = costs[`${method} ${target}`];
  if (known !== undefined) return known;
  if (method === "GET" && /^messages\/[^/]+$/.test(target))
    return new URLSearchParams(query).get("format") === "metadata"
      ? summaryCost
      : fullMessageCost;
  throw new Error(`No quota cost known for ${method} ${target}`);
}

/**
 * Keeps one account within Gmail's per-minute allowance (6,000 units, less a
 * margin for clock differences).
 *
 * Background work may only fill the window up to its own lower ceiling. The
 * rest stays free for what the user does, so a keypress never queues behind
 * a long load.
 *
 * @param {object} [options]
 * @param {number} [options.perMinute]
 * @param {number} [options.backgroundPerMinute]
 * @param {() => number} [options.now] Milliseconds from a steady clock.
 * @param {(milliseconds: number, signal?: AbortSignal) => Promise<unknown>} [options.sleep]
 */
export function createQuota({
  perMinute = 5800,
  backgroundPerMinute = 4000,
  now = () => performance.now(),
  sleep = pause,
} = {}) {
  /** @type {{ at: number, units: number }[]} Spending within the window. */
  const recent = [];
  let used = 0;
  const lanes = {
    background: { ceiling: backgroundPerMinute, last: Promise.resolve() },
    interactive: { ceiling: perMinute, last: Promise.resolve() },
  };

  async function waitForRoom(units, ceiling, signal) {
    for (;;) {
      signal?.throwIfAborted();
      while (recent.length && now() - recent[0].at >= windowMs)
        used -= recent.shift()?.units ?? 0;
      if (used + units <= ceiling) {
        const entry = { at: now(), units };
        recent.push(entry);
        used += units;
        return entry;
      }
      let excess = used + units - ceiling;
      const enough = recent.find((entry) => (excess -= entry.units) <= 0);
      if (!enough) throw new RangeError(`${units} units can never be spent`);
      await sleep(Math.max(1, enough.at + windowMs - now()), signal);
    }
  }

  /**
   * Wait until `units` can be spent, then spend them. Aborting `signal` gives
   * up the wait at once, and spends nothing.
   *
   * The answer is a function for a call that is sent some time after it was
   * paid for. It counts the call from now instead, as Google will.
   *
   * @param {number} units
   * @param {{ background?: boolean, signal?: AbortSignal }} [options]
   * @returns {Promise<() => Promise<void>>}
   */
  async function spend(units, { background = false, signal } = {}) {
    const lane = lanes[background ? "background" : "interactive"];
    if (units > lane.ceiling)
      throw new RangeError(`${units} units can never fit in one minute`);
    const turn = lane.last.then(() => waitForRoom(units, lane.ceiling, signal));
    // One that gives up must not stop those behind it.
    lane.last = turn.then(
      () => {},
      () => {},
    );
    // The turn still comes, and then spends nothing.
    const entry = await unlessAborted(turn, signal);
    return async () => {
      const position = recent.lastIndexOf(entry);
      // Its minute is over, so others may have used the room it had.
      if (position < 0) {
        await spend(units, { background, signal });
        return;
      }
      // Room only ever comes later for this, so nobody waiting needs waking.
      recent.splice(position, 1);
      entry.at = now();
      recent.push(entry);
    };
  }

  return { spend };
}
