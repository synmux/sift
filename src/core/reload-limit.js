/**
 * Tells a page that stopped once from one that stops every time it loads.
 *
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {number} [options.windowMs]
 * @param {() => number} [options.now] Milliseconds from a steady clock.
 * @returns {() => boolean} Ask before each reload. False once there have been
 *   `limit` of them within `windowMs`.
 */
export function createReloadLimit({
  limit = 3,
  windowMs = 60_000,
  now = () => performance.now(),
} = {}) {
  /** @type {number[]} When each recent reload happened. */
  let recent = [];
  return () => {
    const time = now();
    recent = recent.filter((at) => time - at < windowMs);
    if (recent.length >= limit) return false;
    recent.push(time);
    return true;
  };
}
