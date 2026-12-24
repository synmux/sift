import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { createActions } from "../src/core/actions.js";
import { notPublic } from "../src/core/public-fetch.js";
import { createApi } from "../src/core/api.js";
import { statusError } from "../src/core/errors.js";
import { normalize } from "../src/core/mail.js";

/** A message whose sender offers these ways to unsubscribe. */
const from = (listUnsubscribe, post = "") => ({
  id: "one",
  threadId: "one",
  labelIds: ["INBOX", "UNREAD"],
  payload: {
    headers: [
      { name: "From", value: "News <news@news.example>" },
      { name: "List-Unsubscribe", value: listUnsubscribe },
      { name: "List-Unsubscribe-Post", value: post },
    ],
  },
});

/** The API over a mailbox that holds one message. */
function install(message, changes = {}, failure = null) {
  const sent = [];
  const mailbox = /** @type {any} */ ({
    kind: "gmail",
    current: async () => [message],
    labels: async () => [],
    modify: async () => {},
    send: async (raw) =>
      sent.push(Buffer.from(raw, "base64url").toString().split("\r\n")[0]),
    full: async (id) => {
      throw new RangeError(`No cost is known for ${id}`);
    },
    ...changes,
  });
  const publicFetcher = /** @type {any} */ ({
    tracedFetch: async (address) => {
      if (failure) throw failure;
      sent.push(address);
      return new Response(null, { status: 200 });
    },
  });
  const workspace = {
    mailbox,
    actions: createActions({ mailbox, publicFetcher }),
  };
  const api = createApi({
    getWorkspace: () => workspace,
    assets: async () => null,
  });
  const call = async (path, data) => {
    const response = await api(
      new Request(`http://sift${path}`, {
        ...(data && { method: "POST", body: JSON.stringify(data) }),
      }),
    );
    return { status: response.status, ...(await response.json()) };
  };
  const unsubscribe = () =>
    call("/api/action", { action: "unsubscribe", ids: ["one"] });
  return { call, unsubscribe, sent };
}

suite("unsubscribing", () => {
  const modify = async () => {
    throw statusError("Sign in again", 401, "signed_out");
  };

  test("a failure to archive says that the request has gone", async () => {
    for (const message of [
      from("<https://news.example/leave>", "List-Unsubscribe=One-Click"),
      from("<mailto:leave@news.example>"),
    ]) {
      const { unsubscribe, sent } = install(message, { modify });
      const { status, code, error } = await unsubscribe();
      assert.equal(sent.length, 1);
      assert.match(error, /unsubscribe request was sent.*Sign in again/);
      // The page still needs these to know what to do next.
      assert.deepEqual([status, code], [401, "signed_out"]);
    }
  });

  test("a failure before the user has a link to open claims nothing", async () => {
    const { unsubscribe } = install(from("<https://news.example/leave>"), {
      modify,
    });
    assert.equal((await unsubscribe()).error, "Sign in again");
  });

  test("an address that mail cannot go to is no way to unsubscribe", async () => {
    for (const address of [
      "mailto:",
      "mailto:%ZZ",
      "mailto:nobody",
      "mailto:?subject=Unsubscribe",
      "mailto:a@news.example%0D%0ABcc:b@news.example",
      "mailto:a@news.example?subject=a%0D%0ABcc:b@news.example",
    ]) {
      const link = "https://news.example/leave";
      const { unsubscribe } = normalize(from(`<${address}>, <${link}>`));
      assert.deepEqual([unsubscribe.mailto, unsubscribe.http], [null, link]);
      const alone = install(from(`<${address}>`));
      assert.equal((await alone.unsubscribe()).status, 400, address);
      assert.deepEqual(alone.sent, []);
    }
  });

  test("a one-click link that Sift won't use is explained", async () => {
    const link = from(
      "<https://router.example/reset>",
      "List-Unsubscribe=One-Click",
    );
    for (const [failure, status, message] of [
      [
        Object.assign(new Error("No"), { code: notPublic }),
        400,
        /private address/,
      ],
      [new Error("connect ECONNREFUSED"), 502, /^Unsubscribe request failed$/],
    ]) {
      const { unsubscribe } = install(link, {}, failure);
      const answer = await unsubscribe();
      assert.equal(answer.status, status);
      assert.match(answer.error, message);
    }
  });

  suite("when one of several senders fails", () => {
    const senders = ["ada", "bob", "cyd"].map((name) => {
      const message = from(
        "<https://news.example/leave>",
        "List-Unsubscribe=One-Click",
      );
      const headers = message.payload.headers.map((header) =>
        header.name === "From"
          ? { ...header, value: `${name}@news.example` }
          : header,
      );
      return {
        ...message,
        id: name,
        labelIds: ["INBOX"],
        payload: { headers },
      };
    });
    const ended = Object.assign(new Error("Sign in to see your mail"), {
      status: 401,
      code: "signed_out",
    });
    /** Unsubscribe from all three, with these label changes failing. */
    async function unsubscribeFromAll(...failing) {
      const changed = [];
      const { unsubscribe } = install(null, {
        current: async () => senders,
        modify: async ([id], add) => {
          changed.push(`${add.length ? "restore" : "archive"} ${id}`);
          if (failing.includes(changed.at(-1))) throw ended;
        },
      });
      return { ...(await unsubscribe()), changed };
    }

    test("a refused link keeps its status, and mentions no archives", async () => {
      const refused = Object.assign(new Error("No"), { code: notPublic });
      const { status, error } = await install(
        null,
        { current: async () => senders },
        refused,
      ).unsubscribe();
      assert.equal(status, 400);
      assert.match(error, /private address/);
      assert.doesNotMatch(error, /rchives/);
    });

    test("nothing is said to be reversed if nothing was archived", async () => {
      const { status, code, error, mustShow } =
        await unsubscribeFromAll("archive ada");
      assert.deepEqual([status, code, mustShow], [401, "signed_out", true]);
      assert.match(error, /don’t send it again/);
      assert.doesNotMatch(error, /reversed/);
    });

    test("the others are put back", async () => {
      const { error, changed } = await unsubscribeFromAll("archive cyd");
      assert.match(error, /don’t send it again.*Archives reversed/);
      assert.deepEqual(changed.slice(3), ["restore ada", "restore bob"]);
    });

    test("one that can't be put back doesn't stop the rest", async () => {
      const { status, code, error, mustShow, changed } =
        await unsubscribeFromAll("archive cyd", "restore ada");
      assert.deepEqual([status, code, mustShow], [401, "signed_out", true]);
      assert.match(error, /don’t send it again.*could not be reversed/);
      assert.deepEqual(changed.slice(3), ["restore ada", "restore bob"]);
    });
  });

  test("a scheme in capitals still works", async () => {
    const web = "HTTPS://news.example/Leave?Token=A";
    const oneClick = install(from(`<${web}>`, "List-Unsubscribe=One-Click"));
    assert.equal((await oneClick.unsubscribe()).method, "one-click");
    assert.deepEqual(oneClick.sent, ["https://news.example/Leave?Token=A"]);
    const { unsubscribe } = normalize(
      from(`<MailTo:Leave@news.example>, <${web}>`),
    );
    assert.equal(unsubscribe.mailto, "mailto:Leave@news.example");
    assert.equal(unsubscribe.http, "https://news.example/Leave?Token=A");
  });

  test("the first address that works is used", async () => {
    const { unsubscribe, sent } = install(
      from("<mailto:%ZZ>, <mailto:leave%2Bme@news.example?subject=Stop>"),
    );
    assert.equal((await unsubscribe()).method, "mailto");
    assert.deepEqual(sent, ["To: leave+me@news.example"]);
  });
});

test("a label's name must be text", async () => {
  const { call } = install(from(""));
  for (const labelName of [7, true, {}, [], null, "  "])
    assert.deepEqual(
      await call("/api/action", { action: "label", ids: ["one"], labelName }),
      { status: 400, error: "A label name is required" },
    );
});

test("a message id that cannot be read is the caller's mistake", async () => {
  const { call } = install(from(""));
  for (const id of ["", "%ZZ", "%20"])
    assert.equal((await call(`/api/message/${id}`)).status, 400, id);
});
