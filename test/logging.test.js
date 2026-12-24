import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getLogger, reset } from "@logtape/logtape";
import {
  appCategory,
  headlineOf,
  configureLogging,
  countOf,
  createFormatter,
  domainOf,
  hostOf,
  labelList,
  resolveLogLevel,
  useColours,
} from "../src/core/logging.js";

test("countOf pluralises regular nouns for log messages", () => {
  assert.equal(countOf(0, "message"), "0 messages");
  assert.equal(countOf(1, "message"), "1 message");
  assert.equal(countOf(2, "sender group"), "2 sender groups");
});

test("hostOf keeps only the host and never throws", () => {
  assert.equal(
    hostOf("https://news.example:8443/unsubscribe/secret?token=1"),
    "news.example:8443",
  );
  assert.equal(hostOf("http://exa mple.com/x"), "an unparseable address");
  assert.equal(hostOf(""), "an unparseable address");
});

test("domainOf keeps only the email domain and never echoes a bare local part", () => {
  assert.equal(domainOf("leave+secret@lists.example"), "lists.example");
  assert.equal(domainOf("a@one.example,b@two.example"), "two.example");
  assert.equal(domainOf("secret-local-part"), "an unparseable address");
  assert.equal(domainOf("trailing@"), "an unparseable address");
  assert.equal(domainOf("@leading.example"), "an unparseable address");
});

test("labelList renders label ids for humans, or none", () => {
  assert.equal(labelList([]), "none");
  assert.equal(labelList(["STARRED"]), "STARRED");
  assert.equal(labelList(["UNREAD", "INBOX"]), "UNREAD, INBOX");
});

const record = (overrides = {}) => ({
  category: ["sift", "requests"],
  level: "info",
  message: ["GET /api/unread 200 in ", 12, " ms"],
  rawMessage: "GET /api/unread 200 in {durationMs} ms",
  timestamp: Date.UTC(2026, 0, 1, 12, 0, 0),
  properties: {},
  ...overrides,
});

test("log level defaults to info and accepts any case", () => {
  assert.equal(resolveLogLevel(undefined), "info");
  assert.equal(resolveLogLevel(""), "info");
  assert.equal(resolveLogLevel("  "), "info");
  assert.equal(resolveLogLevel("DEBUG"), "debug");
  assert.equal(resolveLogLevel(" warning "), "warning");
});

test("an unknown log level fails loudly and names the variable", () => {
  assert.throws(
    () => resolveLogLevel("verbose"),
    /SIFT_LOG_LEVEL "verbose" is not a log level; use one of trace, debug, info, warning, error, fatal/,
  );
});

test("colours need an interactive terminal and no NO_COLOR", () => {
  assert.equal(useColours({ env: {}, interactive: true }), true);
  assert.equal(useColours({ env: {}, interactive: false }), false);
  assert.equal(
    useColours({ env: { NO_COLOR: "1" }, interactive: true }),
    false,
  );
  // https://no-color.org/: an empty NO_COLOR does not disable colour.
  assert.equal(useColours({ env: { NO_COLOR: "" }, interactive: true }), true);
});

test("formatter prints bare values, category and no ANSI codes without colours", () => {
  const format = createFormatter({ colours: false, interactive: false });
  const line = format(record());
  assert.match(line, /sift·requests/);
  assert.match(line, /GET \/api\/unread 200 in 12 ms/);
  assert.doesNotMatch(line, /\u001b\[/);
  assert.match(line, /\n$/);
});

test("formatter prefixes the request id when a record carries one", () => {
  const format = createFormatter({ colours: false, interactive: false });
  assert.match(
    format(record({ properties: { requestId: 7 } })),
    /#7 GET \/api\/unread 200 in 12 ms/,
  );
  assert.doesNotMatch(format(record()), /#\d/);
});

test("formatter neutralises control sequences in logged strings", () => {
  const format = createFormatter({ colours: false, interactive: false });
  const line = format(
    record({ message: ["path ", "/evil\u001b[31m\nINJECTED", ""] }),
  );
  assert.doesNotMatch(line, /\u001b\[31m/);
  assert.doesNotMatch(line, /\nINJECTED/);
});

test("console logging honours the configured level", async () => {
  const original = { ...console };
  const written = [];
  for (const method of ["debug", "info", "warn", "error"])
    console[method] = (...args) =>
      written.push({ method, text: args.join(" ") });
  try {
    const { level } = await configureLogging({
      env: { SIFT_LOG_LEVEL: "info" },
      interactive: false,
    });
    assert.equal(level, "info");
    const logger = getLogger(["sift", "test"]);
    logger.debug("hidden detail");
    logger.info("visible {thing}", { thing: "event" });
    logger.error("broken {thing}", { thing: "part" });
    assert.deepEqual(
      written.map(({ method }) => method),
      ["info", "error"],
    );
    assert.match(written[0].text, /sift·test\s+visible event/);
    assert.match(written[1].text, /broken part/);
  } finally {
    Object.assign(console, original);
    await reset();
  }
});

test("configureLogging routes records to an injected sink with request context", async () => {
  const records = [];
  try {
    await configureLogging({
      env: { SIFT_LOG_LEVEL: "trace" },
      interactive: false,
      sink: (logRecord) => records.push(logRecord),
    });
    const { withContext } = await import("@logtape/logtape");
    withContext({ requestId: 3 }, () =>
      getLogger(["sift", "test"]).trace("inside"),
    );
    getLogger(["elsewhere"]).error("not ours");
    assert.equal(records.length, 1);
    assert.equal(records[0].level, "trace");
    assert.equal(records[0].properties.requestId, 3);
  } finally {
    await reset();
  }
});

test("a library's message is cut to one line without query strings", () => {
  assert.equal(
    headlineOf(
      '404 "method: GET url: https://cdn.example/a.zip?sig=secret&x=1"\nHeaders: {"cookie": "secret"}',
    ),
    '404 "method: GET url: https://cdn.example/a.zip"',
  );
  assert.equal(
    headlineOf("net::ERR_INTERNET_DISCONNECTED"),
    "net::ERR_INTERNET_DISCONNECTED",
  );
});

test("a log file gets the same lines, without colours", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "sift-logs-"));
  context.after(() => rm(directory, { recursive: true }));
  const logFile = join(directory, "nested", "sift.log");
  await configureLogging({ env: {}, interactive: true, sink() {}, logFile });
  try {
    getLogger([appCategory, "app"]).info("Hello {name}", { name: "file" });
    getLogger([appCategory, "app"]).debug("Too quiet to record");
  } finally {
    await reset();
  }
  const text = await readFile(logFile, "utf8");
  assert.match(text, /sift·app\s+Hello file\n$/);
  assert.doesNotMatch(text, /\u001b|Too quiet/);
});
