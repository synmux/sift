import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { createAssets } from "../src/core/assets.js";
import { toggleTheme } from "../ui/theme.js";

const html = await readFile(
  new URL("../ui/index.html", import.meta.url),
  "utf8",
);

test("the page is served in the saved theme", async () => {
  for (const [options, expected] of [
    [{ theme: () => "light" }, "light"],
    [{ theme: () => "dark" }, "dark"],
    [{ theme: () => '"><script>' }, "dark"],
    [{}, "dark"],
    [undefined, "dark"],
  ]) {
    const page = await (await createAssets(options)("/")).text();
    assert.match(page, new RegExp(`<html [^>]*data-theme="${expected}">`));
    assert.doesNotMatch(page, /<script>/);
  }
});

test("the page has no inline script", async () => {
  const response = await createAssets()("/");
  assert.equal(
    response.headers.get("content-security-policy"),
    "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  const scripts = html.match(/<script\b[^>]*>/g);
  assert.ok(scripts.length > 0);
  for (const script of scripts) assert.match(script, /\ssrc="/);
});

test("the theme button toggles both ways and saves the choice", async (context) => {
  const button = { setAttribute() {}, innerHTML: "" };
  const saves = [];
  const stub = (name, value) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() =>
      original
        ? Object.defineProperty(globalThis, name, original)
        : delete globalThis[name],
    );
  };
  stub("document", {
    documentElement: { dataset: { theme: "dark" } },
    querySelector: () => button,
  });
  stub("fetch", (path, options) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    saves.push({
      request: [path, options.method, JSON.parse(options.body)],
      succeed: () => resolve(Response.json({})),
      fail: () => reject(new TypeError("Failed to fetch")),
    });
    return promise;
  });
  /** Wait for a save to begin, for as long as anything is still going on. */
  const saveNumber = async (number) => {
    for (let turn = 0; saves.length < number && turn < 1000; turn++)
      await setImmediate();
    assert.equal(saves.length, number);
    return saves[number - 1];
  };

  toggleTheme();
  assert.equal(document.documentElement.dataset.theme, "light");
  assert.match(button.innerHTML, /☀/);
  toggleTheme();
  assert.equal(document.documentElement.dataset.theme, "dark");
  assert.match(button.innerHTML, /☾/);
  // One at a time, so that the last choice is the last to be saved.
  (await saveNumber(1)).succeed();
  (await saveNumber(2)).succeed();

  // One that fails doesn't stop those after it. If nothing handled the
  // rejection, it would fail the test.
  toggleTheme();
  assert.equal(document.documentElement.dataset.theme, "light");
  toggleTheme();
  (await saveNumber(3)).fail();
  (await saveNumber(4)).succeed();
  assert.deepEqual(
    saves.map(({ request }) => request),
    ["light", "dark", "light", "dark"].map((theme) => [
      "/api/preferences/theme",
      "POST",
      { theme },
    ]),
  );
});
