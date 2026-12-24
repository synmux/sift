import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { normalize } from "./server.js";

test("normalize decodes numeric and named snippet entities once", () => {
  assert.equal(
    normalize({
      snippet:
        "won&#39;t &amp; &#x1F600; &copy; &eacute; &mdash; &NotEqualTilde;",
    }).snippet,
    "won't & 😀 © é — ≂̸",
  );
  assert.equal(
    normalize({ snippet: "&amp;lt; &unknown;" }).snippet,
    "&lt; &unknown;",
  );
  assert.equal(normalize({ snippet: "Plain text" }).snippet, "Plain text");
  assert.equal(normalize({ snippet: "" }).snippet, "");
  assert.equal(normalize({}).snippet, "");
});

test("decoded snippet markup is escaped by the frontend text renderer", async () => {
  const source = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const escapeSource = source.slice(
    source.indexOf("const esc ="),
    source.indexOf("let groups"),
  );
  const snippet = normalize({
    snippet: "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; text",
  }).snippet;
  assert.equal(snippet, '<img src=x onerror="alert(1)"> & text');
  assert.equal(
    vm.runInNewContext(`${escapeSource}\nesc(snippet)`, { snippet }),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; text",
  );
  assert.ok(source.includes("<p>${esc(m.snippet)}</p>"));
});
