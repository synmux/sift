import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { createPkce } from "../src/auth/google-oauth.js";
import { listenForCallback } from "../src/auth/loopback.js";

test("the PKCE challenge matches RFC 7636, appendix B", () => {
  assert.deepEqual(createPkce("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), {
    verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  });
  const { verifier } = createPkce();
  assert.match(verifier, /^[\w-]{43}$/);
  assert.notEqual(createPkce().verifier, verifier);
});

test("only the right path and state are accepted, once", async () => {
  const callback = await listenForCallback({ state: "expected" });
  const { origin, hostname, pathname } = new URL(callback.redirectUri);
  assert.equal(hostname, "127.0.0.1");
  assert.equal(
    (await fetch(`${origin}/elsewhere?state=expected&code=x`)).status,
    404,
  );
  assert.equal(
    (await fetch(`${callback.redirectUri}?state=wrong&code=x`)).status,
    400,
  );
  assert.equal((await fetch(`${callback.redirectUri}?code=x`)).status, 400);
  assert.equal(
    (
      await fetch(`${callback.redirectUri}?state=expected&code=x`, {
        method: "POST",
      })
    ).status,
    404,
  );
  const landing = await fetch(
    `${callback.redirectUri}?state=expected&code=good`,
  );
  assert.equal(landing.status, 200);
  const page = await landing.text();
  assert.match(page, /go back to Sift/);
  assert.doesNotMatch(page, /good/, "the code is not echoed");
  assert.equal(await callback.code, "good");
  await assert.rejects(
    fetch(`${origin}${pathname}?state=expected&code=again`),
    "the listener has gone",
  );
});

test("declining, waiting too long and closing each reject with their own code", async () => {
  const declined = await listenForCallback({ state: "s" });
  const outcome = assert.rejects(declined.code, { code: "consent_declined" });
  assert.match(
    await (
      await fetch(`${declined.redirectUri}?state=s&error=access_denied`)
    ).text(),
    /go back to Sift/,
  );
  await outcome;
  const slow = await listenForCallback({ state: "s", timeoutMs: 10 });
  await assert.rejects(slow.code, { code: "sign_in_timeout" });
  const closed = await listenForCallback({ state: "s" });
  closed.close();
  await assert.rejects(closed.code, { code: "sign_in_cancelled" });
});

test("a request with a nonsense address is refused, not fatal", async () => {
  const callback = await listenForCallback({ state: "expected" });
  const { port } = new URL(callback.redirectUri);
  // fetch tidies the path before sending it, so ask for it directly.
  const status = await new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path: "//" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
      .on("error", reject);
  });
  assert.equal(status, 404);
  assert.equal(
    (await fetch(`${callback.redirectUri}?state=expected&code=good`)).status,
    200,
  );
  assert.equal(await callback.code, "good");
});
