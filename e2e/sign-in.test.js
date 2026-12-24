import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { desktopClient } from "../test/fake-google.js";
import { file, launch, loadInbox, signIn } from "./launch.js";

suite("signing in", { concurrency: 3 }, () => {
  test("Cancel shows at once, however slow Google is", async (context) => {
    const { app, page } = await launch(context);
    await app.evaluate(() => {
      globalThis.exchange = globalThis.google.hold(/token$/);
    });
    await signIn(page);
    await app.evaluate(() => globalThis.exchange.reached);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Sign in with Google" }).waitFor();
    // The late answer changes nothing.
    await app.evaluate(() => globalThis.exchange.release());
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#inbox").isVisible(), false);
  });

  test("from a client file to the inbox, and out again", async (context) => {
    const { page, faults, openedLinks, grants } = await launch(context);
    const signInButton = page.getByRole("button", {
      name: "Sign in with Google",
    });
    await signInButton.waitFor();
    assert.equal(await signInButton.isDisabled(), true);
    assert.equal(await page.locator("#inbox").isVisible(), false);

    const chooser = page.locator("#clientFile");
    const alert = page.getByRole("alert");
    await chooser.setInputFiles(file("nonsense"));
    await alert.getByText("isn’t a Google OAuth client").waitFor();
    await chooser.setInputFiles(file({ web: desktopClient.installed }));
    await alert.getByText("Desktop app").waitFor();
    assert.equal(await signInButton.isDisabled(), true);
    // The browser logs each refused file. Nothing else should be there.
    assert.equal(faults.splice(0).length, 2);

    await signIn(page);
    await loadInbox(page);
    await page.locator(".group", { hasText: "Ada" }).waitFor();
    assert.equal(await page.locator("#connect").isVisible(), false);
    assert.equal(
      await page.locator("#account").textContent(),
      "someone@example.com",
    );
    await page.keyboard.press("g");
    await page.waitForTimeout(100);
    assert.equal(
      (await openedLinks()).at(-1),
      "https://mail.google.com/mail/?authuser=someone%40example.com#all/18c2",
    );

    await page.locator("#account").click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await signInButton.waitFor();
    assert.equal(await signInButton.isDisabled(), false);
    assert.deepEqual(await grants(), []);
    assert.deepEqual(faults, []);
  });

  test(
    "signed in after a restart, until the client is forgotten",
    { skip: process.platform === "linux" && "needs a secret service" },
    async (context) => {
      const { page, restart } = await launch(context);
      await signIn(page);
      await loadInbox(page);
      await page.locator(".group", { hasText: "Ada" }).waitFor();
      const restarted = await restart();
      await loadInbox(restarted);
      await restarted.locator(".group", { hasText: "Ada" }).waitFor();
      await restarted.locator("#account").click();
      await restarted.getByRole("button", { name: "forget" }).click();
      await restarted.getByText("Create a Google client").waitFor();
      assert.equal(
        await restarted
          .getByRole("button", { name: "Sign in with Google" })
          .isDisabled(),
        true,
      );
    },
  );

  test("each way sign-in can stop leaves a way forward", async (context) => {
    const { page, google, openedLinks } = await launch(context);
    const signInButton = page.getByRole("button", {
      name: "Sign in with Google",
    });
    const alert = page.getByRole("alert");

    await google({ consent: "ignore" });
    await signIn(page);
    await page.getByRole("button", { name: "Cancel" }).click();
    await signInButton.waitFor();
    assert.equal(await alert.count(), 0);

    await google({ consent: "decline" });
    await signInButton.click();
    await alert.getByText("declined").waitFor();

    await google({ consent: "approve", gmailEnabled: false });
    await signInButton.click();
    await alert.getByRole("link", { name: "Gmail API" }).click();
    await page.waitForTimeout(100);
    assert.equal(
      (await openedLinks()).at(-1),
      "https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=personal-mode-app",
    );

    await google({ gmailEnabled: true });
    await signInButton.click();
    await loadInbox(page);
    await page.locator(".group", { hasText: "Ada" }).waitFor();

    // Google ends the session while Sift is open.
    await google({ expired: true });
    await page.keyboard.press("r");
    await alert.getByText("ended this session").waitFor();
    assert.equal(await signInButton.isDisabled(), false);
  });

  test("the sample inbox works from the keyboard alone", async (context) => {
    const { page, faults } = await launch(context);
    const sampleButton = page.getByRole("button", {
      name: "Try a sample inbox",
    });
    await sampleButton.waitFor();
    // Inbox shortcuts do nothing before there is an inbox.
    for (const key of ["e", "l", "u", "z", "?"]) await page.keyboard.press(key);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    const isFocused = (locator) =>
      locator.evaluate((element) => element === document.activeElement);
    for (let presses = 0; !(await isFocused(sampleButton)); presses++) {
      assert.ok(presses < 15, "the button is reachable with Tab");
      await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Enter");
    // Loading takes one more press, as its button has the focus.
    await page.getByRole("button", { name: "Load my inbox" }).waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".group").first().waitFor();
    assert.equal(await page.locator("#account").textContent(), "Sample inbox");
    await page.keyboard.press("j");
    await page.keyboard.press("e");
    await page.getByText("7 messages cleared.").waitFor();
    await page.locator("#account").press("Enter");
    await page.getByRole("button", { name: "Connect Gmail" }).press("Enter");
    await sampleButton.waitFor();
    assert.deepEqual(faults, []);
  });
});
