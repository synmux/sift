import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { getRotatingFileSink } from "@logtape/file";
import {
  configure,
  getConsoleSink,
  getLogLevels,
  parseLogLevel,
} from "@logtape/logtape";
import { getPrettyFormatter } from "@logtape/pretty";

/** Root LogTape category; every Sift logger lives beneath it. */
export const appCategory = "sift";

/**
 * Render a count with a regular English noun for log messages, such as
 * `1 message` or `3 messages`. Keep the raw number as its own structured
 * property; this string is for the human-readable message only.
 *
 * @param {number} count
 * @param {string} noun Singular form; pluralised by appending `s`.
 * @returns {string}
 */
export const countOf = (count, noun) =>
  `${count} ${count === 1 ? noun : `${noun}s`}`;

/**
 * Reduce an address to its host for logging. Paths and queries often carry
 * per-recipient tokens, so they are dropped. Never throws: a malformed
 * address yields a fixed placeholder rather than echoing its contents.
 *
 * @param {string} address
 * @returns {string}
 */
export const hostOf = (address) =>
  (URL.canParse(address) && new URL(address).host) || "an unparseable address";

/**
 * Reduce a message from another library to its first line, for logging. Query
 * strings are dropped, as they can carry credentials.
 *
 * @param {string} message
 * @returns {string}
 */
export const headlineOf = (message) =>
  message.split("\n", 1)[0].replace(/\?[^\s"']*/g, "");

/**
 * Reduce an email address (or a comma-separated list) to the domain after
 * its last `@`, for logging. The local part can identify the recipient, so
 * it is dropped; anything without a usable domain yields a placeholder.
 *
 * @param {string} address
 * @returns {string}
 */
export const domainOf = (address) => {
  const at = address.lastIndexOf("@");
  return at > 0 && at < address.length - 1
    ? address.slice(at + 1)
    : "an unparseable address";
};

/**
 * Render Gmail label ids for a log message: comma-separated, or `none`.
 *
 * @param {string[]} labelIds
 * @returns {string}
 */
export const labelList = (labelIds) =>
  labelIds.length ? labelIds.join(", ") : "none";

/**
 * Resolve the `SIFT_LOG_LEVEL` value into a LogTape level.
 *
 * Unset or blank values mean `info`. Anything else must name a LogTape
 * level (case-insensitive); unknown names throw, so a typo stops startup
 * instead of silently logging at the wrong level.
 *
 * @param {string | undefined} value Raw environment value.
 * @returns {import("@logtape/logtape").LogLevel}
 */
export function resolveLogLevel(value) {
  const trimmed = value?.trim();
  if (!trimmed) return "info";
  try {
    return parseLogLevel(trimmed);
  } catch {
    throw new Error(
      `SIFT_LOG_LEVEL "${trimmed}" is not a log level; use one of ${getLogLevels().join(", ")}`,
    );
  }
}

/**
 * Decide whether log output gets ANSI colours. Colours need an interactive
 * terminal, and a non-empty `NO_COLOR` turns them off (https://no-color.org/).
 *
 * @param {{ env: Record<string, string | undefined>, interactive: boolean }} options
 * @returns {boolean}
 */
export function useColours({ env, interactive }) {
  return interactive && !env.NO_COLOR;
}

/**
 * Build the pretty console formatter. Strings render bare (no quotes) and
 * are sanitised against control sequences. Records logged inside a request
 * context get a `#<requestId>` prefix, so concurrent requests stay readable
 * without dumping every structured property.
 *
 * @param {{ colours: boolean, interactive: boolean }} options
 * @returns {import("@logtape/logtape").TextFormatter}
 */
export function createFormatter({ colours, interactive }) {
  const pretty = getPrettyFormatter({
    timestamp: "date-time",
    colors: colours,
    wordWrap: interactive,
    value: "bare",
  });
  return (record) => {
    const requestId = record.properties.requestId;
    if (requestId === undefined) return pretty(record);
    const [first = "", ...rest] = record.message;
    return pretty({ ...record, message: [`#${requestId} ${first}`, ...rest] });
  };
}

/**
 * Configure LogTape for Sift. Call once, from the entry point.
 *
 * Sift records at or above `SIFT_LOG_LEVEL` go to the console through the
 * pretty formatter; LogTape's own meta logger reports warnings and worse to
 * the same place. Request context (`withContext`) is enabled through
 * `AsyncLocalStorage`.
 *
 * @param {object} [options]
 * @param {Record<string, string | undefined>} [options.env] Environment to read.
 * @param {boolean} [options.interactive] Whether stdout is a terminal.
 * @param {import("@logtape/logtape").Sink} [options.sink] Replaces the console sink (tests).
 * @param {string} [options.logFile] Also write to this file, starting a new
 *   one at 1 MB and keeping the last few.
 * @returns {Promise<{ level: import("@logtape/logtape").LogLevel }>}
 */
export async function configureLogging({
  env = process.env,
  interactive = Boolean(process.stdout.isTTY),
  sink,
  logFile,
} = {}) {
  const level = resolveLogLevel(env.SIFT_LOG_LEVEL);
  const output =
    sink ??
    getConsoleSink({
      formatter: createFormatter({
        colours: useColours({ env, interactive }),
        interactive,
      }),
    });
  /** @type {Record<string, import("@logtape/logtape").Sink>} */
  const sinks = { output };
  if (logFile) {
    mkdirSync(dirname(logFile), { recursive: true });
    sinks.file = getRotatingFileSink(logFile, {
      formatter: createFormatter({ colours: false, interactive: false }),
      maxSize: 1024 * 1024,
      maxFiles: 5,
      // Unbuffered, so the last lines before a crash are there to read.
      bufferSize: 0,
    });
  }
  const destinations = Object.keys(sinks);
  await configure({
    sinks,
    loggers: [
      { category: [appCategory], lowestLevel: level, sinks: destinations },
      {
        category: ["logtape", "meta"],
        lowestLevel: "warning",
        sinks: destinations,
      },
    ],
    contextLocalStorage: new AsyncLocalStorage(),
  });
  return { level };
}
