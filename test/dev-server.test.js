import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { createDevServer } from "../src/dev-server.js";

/** A server that answers everything with 200, and what reached it. */
async function serve(context, options) {
  const reached = [];
  const server = createDevServer(async (request) => {
    reached.push(`${request.method} ${new URL(request.url).pathname}`);
    return Response.json({});
  }, options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const { port } = /** @type {import("node:net").AddressInfo} */ (
    server.address()
  );
  /** Unlike `fetch`, this sends the target and headers just as they are. */
  const send = async (method, path, headers = {}) => {
    const request = http.request({
      host: "127.0.0.1",
      port,
      method,
      path,
      headers,
      agent: false,
    });
    request.end();
    const [response] = await once(request, "response");
    response.resume();
    return response.statusCode;
  };
  return { port, reached, send };
}

test("a malformed request is refused, and the server carries on", async (context) => {
  const { send, reached } = await serve(context);
  assert.equal(await send("GET", "//"), 400);
  assert.equal(await send("TRACE", "/"), 400);
  assert.deepEqual(reached, []);
  assert.equal(await send("GET", "/"), 200);
});

test("another site can neither read the API nor act through it", async (context) => {
  const { port, send, reached } = await serve(context);
  const own = `127.0.0.1:${port}`;
  for (const [method, path, headers] of [
    ["POST", "/api/sorting", { Origin: "https://evil.example" }],
    ["POST", "/api/sorting", { Origin: "null" }],
    ["POST", "/api/sorting", { Origin: `http://127.0.0.1:${port + 1}` }],
    // An image or a link says no more than this about where it came from.
    ["GET", "/api/categories", { "Sec-Fetch-Site": "cross-site" }],
    ["GET", "/api/categories", { "Sec-Fetch-Site": "same-site" }],
    // A name that its owner has pointed at this computer.
    [
      "GET",
      "/api/unread",
      {
        Host: `evil.example:${port}`,
        Origin: `http://evil.example:${port}`,
        "Sec-Fetch-Site": "same-origin",
      },
    ],
  ])
    assert.equal(
      await send(method, path, { Host: own, ...headers }),
      403,
      `${method} ${JSON.stringify(headers)}`,
    );
  assert.deepEqual(reached, []);
});

test("the page itself can use the API, by address or by name", async (context) => {
  const { port, send } = await serve(context, { host: "sift.test" });
  for (const host of ["127.0.0.1", "localhost", "[::1]", "sift.test"])
    assert.equal(
      await send("POST", "/api/sorting", {
        Host: `${host}:${port}`,
        Origin: `http://${host}:${port}`,
        "Sec-Fetch-Site": "same-origin",
      }),
      200,
      host,
    );
  // Typed into the address bar, or sent by a script on this computer.
  assert.equal(
    await send("GET", "/api/unread", { "Sec-Fetch-Site": "none" }),
    200,
  );
  assert.equal(await send("GET", "/api/unread"), 200);
});
