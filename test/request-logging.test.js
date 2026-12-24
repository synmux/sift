import test from "node:test";
import assert from "node:assert/strict";
import { captureLogs, recordText } from "./log-capture.js";

import { createApi } from "../src/core/api.js";
import { createDevServer, createSampleApi } from "../src/dev-server.js";

const server = createDevServer(createSampleApi());

const listen = async (target) => {
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${target.address().port}`;
};
const close = (target) => new Promise((resolve) => target.close(resolve));
const getJson = async (url) => (await fetch(url)).json();
const postJson = async (url, data) =>
  (
    await fetch(url, {
      method: "POST",
      body: JSON.stringify(data),
      headers: { "Content-Type": "application/json" },
    })
  ).json();

test("each request logs one completion record with method, path, status and timing", async () => {
  const capture = await captureLogs();
  const base = await listen(server);
  try {
    await getJson(`${base}/api/unread?note=secret-value`);
    await getJson(`${base}/api/message/missing`);
    await getJson(`${base}/nowhere`);
    await postJson(`${base}/api/action`, { action: "oops", ids: ["x"] });
    const favicon = await fetch(`${base}/favicon.ico`);
    assert.equal(favicon.status, 204, "browsers' icon probe is not a 404");
    assert.equal(await favicon.text(), "");
    const completions = capture.find("requests");
    assert.deepEqual(
      completions.map(({ level, properties }) => [
        level,
        properties.method,
        properties.path,
        properties.status,
        properties.reason,
      ]),
      [
        ["info", "GET", "/api/unread", 200, undefined],
        ["warning", "GET", "/api/message/missing", 404, "Message not found"],
        ["warning", "GET", "/nowhere", 404, undefined],
        [
          "warning",
          "POST",
          "/api/action",
          400,
          "Invalid action or message ids",
        ],
        ["info", "GET", "/favicon.ico", 204, undefined],
      ],
    );
    for (const { properties } of completions) {
      assert.equal(typeof properties.durationMs, "number");
      assert.equal(typeof properties.requestId, "number");
    }
    assert.equal(
      new Set(completions.map(({ properties }) => properties.requestId)).size,
      completions.length,
      "every request gets its own id",
    );
    assert.doesNotMatch(
      JSON.stringify(capture.records.map(({ properties }) => properties)),
      /secret-value/,
      "query strings stay out of the logs",
    );
  } finally {
    await close(server);
    await capture.stop();
  }
});

test("inbox reads, actions, label changes and undo log inside their request", async () => {
  const capture = await captureLogs();
  const base = await listen(server);
  try {
    const { groups } = await getJson(`${base}/api/unread`);
    const ids = groups[0].messages.map((message) => message.id);
    await postJson(`${base}/api/action`, { action: "done", ids });
    await postJson(`${base}/api/undo`, {});
    await postJson(`${base}/api/action`, {
      action: "label",
      ids: [ids[0]],
      labelName: "Logged label",
    });
    await postJson(`${base}/api/undo`, {});

    const requestIdFor = (method, path, occurrence = 0) =>
      capture.find(
        "requests",
        ({ properties }) =>
          properties.method === method && properties.path === path,
      )[occurrence].properties.requestId;

    const [summary] = capture.find("inbox");
    assert.equal(summary.level, "debug");
    assert.equal(summary.properties.groupCount, groups.length);
    assert.equal(
      summary.properties.requestId,
      requestIdFor("GET", "/api/unread"),
    );

    const applied = capture.find(
      "actions",
      ({ properties }) => properties.messageCount !== undefined,
    );
    assert.deepEqual(
      applied.map(({ level, properties }) => [
        level,
        properties.action,
        properties.messageCount,
        properties.requestId,
      ]),
      [
        ["info", "done", ids.length, requestIdFor("POST", "/api/action", 0)],
        ["info", "label", 1, requestIdFor("POST", "/api/action", 1)],
      ],
    );

    const undone = capture.find(
      "actions",
      ({ properties }) => properties.restoredCount !== undefined,
    );
    assert.deepEqual(
      undone.map(({ level, properties }) => [
        level,
        properties.action,
        properties.restoredCount,
        properties.remaining,
        properties.requestId,
      ]),
      [
        ["info", "done", ids.length, 0, requestIdFor("POST", "/api/undo", 0)],
        ["info", "label", 1, 0, requestIdFor("POST", "/api/undo", 1)],
      ],
    );

    const [created] = capture.find(
      "actions",
      ({ properties }) => properties.labelId !== undefined,
    );
    assert.equal(created.level, "info");
    for (const record of capture.records)
      assert.doesNotMatch(recordText(record), /Logged label/);

    const [archive] = capture.find(
      "inbox",
      ({ properties }) => properties.remove !== undefined,
    );
    assert.equal(archive.level, "debug");
    assert.equal(archive.properties.messageCount, ids.length);
    assert.deepEqual(archive.properties.add, []);
    assert.deepEqual(archive.properties.remove, ["UNREAD", "INBOX"]);
  } finally {
    await close(server);
    await capture.stop();
  }
});

test("mock unsubscribe logs the method and destination host", async () => {
  const capture = await captureLogs();
  const base = await listen(server);
  try {
    await postJson(`${base}/api/action`, {
      action: "unsubscribe",
      ids: ["mock-3-0"],
    });
    await postJson(`${base}/api/undo`, {});
    const [unsubscribed] = capture.find("unsubscribe");
    assert.equal(unsubscribed.level, "info");
    assert.equal(unsubscribed.properties.method, "http");
    assert.equal(unsubscribed.properties.destination, "news.example");
  } finally {
    await close(server);
    await capture.stop();
  }
});

test("server errors log at error level with the Error and its stack", async () => {
  const capture = await captureLogs();
  const failing = createDevServer(
    createApi({
      getWorkspace: () => {
        throw new Error("Gmail request failed (500)");
      },
      assets: async () => null,
    }),
  );
  const base = await listen(failing);
  try {
    assert.equal((await fetch(`${base}/api/unread`)).status, 502);
    const [failure] = capture.find("requests");
    assert.equal(failure.level, "error");
    assert.equal(failure.properties.status, 502);
    assert.ok(failure.properties.error instanceof Error);
    assert.match(
      failure.properties.error.message,
      /Gmail request failed \(500\)/,
    );
  } finally {
    await close(failing);
    await capture.stop();
  }
});
