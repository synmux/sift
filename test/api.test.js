import test from "node:test";
import assert from "node:assert/strict";
import { bodyText } from "../src/core/mail.js";
import { createDevServer, createSampleApi } from "../src/dev-server.js";

const server = createDevServer(createSampleApi());
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const request = async (path, data) => {
  const r = await fetch(
    base + path,
    data
      ? {
          method: "POST",
          body: JSON.stringify(data),
          headers: { "Content-Type": "application/json" },
        }
      : {},
  );
  return { status: r.status, data: await r.json() };
};
test("mock API actions preserve exact labels, support preview, labels and errors", async () => {
  try {
    const part = (mimeType, text) => ({
      mimeType,
      body: { data: Buffer.from(text).toString("base64url") },
    });
    assert.equal(
      bodyText({
        parts: [part("text/html", "<b>HTML</b>"), part("text/plain", "Plain")],
      }),
      "Plain",
    );
    assert.equal(bodyText(part("text/html", "<b>HTML</b>")), " HTML ");
    assert.equal(
      bodyText(part("text/html", "<style>a{}</style >1 < 2<style>unclosed")),
      "1 < 2",
    );
    // Each of these once took time proportional to the square of its length.
    for (const hostile of ["<style>", "<style", "<"]) {
      const started = performance.now();
      bodyText(part("text/html", hostile.repeat(200_000)));
      assert.ok(performance.now() - started < 1000, hostile);
    }
    assert.equal(bodyText({}), "");
    const initial = (await request("/api/unread")).data;
    assert.equal(initial.groups.length, 8);
    assert.equal(initial.groups[0].count, 12);
    const ids = initial.groups[0].messages.map((m) => m.id);
    assert.match((await request(`/api/message/${ids[0]}`)).data.text, /Hello/);
    assert.equal(
      (await request("/api/action", { action: "done", ids })).data.undo
        .changes[0].add.length,
      2,
    );
    assert.equal((await request("/api/unread")).data.groups.length, 7);
    assert.equal((await request("/api/undo", {})).data.restored, 12);
    assert.equal((await request("/api/unread")).data.groups[0].count, 12);
    for (const action of ["star", "star", "label", "read"]) {
      const d = await request("/api/action", {
        action,
        ids: [ids[0]],
        labelName: "New label",
      });
      assert.equal(d.status, 200);
      assert.equal((await request("/api/undo", {})).status, 200);
    }
    assert.ok(
      (await request("/api/labels")).data.labels.some(
        (l) => l.name === "New label",
      ),
    );
    assert.equal(
      (await request("/api/action", { action: "unsubscribe", ids })).data
        .method,
      "one-click",
    );
    await request("/api/undo", {});
    const batch = await request("/api/action", {
      action: "unsubscribe",
      ids: ["mock-0-0", "mock-1-0"],
    });
    assert.equal(batch.status, 200);
    assert.equal(batch.data.undo.changes.length, 2);
    assert.equal((await request("/api/undo", {})).data.restored, 2);
    assert.equal(
      (
        await request("/api/action", {
          action: "unsubscribe",
          ids: ["mock-1-0"],
        })
      ).data.method,
      "mailto",
    );
    await request("/api/undo", {});
    const manual = (
      await request("/api/action", { action: "unsubscribe", ids: ["mock-3-0"] })
    ).data;
    assert.equal(manual.method, "http");
    assert.equal(manual.url, "https://news.example/unsubscribe/3");
    await request("/api/undo", {});
    assert.equal(
      (
        await request("/api/action", {
          action: "unsubscribe",
          ids: ["mock-2-0"],
        })
      ).status,
      400,
    );
    assert.equal(
      (await request("/api/action", { action: "oops", ids })).status,
      400,
    );
    assert.equal(
      (await request("/api/action", { action: "done", ids: [] })).status,
      400,
    );
    assert.equal((await request("/api/message/missing")).status, 404);
    assert.equal((await request("/api/undo", {})).status, 400);
    const all = (await request("/api/unread")).data.groups.flatMap((g) =>
      g.messages.map((m) => m.id),
    );
    await request("/api/action", { action: "done", ids: all });
    assert.deepEqual((await request("/api/unread")).data.groups, []);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
