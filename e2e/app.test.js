import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { launch, loadInbox, openSample } from "./launch.js";

/** Start Sift with the sample inbox open. */
async function launchSample(context) {
  const sift = await launch(context);
  await openSample(sift.page);
  await loadInbox(sift.page);
  return sift;
}

// Each test starts its own app with its own profile, so they can overlap.
suite("the app", { concurrency: 3 }, () => {
  test("the app is isolated from the system and the network", async (context) => {
    const { app, page, profile } = await launchSample(context);
    assert.equal(page.url(), "app://sift/");
    assert.equal(
      await app.evaluate(({ app }) => app.getPath("userData")),
      profile,
    );
    assert.match(
      await readFile(join(profile, "logs", "sift.log"), "utf8"),
      /Sift window ready/,
    );
    assert.deepEqual(
      await page.evaluate(() => [typeof require, typeof process]),
      ["undefined", "undefined"],
    );
    assert.equal(
      await page.evaluate(() =>
        fetch("https://example.com/").then(
          () => "allowed",
          () => "blocked",
        ),
      ),
      "blocked",
    );
    assert.equal(
      await page.evaluate(() =>
        fetch("app://elsewhere/").then(
          ({ status }) => status,
          () => "blocked",
        ),
      ),
      "blocked",
    );
    assert.equal(
      await page.evaluate(() => Notification.requestPermission()),
      "denied",
    );
    // macOS checks spelling itself, so Electron downloads nothing there.
    if (process.platform !== "darwin")
      assert.deepEqual(
        await app.evaluate(({ session }) =>
          session.defaultSession.getSpellCheckerLanguages(),
        ),
        [],
      );
    await page.evaluate(() => {
      location.href = "https://example.com/";
    });
    await page.waitForTimeout(200);
    assert.equal(page.url(), "app://sift/");
  });

  test("the keyboard clears, undoes, labels and stars", async (context) => {
    const { page, faults } = await launchSample(context);
    const total = page.locator("#total");
    assert.equal(await total.textContent(), "40");
    await page.keyboard.press("j");
    await page.keyboard.press("e");
    await page.getByText("7 messages cleared.").waitFor();
    assert.equal(await total.textContent(), "33");
    await page.keyboard.press("z");
    await page.getByText("Action undone.").waitFor();
    await page.waitForFunction(
      () => document.querySelector("#total").textContent === "40",
    );
    await page.keyboard.press("l");
    await page
      .getByRole("textbox", { name: "Find or create a label" })
      .fill("Later on");
    await page.keyboard.press("Enter");
    await page
      .locator(".message-labels", { hasText: "Later on" })
      .first()
      .waitFor();
    // Sift ignores actions until the last one is saved.
    await page.getByText(/labelled/).waitFor();
    await page.keyboard.press("s");
    await page.getByText(/★/).first().waitFor();
    // Enter explores the sender, even straight after clicking a button.
    await page.getByRole("button", { name: "Star" }).click();
    await page.getByText(/starred/).waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".message.focused").waitFor();
    assert.deepEqual(faults, []);
  });

  test("Enter presses the sender that has the focus, then opens their mail", async (context) => {
    const { page } = await launchSample(context);
    const senders = () =>
      page.evaluate(() => [
        document.activeElement?.closest(".group")?.dataset.index ?? null,
        document.querySelector(".group.active")?.dataset.index ?? null,
      ]);
    for (let presses = 0; (await senders())[0] !== "2"; presses++) {
      assert.ok(presses < 40, "Tab reaches the third sender");
      await page.keyboard.press("Tab");
    }
    assert.deepEqual(await senders(), ["2", "0"]);
    await page.keyboard.press("Enter");
    assert.deepEqual(await senders(), ["2", "2"]);
    assert.equal(await page.locator(".message.focused").count(), 0);
    // The focus goes along, or Enter would press the sender left behind.
    await page.keyboard.press("j");
    assert.deepEqual(await senders(), ["3", "3"]);
    await page.keyboard.press("Enter");
    await page.locator(".message.focused").waitFor();
    assert.deepEqual(await senders(), ["3", "3"]);
  });

  test("a label stays on the mail if the list of labels can't reload", async (context) => {
    const { page } = await launchSample(context);
    await page.evaluate(() => {
      const realFetch = window.fetch;
      window.fetch = async (address, options) =>
        String(address) === "/api/labels"
          ? Response.json({ error: "Try later" }, { status: 500 })
          : realFetch(address, options);
    });
    await page.keyboard.press("l");
    await page
      .getByRole("textbox", { name: "Find or create a label" })
      .fill("Later on");
    await page.keyboard.press("Enter");
    await page.getByText("The label was applied, but").waitFor();
    const labelled = page.locator(".message-labels", { hasText: "Later on" });
    assert.equal(await labelled.count(), 12);
    await page.locator("#undoToast").click();
    await labelled.first().waitFor({ state: "detached" });
  });

  test("a list of labels that fails late leaves the next action's toast alone", async (context) => {
    const { page } = await launchSample(context);
    await page.evaluate(() => {
      const realFetch = window.fetch;
      window.fetch = async (address, options) => {
        if (String(address) !== "/api/labels")
          return realFetch(address, options);
        await new Promise((resolve) => (globalThis.failLabels = resolve));
        return Response.json({ error: "Too late" }, { status: 500 });
      };
    });
    await page.keyboard.press("l");
    await page
      .getByRole("textbox", { name: "Find or create a label" })
      .fill("Later on");
    await page.keyboard.press("Enter");
    await page.getByText("12 messages labelled.").waitFor();
    await page.keyboard.press("s");
    await page.getByText("12 messages starred.").waitFor();
    await page.evaluate(() => globalThis.failLabels());
    // Time enough for the failure to be shown, if it were going to be.
    await page.waitForTimeout(200);
    assert.match(await page.locator("#toast").innerText(), /starred/);
  });

  const lateFailures = [
    { next: "one", keys: ["j", "Enter"] },
    { next: "time it is open", keys: ["Escape", "Enter"] },
  ];
  for (const { next, keys } of lateFailures)
    test(`a preview that fails late leaves the next ${next} alone`, async (context) => {
      const { page } = await launchSample(context);
      await page.evaluate(() => {
        const realFetch = window.fetch;
        let isFirst = true;
        window.fetch = async (address, options) => {
          if (!String(address).startsWith("/api/message/") || !isFirst)
            return realFetch(address, options);
          isFirst = false;
          await new Promise((resolve) => (globalThis.failFirst = resolve));
          return Response.json({ error: "Too late" }, { status: 500 });
        };
      });
      for (const key of ["Enter", "Enter", ...keys])
        await page.keyboard.press(key);
      await page.locator(".message pre", { hasText: "Hello" }).waitFor();
      await page.evaluate(() => globalThis.failFirst());
      // Time enough for the failure to be shown, if it were going to be.
      await page.waitForTimeout(200);
      assert.match(await page.locator(".message pre").innerText(), /Hello/);
    });

  test("moving through messages keeps the focused one in view", async (context) => {
    const { page } = await launchSample(context);
    await page.keyboard.press("Enter");
    // Holding the key down still moves.
    for (let count = 0; count < 11; count++) await page.keyboard.down("j");
    await page.keyboard.up("j");
    const focused = page.locator(".message.focused");
    assert.equal(await focused.getAttribute("data-message"), "11");
    const isInView = await focused.evaluate(
      (element) =>
        new Promise((resolve) =>
          new IntersectionObserver(([{ intersectionRatio }]) =>
            resolve(intersectionRatio > 0.9),
          ).observe(element),
        ),
    );
    assert.equal(isInView, true);
  });

  test("a key held down acts once", async (context) => {
    const { page } = await launchSample(context);
    const total = page.locator("#total");
    await page.keyboard.down("e");
    await page.getByText("12 messages cleared.").waitFor();
    // Playwright marks each of these as a repeat, as the key is still down.
    for (let count = 0; count < 3; count++) {
      await page.keyboard.down("e");
      await page.waitForTimeout(100);
    }
    await page.keyboard.up("e");
    assert.equal(await total.textContent(), "28");
    const theme = () =>
      page.evaluate(() => document.documentElement.dataset.theme);
    const before = await theme();
    for (let count = 0; count < 2; count++) await page.keyboard.down("t");
    await page.keyboard.up("t");
    assert.notEqual(await theme(), before);
    // Nor can it choose from the labels it has just listed.
    await page.locator('[data-action="label"]').focus();
    await page.keyboard.down("Enter");
    await page.locator(".label-option").first().waitFor();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(200);
    await page.keyboard.up("Enter");
    assert.equal(await page.locator("#dialog").isVisible(), true);
    await page.keyboard.press("Escape");
    // Nor can it press the button that a dialog starts on.
    await page.locator("#account").focus();
    await page.keyboard.down("Enter");
    await page.locator("#dialog button:focus").waitFor();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(200);
    await page.keyboard.up("Enter");
    assert.equal(await page.locator("#dialog").isVisible(), true);
    assert.equal(
      await page.evaluate(() => document.body.dataset.screen),
      "inbox",
    );
    await page.keyboard.press("Escape");
    // Nor can it answer the question it has just raised.
    await page.locator('[data-action="unsubscribe"]').focus();
    await page.keyboard.down("Enter");
    await page.getByText("Leave a little noise behind?").waitFor();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(200);
    await page.keyboard.up("Enter");
    assert.equal(await page.locator("#dialog").isVisible(), true);
    assert.equal(await total.textContent(), "28");
  });

  test("selected senders can be acted on while a filter hides them", async (context) => {
    const { page } = await launchSample(context);
    const done = page.locator('[data-action="done"]');
    const filter = page.locator("#filter");
    await filter.fill("nothing has this in it");
    await page.getByText("Your other mail is hidden from this view").waitFor();
    assert.equal(await done.isDisabled(), true);
    await filter.fill("");
    await filter.press("Escape");
    await page.keyboard.press("x");
    await filter.fill("nothing has this in it");
    await page.getByText("Actions apply to 1 selected senders").waitFor();
    await done.click();
    await page.getByText("12 messages cleared.").waitFor();
  });

  test("a page that stops is loaded again, but not for ever", async (context) => {
    const { app, page, profile } = await launchSample(context);
    const closed = once(app.process(), "exit");
    const stopPage = () =>
      app.evaluate(({ BrowserWindow }) => {
        const [{ webContents }] = BrowserWindow.getAllWindows();
        const loaded = new Promise((resolve) =>
          webContents.once("did-finish-load", resolve),
        );
        webContents.forcefullyCrashRenderer();
        return loaded;
      });
    for (let count = 0; count < 3; count++) await stopPage();
    assert.equal(page.isClosed(), false);
    // The app ends before it can answer this one.
    stopPage().catch(() => {});
    const [code] = await closed;
    assert.equal(code, 1);
    assert.match(
      await readFile(join(profile, "logs", "sift.log"), "utf8"),
      /Sift stopped unexpectedly.*The page keeps stopping/,
    );
  });

  test("an unsubscribe page opens in the browser, and nothing else can", async (context) => {
    const { page, openedLinks } = await launchSample(context);
    await page.locator(".group", { hasText: "Field Notes" }).click();
    await page.keyboard.press("u");
    await page.keyboard.press("Enter");
    await page.getByText("Finish unsubscribing in your browser").waitFor();
    await page.evaluate(() => {
      for (const link of [
        "file:///etc/passwd",
        "smb://server/share",
        "mailto:a@b.example",
      ])
        window.open(link, "_blank", "noopener");
    });
    await page.waitForTimeout(200);
    assert.deepEqual(await openedLinks(), [
      "https://news.example/unsubscribe/3",
    ]);
  });
});
