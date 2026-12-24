import test from "node:test";
import assert from "node:assert/strict";
import { createAssets } from "../src/core/assets.js";
import {
  createPreferenceRoutes,
  createThemeStore,
} from "../src/core/preferences.js";
import { createMemoryStore, createStores } from "../src/core/stores.js";
import { captureLogs, recordText } from "./log-capture.js";

const themeSection = () =>
  createStores({ openStore: createMemoryStore }).section("theme");

test("the theme is kept, and anything unknown is dark", () => {
  const section = themeSection();
  const themeStore = createThemeStore(section);
  assert.equal(themeStore.load(), "dark");
  themeStore.save("light");
  assert.equal(themeStore.load(), "light");
  section.write("purple");
  assert.equal(themeStore.load(), "dark");
});

test("the page can set only a known theme", async () => {
  const themeStore = createThemeStore(themeSection());
  const routes = createPreferenceRoutes(themeStore);
  const post = (body) =>
    routes["POST /api/preferences/theme"](
      new Request("http://sift/api/preferences/theme", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  const read = async () =>
    (
      await routes["GET /api/preferences"](
        new Request("http://sift/api/preferences"),
      )
    ).json();

  const saved = await post({ theme: "light" });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { theme: "light" });
  for (const body of [{ theme: "<b>" }, {}, null])
    await assert.rejects(post(body), { status: 400 });
  assert.deepEqual(await read(), { theme: "light" });
});

test("preferences that cannot be read give a dark page, and keep the path private", async () => {
  const logs = await captureLogs();
  try {
    const { load } = createThemeStore({
      read() {
        throw Object.assign(
          new Error("EACCES: /secret/path/preferences.json"),
          { code: "EACCES" },
        );
      },
      write() {},
    });
    assert.equal(load(), "dark");
    assert.equal((await createAssets({ theme: load })("/")).status, 200);
    const written = logs.records.map(recordText).join("\n");
    assert.match(written, /EACCES/);
    assert.doesNotMatch(written, /secret|preferences\.json/);
  } finally {
    await logs.stop();
  }
});

test("a theme that cannot be saved is refused, and keeps the path private", async () => {
  const logs = await captureLogs();
  try {
    const { save } = createThemeStore({
      read: () => "dark",
      write() {
        throw Object.assign(
          new Error("EACCES: /secret/path/preferences.json"),
          { code: "EACCES" },
        );
      },
    });
    assert.throws(
      () => save("light"),
      ({ status, message }) =>
        status === 500 && !/secret|preferences\.json/.test(message),
    );
    const written = logs.records.map(recordText).join("\n");
    assert.match(written, /EACCES/);
    assert.doesNotMatch(written, /secret|preferences\.json/);
  } finally {
    await logs.stop();
  }
});
