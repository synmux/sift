// Test support only: not imported by the app.
import { reset } from "@logtape/logtape";
import { configureLogging } from "../src/core/logging.js";

/**
 * Configure LogTape exactly as the app does, but collect every `sift`
 * record (from `trace` up) in memory instead of printing it.
 *
 * Call `stop()` in a `finally` block so later tests can configure again.
 *
 * @returns {Promise<{
 *   records: import("@logtape/logtape").LogRecord[],
 *   find: (category: string, filter?: (record: import("@logtape/logtape").LogRecord) => boolean) => import("@logtape/logtape").LogRecord[],
 *   stop: () => Promise<void>,
 * }>}
 */
export async function captureLogs() {
  const records = [];
  await configureLogging({
    env: { SIFT_LOG_LEVEL: "trace" },
    interactive: false,
    sink: (record) => records.push(record),
  });
  return {
    records,
    /** Records under `sift·<category>`, optionally narrowed by `filter`. */
    find: (category, filter = () => true) =>
      records.filter(
        (record) =>
          record.category[0] === "sift" &&
          record.category[1] === category &&
          filter(record),
      ),
    stop: reset,
  };
}

/**
 * Render a record's message the way a text sink would, for assertions.
 *
 * @param {import("@logtape/logtape").LogRecord} record
 * @returns {string}
 */
export const messageText = (record) =>
  record.message.map((part) => String(part)).join("");

/**
 * Everything a record could leak to a sink: its message and properties.
 *
 * @param {import("@logtape/logtape").LogRecord} record
 * @returns {string}
 */
export const recordText = (record) =>
  `${messageText(record)} ${JSON.stringify(record.properties, (_key, value) =>
    value instanceof Error ? `${value.message} ${value.stack}` : value,
  )}`;
