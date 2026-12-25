import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { launch, loadInbox, signIn, turnOnSorting } from "./launch.js";

/**
 * Sign in to an inbox whose older half has not arrived yet: four messages from
 * Ada and three from Bob, with sixteen more from Ada on the way. With
 * `holdLabels`, the user's labels have not arrived either.
 */
async function openHalfLoaded(
  context,
  settings = {},
  sorting = false,
  { holdLabels = false } = {},
) {
  const sift = await launch(context);
  const { app, page, google } = sift;
  await app.evaluate((_electron, labelsToo) => {
    const { google } = globalThis;
    const from = (name, count, age) =>
      Array.from({ length: count }, (_, position) => ({
        id: `${name}${age + position}`,
        threadId: `${name}${age + position}`,
        internalDate: String(1_700_000_000_000 - (age + position) * 1000),
        labelIds: ["INBOX", "UNREAD"],
        payload: {
          headers: [
            { name: "From", value: `${name} <${name}@example.com>` },
            { name: "Subject", value: `Hello from ${name}` },
            {
              name: "List-Unsubscribe",
              value: `<mailto:leave@${name}.example>`,
            },
          ],
        },
      }));
    google.messages.splice(
      0,
      Infinity,
      ...from("ada", 4, 0),
      ...from("bob", 3, 10),
      ...from("ada", 16, 100),
    );
    globalThis.rest = google.hold(
      labelsToo ? /(messages\/ada1\d\d|labels)$/ : /messages\/ada1\d\d$/,
    );
  }, holdLabels);
  await google(settings);
  await signIn(page);
  await page.getByRole("button", { name: "Load my inbox" }).waitFor();
  if (sorting) {
    await app.evaluate(() => {
      globalThis.models.ollama = true;
    });
    await turnOnSorting(page);
  }
  await loadInbox(page);
  /** One half of the progress row, once it reaches a state. */
  const job = async (name, state) => {
    const half = page.locator(`#${name}Job[data-state="${state}"]`);
    await half.waitFor();
    return (await half.innerText()).replace(/\s+/g, " ").trim();
  };
  assert.equal(await job("loading", "running"), "Loading 7 of 23");
  return {
    ...sift,
    job,
    cursor: () => page.locator(".group.active .group-name").textContent(),
    /** Let the page ask for progress, and show the answer. */
    async poll() {
      for (let count = 0; count < 2; count++)
        await page.waitForResponse(/unread\?continue/);
    },
    /** Let the other sixteen arrive. */
    async finish() {
      await app.evaluate(() => globalThis.rest.release());
      await job("loading", "finished");
    },
    record: () =>
      app.evaluate(() => ({
        changes: globalThis.google.changes,
        sent: globalThis.google.sent.map((mail) => mail.split("\r\n")[0]),
      })),
  };
}

const adaShown = ["ada0", "ada1", "ada2", "ada3"];

suite("while a long inbox loads", { concurrency: 3 }, () => {
  test("a failed action can be repeated on the same sender", async (context) => {
    const { page, google, cursor, poll, finish, record } = await openHalfLoaded(
      context,
      { refused: "/messages/batchModify" },
    );
    await page.keyboard.press("e");
    await page.getByText("Gmail request failed").waitFor();
    assert.equal(await cursor(), "ada");
    await google({ refused: null });
    await poll();
    assert.equal(await cursor(), "ada");
    await page.keyboard.press("e");
    await page.getByText("4 messages cleared").waitFor();
    assert.deepEqual((await record()).changes, [adaShown]);
    await finish();
  });

  test("a selection hidden by the filter keeps its actions", async (context) => {
    const { page, google, poll, record } = await openHalfLoaded(context, {
      refused: "/messages/batchModify",
    });
    await page.keyboard.press("x");
    await page.keyboard.press("/");
    await page.keyboard.type("bob");
    await page.keyboard.press("Escape");
    await page.keyboard.press("e");
    await page.getByText("Gmail request failed").waitFor();
    await google({ refused: null });
    await poll();
    await page.getByText("Actions apply to 1 selected senders").waitFor();
    await page.keyboard.press("e");
    await page.getByText("4 messages cleared").waitFor();
    assert.deepEqual((await record()).changes, [adaShown]);
  });

  test("the cursor follows a sender that moves down the list", async (context) => {
    const { page, cursor, finish } = await openHalfLoaded(context);
    for (const left of [3, 2]) {
      await page.keyboard.press("Enter");
      await page.keyboard.press("e");
      await page.getByText("1 message cleared").waitFor();
      await page.getByText(`${left} unread messages`).waitFor();
      assert.equal(await cursor(), "ada");
      await page
        .locator("#toast")
        .evaluate((toast) => (toast.textContent = ""));
    }
    await finish();
    assert.equal(await cursor(), "ada");
  });

  test("a failure on the last sender does not move to another", async (context) => {
    const { page, cursor } = await openHalfLoaded(context, {
      refused: "/messages/batchModify",
    });
    await page.keyboard.press("j");
    assert.equal(await cursor(), "bob");
    await page.keyboard.press("e");
    await page.getByText("Gmail request failed").waitFor();
    assert.equal(await cursor(), "bob");
  });

  test("a dialog acts on the messages it was opened for", async (context) => {
    const { page, finish, record } = await openHalfLoaded(context);
    await page.keyboard.press("u");
    await page.getByText("Unsubscribe and archive 4 messages").waitFor();
    await finish();
    await page.keyboard.press("Enter");
    await page.getByText("Unsubscribed via mailto").waitFor();
    assert.deepEqual(await record(), {
      changes: [adaShown],
      sent: ["To: leave@ada.example"],
    });
  });

  test("a sent unsubscribe is not forgotten when the session ends", async (context) => {
    const { app, page, google, finish, record } = await openHalfLoaded(context);
    await finish();
    await app.evaluate(() => {
      globalThis.rest = globalThis.google.hold(/batchModify/);
    });
    await page.keyboard.press("u");
    await page.getByText("Unsubscribe and archive 20 messages").waitFor();
    await page.keyboard.press("Enter");
    await app.evaluate(() => globalThis.rest.reached);
    await google({ expired: true });
    await app.evaluate(() => globalThis.rest.release());
    await page.getByText("Google ended this session").waitFor();
    await page.getByText("don’t send it again").waitFor();
    assert.deepEqual((await record()).sent, ["To: leave@ada.example"]);
    // Signing in can fail first, and the warning is still true then.
    await google({ expired: false, consent: "decline" });
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    await page.getByText("you declined access").waitFor();
    assert.equal(await page.getByText("don’t send it again").count(), 1);
    // It belongs to that visit, and doesn't come back.
    await page.reload();
    await page.getByText("Connect your Gmail account").waitFor();
    assert.equal(await page.getByText("don’t send it again").count(), 0);
  });

  test("a warning about a sent unsubscribe outlasts a session that ends next", async (context) => {
    const { page, google, finish } = await openHalfLoaded(context, {
      refused: "/messages/batchModify",
    });
    await finish();
    await page.keyboard.press("u");
    await page.getByText("Unsubscribe and archive 20 messages").waitFor();
    await page.keyboard.press("Enter");
    await page.getByText("don’t send it again").waitFor();
    await google({ expired: true });
    await page.keyboard.press("r");
    await page.getByText("Google ended this session").waitFor();
    await page.getByText("don’t send it again").waitFor();
  });

  test("the page waits for an unsubscribe before it asks for sign-in", async (context) => {
    const { app, page, google } = await openHalfLoaded(context);
    // The answer to the action comes later than any other.
    await page.evaluate(() => {
      const { fetch } = window;
      window.fetch = async (path, options) => {
        const response = await fetch(path, options);
        if (path === "/api/action")
          await new Promise((resolve) => (window.deliver = resolve));
        return response;
      };
    });
    await app.evaluate(() => {
      globalThis.rest = globalThis.google.hold(/batchModify/);
    });
    await page.keyboard.press("u");
    await page.getByText("Unsubscribe and archive 4 messages").waitFor();
    await page.keyboard.press("Enter");
    await app.evaluate(() => globalThis.rest.reached);
    const signedOut = page.waitForResponse(
      (response) =>
        /unread\?continue/.test(response.url()) && response.status() === 401,
    );
    await google({ expired: true });
    await app.evaluate(() => globalThis.rest.release());
    await signedOut;
    await page.getByText("waiting for your last action to finish").waitFor();
    await page.waitForFunction(() => window.deliver);
    await page.evaluate(() => window.deliver());
    await page.getByText("Google ended this session").waitFor();
    await page.getByText("don’t send it again").waitFor();
  });

  test("the rest still arrives if the labels do not", async (context) => {
    const { page, finish } = await openHalfLoaded(context, {
      refused: "/labels",
    });
    await finish();
    assert.equal(await page.locator("#total").textContent(), "23");
  });

  test("actions work as soon as mail is in view, before the labels arrive", async (context) => {
    const { page, finish, faults } = await openHalfLoaded(context, {}, false, {
      holdLabels: true,
    });
    await page.keyboard.press("e");
    await page.getByText("4 messages cleared").waitFor();
    await finish();
    assert.deepEqual(faults, []);
  });

  test("labels that arrive while the picker is open appear in it", async (context) => {
    const { page, google, finish } = await openHalfLoaded(context, {}, false, {
      holdLabels: true,
    });
    await google({
      labels: [{ id: "Label_1", name: "Receipts", type: "user" }],
    });
    const options = page.locator("#labelOptions button");
    await page.keyboard.press("l");
    await page.locator("#labelOptions").waitFor({ state: "attached" });
    await page.keyboard.type("e");
    const before = await options.allTextContents();
    await finish();
    await options.filter({ hasText: "Receipts" }).waitFor();
    assert.ok(!before.some((text) => text.includes("Receipts")));
    // What the user has typed stays, and so does their place in the box.
    assert.equal(await page.locator("#labelInput").inputValue(), "e");
    await page.keyboard.type("i");
    assert.equal(await page.locator("#labelInput").inputValue(), "ei");
  });

  test("labels asked for before a refresh can fail without a word", async (context) => {
    const { page, finish, job } = await openHalfLoaded(context);
    await finish();
    await job("loading", "finished");
    await page.evaluate(() => {
      const realFetch = window.fetch;
      const held = new Promise((resolve) => (globalThis.release = resolve));
      let asked = 0;
      window.fetch = async (address, options) => {
        if (address !== "/api/labels" || asked++)
          return realFetch(address, options);
        await held;
        const response = Response.json({ error: "Old news" }, { status: 500 });
        const read = response.json.bind(response);
        response.json = async () => {
          const data = await read();
          // Runs once the page has done all it will do with the answer.
          setTimeout(globalThis.handled);
          return data;
        };
        return response;
      };
    });
    const refresh = async () => {
      const refreshed = page.waitForResponse(/api\/unread$/);
      await page.keyboard.press("r");
      await refreshed;
      await job("loading", "finished");
    };
    await refresh();
    const labelled = page.waitForResponse(/api\/labels$/);
    await refresh();
    await labelled;
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          globalThis.handled = resolve;
          globalThis.release();
        }),
    );
    assert.equal(await page.getByText("Old news").count(), 0);
  });

  test("Enter in the label picker keeps to the name that was typed", async (context) => {
    const { app, page, google, finish } = await openHalfLoaded(
      context,
      {},
      false,
      {
        holdLabels: true,
      },
    );
    const setLabels = (...names) =>
      google({
        labels: names.map((name) => ({ id: name, name, type: "user" })),
      });
    await setLabels("Old Taxes", "Past Taxes 2026", "Taxes 2026");
    const options = page.locator("#labelOptions button");
    await page.keyboard.press("l");
    await page.locator("#labelInput").fill("Taxes");
    assert.deepEqual(await options.allTextContents(), ["Create “Taxes”"]);
    await finish();
    await options.filter({ hasText: "Old Taxes" }).waitFor();
    // Enter presses the first, which must not change under the user's hands.
    assert.equal(await options.first().textContent(), "Create “Taxes”");
    // Typing again puts matches first, as the user can see them, but an exact
    // one comes before all others.
    await page.locator("#labelInput").fill("Taxe");
    assert.equal(await options.first().textContent(), "Old Taxes");
    await page.locator("#labelInput").fill("taxes 2026");
    assert.deepEqual(await options.allTextContents(), [
      "Taxes 2026",
      "Past Taxes 2026",
    ]);

    // The same goes for a label that was first when a refresh brings others.
    await page.keyboard.press("Escape");
    await setLabels("A tax", "Old Taxes");
    await app.evaluate(() => {
      globalThis.rest = globalThis.google.hold(/labels$/);
    });
    const refreshed = page.waitForResponse(/api\/unread$/);
    await page.keyboard.press("r");
    await refreshed;
    await page.locator('#loadingJob[data-state="finished"]').waitFor();
    await page.keyboard.press("l");
    await page.locator("#labelInput").fill("tax");
    assert.equal(await options.first().textContent(), "Old Taxes");
    await app.evaluate(() => globalThis.rest.release());
    await options.filter({ hasText: "A tax" }).waitFor();
    assert.deepEqual(await options.allTextContents(), [
      "Old Taxes",
      "A tax",
      "Create “tax”",
    ]);
  });

  test("new mail does not take the keyboard's place away", async (context) => {
    const { app, page, job } = await openHalfLoaded(context, {}, true);
    await page.getByText("Sorting 7 of 23").waitFor();
    const focused = () =>
      page.evaluate(() => {
        const { activeElement } = document;
        return activeElement?.textContent.replace(/\s+/g, " ").trim();
      });
    const tabTo = async (pattern) => {
      for (let presses = 0; !pattern.test(await focused()); presses++) {
        assert.ok(presses < 40, `Tab reaches ${pattern}`);
        await page.keyboard.press("Tab");
      }
    };
    await tabTo(/^All \d+$/);
    await page.keyboard.press("Tab");
    assert.match(await focused(), /^Important \d+$/);
    await app.evaluate(() => globalThis.rest.release());
    await job("sorting", "finished");
    assert.match(await focused(), /^Important \d+$/);
    // So Enter presses it, rather than opening a message.
    await page.keyboard.press("Enter");
    await page
      .locator('[data-choose="important"][aria-pressed="true"]')
      .waitFor();
    assert.equal(await page.locator(".message.focused").count(), 0);
    await page.keyboard.press("C");

    await tabTo(/^B ?bob/i);
    // Listen first, as the answer can come before the next line runs.
    const refreshed = page.waitForResponse(/api\/unread$/);
    await page.keyboard.press("r");
    await refreshed;
    await job("loading", "finished");
    assert.match(await focused(), /^B ?bob/i);
  });

  test("the focus on a message follows the cursor, not the other way round", async (context) => {
    const { page } = await openHalfLoaded(context);
    const onShow = () =>
      page.evaluate(() => [
        document.activeElement?.closest(".message")?.dataset.message ?? null,
        document.querySelector(".message.focused")?.dataset.message ?? null,
      ]);
    for (let presses = 0; (await onShow())[0] === null; presses++) {
      assert.ok(presses < 40, "Tab reaches a message");
      await page.keyboard.press("Tab");
    }
    assert.deepEqual(await onShow(), ["0", "0"]);
    await page.keyboard.press("j");
    assert.deepEqual(await onShow(), ["1", "1"]);
    // With no message chosen, none may take the cursor back by having focus.
    await page.keyboard.press("Escape");
    assert.deepEqual(await onShow(), [null, null]);
  });

  test("both bars show progress, then ticks", async (context) => {
    const { page, job, finish, faults } = await openHalfLoaded(
      context,
      {},
      true,
    );
    // All seven that have loaded are sorted, but the job is not done.
    await page.getByText("Sorting 7 of 23").waitFor();
    assert.equal(await job("sorting", "running"), "Sorting 7 of 23");
    // Drawing the inbox again must not replace the bars.
    await page.evaluate(() => {
      globalThis.bar = document.querySelector("#loadingJob progress");
    });
    await page.keyboard.press("j");
    assert.equal(
      await page.evaluate(
        () => globalThis.bar === document.querySelector("#loadingJob progress"),
      ),
      true,
    );
    const height = () =>
      page.locator("#progress").evaluate((row) => row.offsetHeight);
    const before = await height();
    await finish();
    assert.match(await job("loading", "finished"), /^✓ Loaded · /);
    assert.equal(await job("sorting", "finished"), "✓ Sorted");
    assert.equal(await height(), before);
    assert.deepEqual(faults, []);
  });

  test("a load that stops says where, and sorting claims no more", async (context) => {
    const { app, google, job } = await openHalfLoaded(context, {}, true);
    await google({ refused: "/messages/ada115" });
    await app.evaluate(() => globalThis.rest.release());
    assert.match(
      await job("loading", "stopped"),
      /^Loading Stopped at \d+ of 23$/,
    );
    assert.equal(await job("sorting", "finished"), "✓ Sorted what loaded");
  });

  test("a failed refresh brings back the finished bar", async (context) => {
    const { page, google, job, finish } = await openHalfLoaded(context);
    await finish();
    const before = await job("loading", "finished");
    await google({ refused: "/messages" });
    await page.keyboard.press("r");
    await page.getByText("Gmail request failed").waitFor();
    assert.equal(await job("loading", "finished"), before);
  });

  test("sorting stops in view if Sift can't ask about it", async (context) => {
    const { page, job } = await openHalfLoaded(context, {}, true);
    await page.getByText("Sorting 7 of 23").waitFor();
    await page.evaluate(() => {
      const realFetch = window.fetch;
      window.fetch = async (address, options) =>
        String(address).startsWith("/api/categories")
          ? Response.json({ error: "No answer" }, { status: 502 })
          : realFetch(address, options);
    });
    assert.match(await job("sorting", "stopped"), /^Sorting Stopped at 7 of/);
  });

  test("the rest still arrives after a refresh fails", async (context) => {
    const { page, finish } = await openHalfLoaded(context);
    await page.evaluate(() => {
      const realFetch = window.fetch;
      window.fetch = async (address, options) => {
        if (address !== "/api/unread") return realFetch(address, options);
        window.fetch = realFetch;
        return Response.json({ error: "Refresh failed" }, { status: 502 });
      };
    });
    await page.keyboard.press("r");
    await page.getByText("Refresh failed").waitFor();
    await finish();
    assert.equal(await page.locator("#total").textContent(), "23");
  });
});
