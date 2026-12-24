import test from "node:test";
import assert from "node:assert/strict";
import { parseClientFile } from "../src/auth/client-config.js";
import { desktopClient } from "./fake-google.js";

test("a Desktop client file is accepted", () => {
  assert.deepEqual(parseClientFile(JSON.stringify(desktopClient)), {
    clientId: "1234-test.apps.googleusercontent.com",
    clientSecret: "test-client-secret",
    projectId: "personal-mode-app",
  });
});

test("any other file is refused with a reason the user can act on", () => {
  const { installed } = desktopClient;
  for (const [text, code] of [
    ["not json", "client_not_json"],
    ["", "client_not_json"],
    [JSON.stringify({ web: installed }), "client_is_web"],
    ["null", "client_unrecognised"],
    ["[]", "client_unrecognised"],
    [JSON.stringify({ type: "service_account" }), "client_unrecognised"],
    [
      JSON.stringify({ installed: { ...installed, client_secret: undefined } }),
      "client_unrecognised",
    ],
    [
      JSON.stringify({
        installed: { ...installed, client_id: "evil.example" },
      }),
      "client_unrecognised",
    ],
  ])
    assert.throws(() => parseClientFile(text), { code, status: 400 }, text);
});
