import test from "node:test";
import assert from "node:assert/strict";
import { isExternalLink } from "../src/core/external-links.js";

test("only web links may leave the app", () => {
  for (const link of [
    "https://news.example/unsubscribe?token=1",
    "http://news.example/",
    "HTTPS://NEWS.EXAMPLE/",
  ])
    assert.equal(isExternalLink(link), true, link);
  for (const link of [
    "file:///etc/passwd",
    "smb://server/share",
    "javascript:alert(1)",
    "data:text/html,hello",
    "mailto:someone@example.com",
    "ms-msdt:/id",
    "app://sift/api/unread",
    "about:blank",
    "http://exa mple.example/",
    "https://user:password@news.example/",
    "",
    undefined,
  ])
    assert.equal(isExternalLink(link), false, String(link));
});
