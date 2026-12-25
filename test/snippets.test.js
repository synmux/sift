import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bodyText, normalize } from "../src/core/mail.js";
import { esc } from "../ui/dom.js";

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

test("the text of an HTML message has its entities decoded once", () => {
  const read = (html) =>
    bodyText({
      mimeType: "text/html",
      body: { data: Buffer.from(html).toString("base64url") },
    });
  for (const [html, text] of [
    ["We don&#39;t &amp; won&#x27;t", "We don't & won't"],
    ["caf&eacute; &pound;5 &mdash; &#x1F600;", "café £5 — 😀"],
    // Text about HTML, which was written this way so as not to be HTML.
    ["&lt;b&gt; and &amp;lt;b&amp;gt;", "<b> and &lt;b&gt;"],
    // Spaces that don't break are still only spaces to a reader.
    ["one&nbsp;two&#160;three", "one two three"],
    ["&unknown; A&B", "&unknown; A&B"],
  ])
    assert.equal(read(html), text);
});

test("decoded snippet markup is escaped by the frontend text renderer", async () => {
  const source = await readFile(
    new URL("../ui/app.js", import.meta.url),
    "utf8",
  );
  const snippet = normalize({
    snippet: "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; text",
  }).snippet;
  assert.equal(snippet, '<img src=x onerror="alert(1)"> & text');
  assert.equal(
    esc(snippet),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; text",
  );
  assert.ok(source.includes("<p>${esc(m.snippet)}</p>"));
});

test("a sender without a name is shown by address", () => {
  const nameFor = (value) =>
    normalize({ payload: { headers: [{ name: "From", value }] } }).displayName;
  assert.equal(nameFor("<News@Example.com>"), "news@example.com");
  assert.equal(nameFor('"" <news@example.com>'), "news@example.com");
  assert.equal(nameFor("news@example.com"), "news@example.com");
  assert.equal(nameFor('"Maya Chen" <maya@example.com>'), "Maya Chen");
});

test("the sender is the address that mail came from, whatever their name says", () => {
  const read = (value) => {
    const { email, displayName } = normalize({
      id: "one",
      threadId: "one",
      payload: { headers: [{ name: "From", value }] },
    });
    return [email, displayName];
  };
  for (const [value, email, displayName] of [
    [
      '"Alerts <billing>" <A@news.example>',
      "a@news.example",
      "Alerts <billing>",
    ],
    [
      '"Ada \\"Bank <x@bank.example>\\"" <b@evil.example>',
      "b@evil.example",
      'Ada "Bank <x@bank.example>"',
    ],
    [
      "News (was <old@news.example>) <new@news.example>",
      "new@news.example",
      "News (was <old@news.example>)",
    ],
    ['"Lovelace, Ada" <ada@news.example>', "ada@news.example", "Lovelace, Ada"],
    [
      "Ada <ada@news.example>, Bob <bob@news.example>",
      "ada@news.example",
      "Ada",
    ],
    ["<ada@news.example>", "ada@news.example", "ada@news.example"],
    ["ada@news.example", "ada@news.example", "ada@news.example"],
    ["ada@news.example (Ada)", "ada@news.example", "ada@news.example"],
    // The part before the @ can be quoted too, and hold any of the same marks.
    ['"a<b"@news.example', '"a<b"@news.example', '"a<b"@news.example'],
    ['"a<b"@news.example (Ada)', '"a<b"@news.example', '"a<b"@news.example'],
    ['Ada <"a>b"@news.example>', '"a>b"@news.example', "Ada"],
    ['Ada <"a\\">b"@news.example>', '"a\\">b"@news.example', "Ada"],
    // Comments can go inside the brackets as well.
    ["Ada <ada@news.example (work)>", "ada@news.example", "Ada"],
    ["Ada <(a (b) \\) >) ada@news.example>", "ada@news.example", "Ada"],
    ['Ada <"a(b"@news.example>', '"a(b"@news.example', "Ada"],
    // Taking a comment out leaves its spaces, which mean nothing there.
    ["Ada <ada (work) @news.example>", "ada@news.example", "Ada"],
    ["Ada <ada @ news (work) . example>", "ada@news.example", "Ada"],
    ["ada (work) @news.example", "ada@news.example", "ada@news.example"],
    ['Ada <"a . @ b" (work) @news.example>', '"a . @ b"@news.example', "Ada"],
    // None of these is valid, but all of them turn up in real mail.
    ['"Ada <ada@news.example>"', "ada@news.example", "Ada"],
    ["Sad news :( <ada@news.example>", "ada@news.example", "Sad news :("],
    ["Ada@Home :( <ada@news.example>", "ada@news.example", "Ada@Home :("],
    ['Ada <"ada@news.example>', '"ada@news.example', "Ada"],
    ['"Ada <ada@news.example>', "ada@news.example", "Ada"],
    ["Ada <ada@news.example (work>", "ada@news.example", "Ada"],
    ["Ada <(work) ada@news.example (oops>", "ada@news.example", "Ada"],
    ["Ada <(ada@news.example>", "(ada@news.example", "Ada"],
    ["", "", ""],
  ])
    assert.deepEqual(read(value), [email, displayName], value);
  // Each could take time proportional to the square of its length.
  for (const hostile of [
    '"',
    "(",
    "<",
    '\\"',
    '"\\',
    "(a",
    '"<',
    "<>",
    '<">',
    '< "',
    "<(",
    "<()",
    "<()>",
    "<(>",
    " ",
    "@ ",
    '@"\\"',
    '<@"\\',
  ]) {
    const started = performance.now();
    read(hostile.repeat(100_000));
    assert.ok(performance.now() - started < 1000, hostile);
  }
});
