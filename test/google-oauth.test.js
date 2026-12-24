import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleOAuth, OAuthError } from "../src/auth/google-oauth.js";
import { createFetcher } from "../src/core/http.js";

/** Renew a token with Google answering `body`. */
const refreshWith = (body, status = 200) =>
  createGoogleOAuth({
    fetcher: createFetcher({
      fetch: async () => new Response(body, { status }),
      sleep: async () => {},
    }),
  }).refresh({
    client: { clientId: "client", clientSecret: "secret" },
    refreshToken: "refresh",
  });

test("a refusal that isn't JSON is still a refusal", async () => {
  for (const body of ["<h1>Bad gateway</h1>", "", "null"])
    await assert.rejects(
      refreshWith(body, 502),
      (error) => error instanceof OAuthError && error.code === "unknown_error",
      body,
    );
});

test("an answer without a usable token is refused", async () => {
  for (const body of [
    "<h1>Welcome to the hotel’s Wi-Fi</h1>",
    "null",
    "{}",
    '{"expires_in":3600}',
    '{"access_token":"","expires_in":3600}',
    '{"access_token":"access"}',
    '{"access_token":"access","expires_in":"soon"}',
    '{"access_token":"access","expires_in":0}',
    '{"access_token":"access","expires_in":-1}',
  ])
    await assert.rejects(
      refreshWith(body),
      (error) =>
        error instanceof OAuthError && error.code === "invalid_response",
      body,
    );
  const { accessToken, expiresInSeconds } = await refreshWith(
    '{"access_token":"access","expires_in":3600}',
  );
  assert.deepEqual(
    { accessToken, expiresInSeconds },
    { accessToken: "access", expiresInSeconds: 3600 },
  );
});

test("a connection lost part of the way through is not Google's answer", async () => {
  const broken = new ReadableStream({
    start: (stream) => stream.error(new TypeError("terminated")),
  });
  await assert.rejects(refreshWith(broken), TypeError);
});
