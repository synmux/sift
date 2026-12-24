import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createPublicFetch, notPublic } from "../src/core/public-fetch.js";

describe("requests to links from mail", () => {
  /** What reached a server on this computer. */
  const received = [];
  let status = 200;
  let answers = true;
  const server = createServer(async (incoming, response) => {
    const { method, url, headers } = incoming;
    const body = (await incoming.toArray()).join("");
    const length = headers["content-length"];
    received.push({ method, url, host: headers.host, length, body });
    if (!answers) return;
    response.writeHead(status, { Location: "/elsewhere" });
    response.end("A page");
  });
  let port;
  let connections = 0;

  before(async () => {
    server.on("connection", () => connections++);
    await new Promise((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve(null)),
    );
    port = /** @type {any} */ (server.address()).port;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  /** Plain HTTP, as a test has no certificate. Everything else is the same. */
  const http = /** @type {any} */ (request);
  const here = [{ address: "127.0.0.1", family: 4 }];
  const post = { method: "POST", body: "List-Unsubscribe=One-Click" };

  test("a request goes to the very address that was checked", async () => {
    received.length = 0;
    const lookups = [];
    const checked = [];
    const publicFetch = createPublicFetch({
      request: http,
      // No other resolver knows this name, and a second answer would differ.
      resolve: async (host) => (lookups.push(host) === 1 ? here : []),
      isAllowed: (address) => checked.push(address) > 0,
    });
    const link = `http://sender.invalid:${port}/leave?token=1`;
    assert.equal((await publicFetch(link, post)).status, 200);
    assert.deepEqual(lookups, ["sender.invalid"]);
    assert.deepEqual(checked, ["127.0.0.1"]);
    assert.deepEqual(received, [
      {
        method: "POST",
        url: "/leave?token=1",
        host: `sender.invalid:${port}`,
        // Some sites refuse a body sent in chunks, without its length.
        length: "26",
        body: "List-Unsubscribe=One-Click",
      },
    ]);
  });

  test("nothing connects to an address that isn't public", async () => {
    const before = connections;
    for (const found of [
      here,
      [{ address: "203.0.113.5", family: 4 }, ...here],
      [],
    ])
      await assert.rejects(
        createPublicFetch({ request: http, resolve: async () => found })(
          `http://sender.invalid:${port}/`,
          post,
        ),
        { code: notPublic },
      );
    // Written as an address, a host is never looked up.
    for (const host of ["127.0.0.1", "2130706433", "[::1]", "[::ffff:7f00:1]"])
      await assert.rejects(
        createPublicFetch({
          request: http,
          resolve: () => assert.fail("looked up"),
        })(`http://${host}:${port}/`, post),
        { code: notPublic },
        host,
      );
    await assert.rejects(
      createPublicFetch({ request: http })(`http://localhost:${port}/`, post),
      { code: notPublic },
    );
    assert.equal(connections, before);
  });

  test("whatever the server answers, it can't lead anywhere else", async () => {
    received.length = 0;
    const publicFetch = createPublicFetch({
      request: http,
      resolve: async () => here,
      isAllowed: () => true,
    });
    const link = `http://sender.invalid:${port}/`;
    for (status of [302, 404, 503])
      assert.equal((await publicFetch(link, post)).status, status);
    // Some sites answer with a status that isn't one.
    status = 999;
    await assert.rejects(publicFetch(link, post), RangeError);
    assert.equal(received.length, 4, "no redirect was followed");
  });

  test("a request can be given up, and says why", async () => {
    const publicFetch = createPublicFetch({
      request: http,
      resolve: async () => here,
      isAllowed: () => true,
    });
    answers = false;
    await assert.rejects(
      publicFetch(`http://sender.invalid:${port}/`, {
        ...post,
        signal: AbortSignal.timeout(50),
      }),
      { name: "TimeoutError" },
    );
    answers = true;
    // The same goes for one that is still being looked up.
    await assert.rejects(
      createPublicFetch({
        request: http,
        resolve: () => new Promise(() => {}),
      })(`http://sender.invalid:${port}/`, {
        ...post,
        signal: AbortSignal.timeout(50),
      }),
      { name: "TimeoutError" },
    );
  });

  test("only HTTPS is used outside tests", async () => {
    await assert.rejects(
      createPublicFetch({ resolve: async () => here, isAllowed: () => true })(
        `http://sender.invalid:${port}/`,
        post,
      ),
      { code: "ERR_INVALID_PROTOCOL" },
    );
  });
});
