import { getLogger } from "@logtape/logtape";
import { appCategory, countOf, labelList } from "./logging.js";

const logger = (area) => getLogger([appCategory, area]);

/** One logger per area of Sift, all beneath the `sift` root category. */
export const log = {
  app: logger("app"),
  requests: logger("requests"),
  oauth: logger("oauth"),
  gmail: logger("gmail"),
  unsubscribe: logger("unsubscribe"),
  inbox: logger("inbox"),
  actions: logger("actions"),
  updates: logger("updates"),
  sorting: logger("sorting"),
};

/**
 * Whole milliseconds since `started`, a `performance.now()` reading.
 *
 * @param {number} started
 * @returns {number}
 */
export const elapsedMs = (started) => Math.round(performance.now() - started);

/**
 * Record a label change that is about to be made.
 *
 * @param {string[]} ids
 * @param {string[]} add
 * @param {string[]} remove
 */
export const logLabelChange = (ids, add, remove) =>
  log.inbox.debug(
    "Updating labels on {messages}: add {added}, remove {removed}",
    {
      messages: countOf(ids.length, "message"),
      added: labelList(add),
      removed: labelList(remove),
      messageCount: ids.length,
      add,
      remove,
    },
  );
