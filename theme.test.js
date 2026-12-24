import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createHash } from "node:crypto";

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
const script = html.match(/<script id="theme-init">([\s\S]*?)<\/script>/)[1];
const app = await readFile(new URL("./app.js", import.meta.url), "utf8");

test("theme initializes before styles: dark default, persisted light, storage unavailable", () => {
  assert.ok(html.indexOf('id="theme-init"') < html.indexOf('rel="stylesheet"'));
  for (const [stored, expected] of [
    [null, "dark"],
    ["dark", "dark"],
    ["light", "light"],
    ["invalid", "dark"],
  ]) {
    const document = { documentElement: { dataset: {} } };
    vm.runInNewContext(script, {
      document,
      localStorage: { getItem: () => stored },
    });
    assert.equal(document.documentElement.dataset.theme, expected);
  }
  const document = { documentElement: { dataset: {} } };
  vm.runInNewContext(script, {
    document,
    localStorage: {
      getItem() {
        throw new Error("blocked");
      },
    },
  });
  assert.equal(document.documentElement.dataset.theme, "dark");
});

test("theme button toggles both ways, persists choice, and tolerates disabled storage", () => {
  const document = {
    documentElement: { dataset: { theme: "dark" } },
    querySelector: () => button,
  };
  const button = { setAttribute() {}, innerHTML: "" };
  const saved = [];
  const localStorage = { setItem: (...args) => saved.push(args) };
  const context = vm.createContext({ document, localStorage });
  vm.runInContext(app.slice(0, app.indexOf("const esc =")), context);
  vm.runInContext("toggleTheme()", context);
  assert.equal(document.documentElement.dataset.theme, "light");
  assert.deepEqual(saved[0], ["sift-theme", "light"]);
  vm.runInContext("toggleTheme()", context);
  assert.equal(document.documentElement.dataset.theme, "dark");
  localStorage.setItem = () => {
    throw new Error("blocked");
  };
  vm.runInContext("toggleTheme()", context);
  assert.equal(document.documentElement.dataset.theme, "light");
});

test("served CSP permits exactly the early theme script by hash", async () => {
  process.env.SIFT_MOCK = "1";
  const { server } = await import("./server.js");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(response.status, 200);
    const hash = createHash("sha256").update(script).digest("base64");
    assert.ok(
      response.headers
        .get("content-security-policy")
        .includes(`'sha256-${hash}'`),
    );
    assert.ok(
      !response.headers
        .get("content-security-policy")
        .includes("unsafe-inline"),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
