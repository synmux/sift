/**
 * Run `worker` over `items` with bounded concurrency, keeping result order. Once
 * one fails, no more start.
 *
 * @template Item, Result
 * @param {Item[]} items
 * @param {(item: Item) => Promise<Result> | Result} worker
 * @param {number} [concurrency]
 * @returns {Promise<Result[]>}
 */
export async function parallel(items, worker, concurrency = 10) {
  let next = 0;
  /** @type {Result[]} */
  const results = [];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const position = next++;
        try {
          results[position] = await worker(items[position]);
        } catch (error) {
          next = items.length;
          throw error;
        }
      }
    }),
  );
  return results;
}
