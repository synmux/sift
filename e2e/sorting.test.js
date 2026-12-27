import { suite, test } from "node:test";
import assert from "node:assert/strict";
import {
  launch,
  loadInbox,
  openSample,
  signIn,
  turnOnSorting,
} from "./launch.js";

/** Open the sample inbox and load it, from whatever the page shows. */
async function enterSample(page) {
  await openSample(page);
  await loadInbox(page);
}

/**
 * Start Sift with the sample inbox, and Ollama running or not.
 *
 * @param {import("node:test").TestContext} context
 * @param {object} [options]
 * @param {boolean} [options.ollama]
 * @param {boolean} [options.sorting] Whether to turn sorting on, with an
 *   Ollama language model.
 * @param {boolean} [options.load] Whether to ask for the mail.
 */
async function launchSample(
  context,
  { ollama = true, sorting = true, load = true } = {},
) {
  const sift = await launch(context);
  const { app, page } = sift;
  await app.evaluate((_electron, running) => {
    globalThis.models.ollama = running;
    // Each sender has mail of both kinds.
    const categoryOf = (subject) =>
      / · /.test(subject) ? "bulk" : "important";
    globalThis.models.answer = (emails) =>
      JSON.stringify(
        Object.fromEntries(
          emails.map(({ number, subject }) => [number, categoryOf(subject)]),
        ),
      );
    globalThis.models.decide = ({ subject }) => categoryOf(subject);
  }, ollama);
  await openSample(page);
  if (sorting) await turnOnSorting(page);
  if (load) await loadInbox(page);
  return {
    ...sift,
    view: (name) =>
      page.locator("#categories").getByRole("button", { name }).first(),
    prompts: () =>
      app.evaluate(() => globalThis.models.prompts.map(({ to }) => to)),
  };
}

suite("before the inbox loads", { concurrency: 3 }, () => {
  test("nothing loads until the user asks", async (context) => {
    const { page, view, prompts, faults } = await launchSample(context, {
      load: false,
    });
    // Time enough for a load that should not have started.
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".group").count(), 0);
    assert.equal(await page.locator("#progress").isVisible(), false);
    assert.deepEqual(await prompts(), []);
    const load = page.getByRole("button", { name: "Load my inbox" });
    const isFocused = () =>
      load.evaluate((element) => element === document.activeElement);
    assert.equal(await isFocused(), true);
    // Keys that redraw the list must leave the focus where it is.
    for (const key of ["j", "Escape"]) await page.keyboard.press(key);
    assert.equal(await isFocused(), true);
    await page.keyboard.press("Enter");
    await view("Important 8").waitFor();
    assert.deepEqual(faults, []);
  });

  test("saving AI settings before loading does not load", async (context) => {
    const { app, page, google, faults } = await launch(context);
    const listings = () => app.evaluate(() => globalThis.google.listings);
    await google({ consent: "approve" });
    await signIn(page);
    await page
      .locator("#groups")
      .getByRole("button", { name: "AI settings" })
      .click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#dialog").waitFor({ state: "hidden" });
    // Time enough for a load that should not have started.
    await page.waitForTimeout(500);
    assert.equal(await listings(), 0);
    assert.equal(await page.locator(".group").count(), 0);
    await loadInbox(page);
    assert.ok((await listings()) > 0);
    assert.deepEqual(faults, []);
  });

  test("a failed first load can be tried again from the keyboard", async (context) => {
    const { page, google } = await launch(context);
    await signIn(page);
    const load = page.getByRole("button", { name: "Load my inbox" });
    await load.waitFor();
    await google({ refused: "/messages" });
    await page.keyboard.press("Enter");
    await page.getByText("Gmail request failed").waitFor();
    await load.waitFor();
    assert.equal(
      await load.evaluate((element) => element === document.activeElement),
      true,
    );
    // Saving settings now loads in view, not behind the ready state.
    await google({ refused: null });
    await page.keyboard.press(",");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator(".group", { hasText: "Ada" }).waitFor();
  });

  test("the AI settings button opens the settings", async (context) => {
    const { page, faults } = await launchSample(context);
    await page.locator(".header-actions #aiSettings").click();
    await page.locator("#sortingForm").waitFor();
    assert.deepEqual(faults, []);
  });
});

suite("categories", { concurrency: 3 }, () => {
  test("sorting is off until an engine is chosen", async (context) => {
    const { page, view, prompts, faults } = await launchSample(context, {
      sorting: false,
      load: false,
    });
    const off = page.getByLabel("Off", { exact: true });
    const save = async () => {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.locator("#dialog").waitFor({ state: "hidden" });
    };
    await page.keyboard.press(",");
    assert.equal(await off.isChecked(), true);
    assert.equal(await page.locator("[data-provider]:visible").count(), 0);
    assert.equal(await page.locator("#disclosure:visible").count(), 0);
    await page.keyboard.press("Escape");

    await loadInbox(page);
    // Time enough for sorting that should not have started.
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#categories").isVisible(), false);
    assert.equal(await page.locator("#loadingJob").isVisible(), true);
    assert.equal(await page.locator("#sortingJob").isVisible(), false);
    assert.deepEqual(await prompts(), []);

    await page.keyboard.press(",");
    await page.getByLabel("Ollama language model, on this computer").check();
    await save();
    await view("Important 8").waitFor();

    await page.keyboard.press(",");
    await off.check();
    await save();
    await page.locator("#categories").waitFor({ state: "hidden" });
    assert.deepEqual(faults, []);
  });

  test("an action in a category leaves the sender's other mail alone", async (context) => {
    const { page, view, faults } = await launchSample(context);
    await view("Important 8").waitFor();
    await page.keyboard.press("c");
    await page.getByText("1 unread message", { exact: true }).waitFor();
    await page.keyboard.press("e");
    await page.getByText("1 message cleared.").waitFor();
    assert.equal(await page.locator("#total").textContent(), "39");
    // The same goes for selected senders.
    await page.keyboard.press("x");
    await page.keyboard.press("j");
    await page.keyboard.press("x");
    await page.keyboard.press("e");
    await page.getByText("2 messages cleared.").waitFor();
    await view("Important 5").waitFor();
    await view("Bulk 32").waitFor();
    assert.deepEqual(faults, []);
  });

  test("failed messages are counted on a button that tries them again", async (context) => {
    const { app, page, view, prompts, faults } = await launchSample(context, {
      load: false,
    });
    await app.evaluate(() => {
      const { models } = globalThis;
      globalThis.goodAnswer = models.answer;
      models.answer = (emails) =>
        globalThis.goodAnswer(
          emails.filter(({ subject }) => / · /.test(subject)),
        );
    });
    await loadInbox(page);
    const finished = page.locator('#sortingJob[data-state="finished"]');
    const retry = page.getByRole("button", { name: "Retry 8 failed messages" });
    await finished.waitFor();
    await retry.waitFor();
    await view("Important 0").waitFor();
    // A refresh leaves them be, as asking again could cost money.
    const asked = (await prompts()).length;
    const answered = page.waitForResponse(/categories/);
    await page.keyboard.press("r");
    await answered;
    await finished.waitFor();
    assert.equal((await prompts()).length, asked);
    await app.evaluate(() => {
      globalThis.models.answer = globalThis.goodAnswer;
    });
    await retry.click();
    await view("Important 8").waitFor();
    await finished.waitFor();
    assert.equal(await page.locator("#retryFailed").isVisible(), false);
    assert.deepEqual(faults, []);
  });

  test("without Ollama, Sift says so and works as before", async (context) => {
    const { page, faults } = await launchSample(context, { ollama: false });
    await page.getByText("Ollama isn’t running").waitFor();
    await page.locator("#sortingJob").getByText("Stopped at 0 of 40").waitFor();
    await page.keyboard.press("e");
    await page.getByText("12 messages cleared.").waitFor();
    // Writing the same text again could make a screen reader repeat it.
    await page.evaluate(() => {
      globalThis.rewrites = 0;
      new MutationObserver((changes) => {
        globalThis.rewrites += changes.length;
      }).observe(document.querySelector("#sortingStatus"), {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    for (const key of ["j", "j", "k"]) await page.keyboard.press(key);
    assert.equal(await page.evaluate(() => globalThis.rewrites), 0);
    assert.deepEqual(faults, []);
  });

  test("the tick goes until sorting has seen the refreshed mail", async (context) => {
    const { page, view } = await launchSample(context);
    await view("Important 8").waitFor();
    const job = (name, state) =>
      page.locator(`#${name}Job[data-state="${state}"]`).waitFor();
    await job("sorting", "finished");
    await page.evaluate(() => {
      const realFetch = window.fetch;
      const held = new Promise((resolve) => (globalThis.release = resolve));
      window.fetch = async (address, options) => {
        if (String(address).startsWith("/api/categories")) await held;
        return realFetch(address, options);
      };
    });
    const refreshed = page.waitForResponse(/api\/unread$/);
    await page.keyboard.press("r");
    await refreshed;
    await job("loading", "finished");
    await job("sorting", "running");
    await page.evaluate(() => globalThis.release());
    await job("sorting", "finished");
  });

  test("mail goes to Claude only after the user agrees", async (context) => {
    const { page, view, prompts, faults } = await launchSample(context, {
      ollama: false,
    });
    await page.getByText("Ollama isn’t running").waitFor();
    await page.keyboard.press(",");
    await page.getByLabel("Claude, from Anthropic").check();
    await page
      .getByText("Sift will send Anthropic the sender, subject and preview")
      .waitFor();
    assert.match(
      await page.locator("#disclosure:visible").innerText(),
      /GitHub notification.*project is your own.*sorting preferences/,
    );
    assert.deepEqual(await prompts(), []);
    await page.getByLabel("API key", { exact: true }).fill("sk-ant-test");
    await page
      .getByRole("button", { name: "Agree and send mail to Claude" })
      .click();
    await view("Important 8").waitFor();
    assert.ok((await prompts()).every((to) => to === "claude"));
    // Turning it off from the same place removes the categories.
    await page.keyboard.press(",");
    await page.getByLabel("Off", { exact: true }).check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#categories").waitFor({ state: "hidden" });
    assert.deepEqual(
      faults.filter((fault) => !/status of 400/.test(fault)),
      [],
    );
  });

  test("a key is forgotten only while its box is on show", async (context) => {
    const { page } = await launchSample(context);
    const saved = () =>
      page.evaluate(
        async () => (await (await fetch("/api/sorting")).json()).hasClaudeKey,
      );
    const save = async (name) => {
      await page.getByRole("button", { name, exact: true }).click();
      await page.locator("#dialog").waitFor({ state: "hidden" });
    };
    await page.keyboard.press(",");
    await page.getByLabel("Claude, from Anthropic").check();
    await page.getByLabel("API key", { exact: true }).fill("sk-ant-test");
    await save("Agree and send mail to Claude");
    assert.equal(await saved(), true);
    await page.keyboard.press(",");
    await page.getByLabel("Forget the saved key, and stop").check();
    await page.getByLabel("Ollama language model, on this computer").check();
    await save("Save");
    assert.equal(await saved(), true);
    await page.keyboard.press(",");
    await page.getByLabel("Claude, from Anthropic").check();
    await page.getByLabel("Forget the saved key, and stop").check();
    await save("Save");
    assert.equal(await saved(), false);
  });

  test("mail goes to TypeSafe only after the user agrees", async (context) => {
    const { page, view, prompts, faults } = await launchSample(context, {
      ollama: false,
    });
    await page.getByText("Ollama isn’t running").waitFor();
    await page.keyboard.press(",");
    await page.getByLabel("Jev, from TypeSafe").check();
    await page
      .getByText("Sift will send TypeSafe the sender, subject and preview")
      .waitFor();
    assert.match(
      await page.locator("#disclosure:visible").innerText(),
      /GitHub notification.*project is your own.*sorting preferences/,
    );
    assert.deepEqual(await prompts(), []);
    await page.getByLabel("Jev API key").fill("jev-test");
    await page
      .getByRole("button", { name: "Agree and send mail to TypeSafe" })
      .click();
    await view("Important 8").waitFor();
    const sent = await prompts();
    assert.ok(sent.length > 0);
    assert.ok(sent.every((to) => to === "jev"));
    // Turning it off from the same place removes the categories.
    await page.keyboard.press(",");
    await page.getByLabel("Off", { exact: true }).check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#categories").waitFor({ state: "hidden" });
    assert.deepEqual(
      faults.filter((fault) => !/status of 400/.test(fault)),
      [],
    );
  });

  test("the decision engine sorts the sample inbox", async (context) => {
    const { app, page, view, prompts, faults } = await launchSample(context, {
      ollama: false,
    });
    await page.getByText("Ollama isn’t running").waitFor();
    await app.evaluate(() => {
      globalThis.models.ollama = true;
    });
    await page.keyboard.press(",");
    await page.getByLabel("Ollama decision model, on this computer").check();
    assert.equal(
      await page.getByLabel("Decision model", { exact: true }).inputValue(),
      "pplx-decider-flash:4b",
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await view("Important 8").waitFor();
    const sent = await prompts();
    assert.ok(sent.length > 0);
    assert.ok(sent.every((to) => to === "ollama-decision"));
    assert.deepEqual(faults, []);
  });

  test("LM Studio can be chosen, and Sift says when it isn't open", async (context) => {
    const { app, page, view, prompts, faults } = await launchSample(context);
    await view("Important 8").waitFor();
    // Unlike the others, a fake LM Studio can't stand in for the real one here,
    // as Sift reaches it with LM Studio's own SDK.
    await app.evaluate(() => {
      globalThis.models.prompts = [];
    });
    await page.keyboard.press(",");
    await page.getByLabel("LM Studio language model, on this computer").check();
    const name = page.getByLabel("LM Studio model", { exact: true });
    assert.equal(await name.inputValue(), "google/gemma-4-e4b-qat");
    assert.equal(await page.locator("#disclosure").isVisible(), false);
    await name.fill(" qwen/qwen4-35b-a3b ");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("LM Studio isn’t open").waitFor();
    assert.deepEqual(await prompts(), [], "Ollama doesn't take its place");
    await page.keyboard.press(",");
    await page.locator("#sortingForm").waitFor();
    assert.equal(await name.inputValue(), "qwen/qwen4-35b-a3b");
    assert.deepEqual(faults, []);
  });

  test("a language model on this computer thinks first only if the user says so", async (context) => {
    const { app, page, view, faults } = await launchSample(context);
    await view("Important 8").waitFor();
    /** Whether the latest request to Ollama told the model not to think. */
    const isToldNotToThink = () =>
      app.evaluate(() => globalThis.models.prompts.at(-1).body.think === false);
    assert.equal(await isToldNotToThink(), true);
    const box = page.getByLabel("Let the model think first");
    const open = async () => {
      await page.keyboard.press(",");
      await page.locator("#sortingForm").waitFor();
    };
    await open();
    assert.equal(await box.isChecked(), false);
    // It's one setting, on show for the engines that it changes.
    for (const [engine, isShown] of /** @type {const} */ ([
      ["Off", false],
      ["Ollama decision model, on this computer", false],
      ["Claude, from Anthropic", false],
      ["Jev, from TypeSafe", false],
      ["LM Studio language model, on this computer", true],
      ["Ollama language model, on this computer", true],
    ])) {
      await page.getByLabel(engine, { exact: true }).check();
      assert.equal(await box.isVisible(), isShown, engine);
    }
    await box.check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#dialog").waitFor({ state: "hidden" });
    await page.locator('#sortingJob[data-state="finished"]').waitFor();
    await view("Important 8").waitFor();
    assert.equal(await isToldNotToThink(), false);
    await open();
    assert.equal(await box.isChecked(), true);
    assert.deepEqual(faults, []);
  });

  test("LM Studio's API token is off until its box is ticked", async (context) => {
    const { page, view, faults } = await launchSample(context);
    await view("Important 8").waitFor();
    const isSaved = () =>
      page.evaluate(
        async () =>
          (await (await fetch("/api/sorting")).json()).hasLmStudioToken,
      );
    const save = async () => {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.locator("#dialog").waitFor({ state: "hidden" });
    };
    const open = async () => {
      await page.keyboard.press(",");
      await page.locator("#sortingForm").waitFor();
    };
    const engine = page.getByLabel("LM Studio language model, on this");
    const other = page.getByLabel("Ollama language model, on this computer");
    const box = page.getByLabel("LM Studio asks for an API token");
    const token = page.getByLabel("LM Studio API token", { exact: true });
    await open();
    await engine.check();
    assert.equal(await box.isChecked(), false);
    assert.equal(await token.isVisible(), false);
    await save();
    assert.equal(await isSaved(), false);
    // Ticking the box without a token saves nothing.
    await open();
    await box.check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.equal(
      await token.evaluate((field) => field.matches(":focus:invalid")),
      true,
    );
    assert.equal(await isSaved(), false);
    await token.fill("sk-lm-nonsense");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("That doesn’t look like an LM Studio API").waitFor();
    // Another engine is a way out, whatever is in the hidden field.
    await other.check();
    await save();
    assert.equal(await isSaved(), false);
    // But a good one is kept, as LM Studio won't show it again.
    await open();
    await engine.check();
    await box.check();
    await token.fill("sk-lm-abcdEFGH:abcdefghijKLMNOP1234");
    await other.check();
    await save();
    assert.equal(await isSaved(), true);
    // It never comes back to the page, and needn't be typed again.
    await open();
    await engine.check();
    assert.equal(await box.isChecked(), true);
    assert.equal(await token.inputValue(), "");
    await save();
    assert.equal(await isSaved(), true);
    // The box counts only while it is on show.
    await open();
    await box.uncheck();
    await other.check();
    await save();
    assert.equal(await isSaved(), true);
    await open();
    await engine.check();
    await box.uncheck();
    assert.equal(await token.isVisible(), false);
    await save();
    assert.equal(await isSaved(), false);
    assert.deepEqual(
      faults.filter((fault) => !/status of 400/.test(fault)),
      [],
    );
  });

  test("leaving a category through the settings ends its selection", async (context) => {
    const { page, view, faults } = await launchSample(context);
    await view("Important 8").waitFor();
    await page.keyboard.press("c");
    await page.keyboard.press("x");
    await page.getByText("Actions apply to 1 selected senders").waitFor();
    await page.keyboard.press(",");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Actions apply to this sender’s messages").waitFor();
    assert.equal(await page.locator("#total").textContent(), "40");
    assert.deepEqual(faults, []);
  });

  test("Enter unsubscribes only from its own dialog and button", async (context) => {
    const { page, faults } = await launchSample(context);
    // Hold back the settings, so that another dialog opens first.
    await page.evaluate(() => {
      const realFetch = window.fetch;
      window.fetch = async (address, options) => {
        if (String(address).endsWith("/api/sorting"))
          await new Promise((resolve) => setTimeout(resolve, 200));
        return realFetch(address, options);
      };
    });
    await page.keyboard.press(",");
    await page.keyboard.press("u");
    await page.waitForTimeout(500);
    await page.getByText("Leave a little noise behind?").waitFor();
    await page.locator("#closeDialog").focus();
    await page.keyboard.press("Enter");
    await page.locator("#dialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#total").textContent(), "40");
    assert.deepEqual(faults, []);
  });

  test("settings survive a restart", async (context) => {
    const sift = await launchSample(context);
    let { page } = sift;
    /** The sample inbox does not survive a restart, but the settings do. */
    const restartAndOpenSettings = async () => {
      page = await sift.restart();
      await enterSample(page);
      await page.keyboard.press(",");
      await page.locator("#sortingForm").waitFor();
    };
    const save = async (button) => {
      await page.getByRole("button", { name: button, exact: true }).click();
      await page.locator("#dialog").waitFor({ state: "hidden" });
    };

    await page.keyboard.press(",");
    await page.getByLabel("Off", { exact: true }).check();
    await save("Save");
    await restartAndOpenSettings();
    assert.equal(
      await page.getByLabel("Off", { exact: true }).isChecked(),
      true,
    );

    await page.getByLabel("Claude, from Anthropic").check();
    await page.getByLabel("API key", { exact: true }).fill("sk-ant-test");
    await save("Agree and send mail to Claude");
    await restartAndOpenSettings();
    const { persistent } = await page.evaluate(async () =>
      (await fetch("/api/sorting")).json(),
    );
    assert.equal(
      await page.getByLabel("Claude, from Anthropic").isChecked(),
      true,
    );
    const placeholder = await page
      .getByLabel("API key", { exact: true })
      .getAttribute("placeholder");
    assert.equal(placeholder === "Saved. Type to replace it", persistent);
  });

  test("preferences survive a restart", async (context) => {
    const sift = await launchSample(context);
    let { page } = sift;
    await sift.view("Important 8").waitFor();
    const rules = [
      "Emails from dependabot are never important.",
      "Anything from my bank is <important> & so is </textarea>.",
    ];
    await page.keyboard.press(",");
    const box = page.getByLabel("Your sorting preferences");
    // Typed, so that Enter and the page's shortcut keys meet the textarea.
    await box.pressSequentially(rules[0]);
    await box.press("Enter");
    await box.pressSequentially(rules[1]);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#dialog").waitFor({ state: "hidden" });
    page = await sift.restart();
    await enterSample(page);
    await page.keyboard.press(",");
    const restored = page.getByLabel("Your sorting preferences");
    assert.equal(await restored.inputValue(), rules.join("\n"));
    assert.equal(await restored.getAttribute("maxlength"), "2000");
    assert.deepEqual(sift.faults, []);
  });

  test("agreeing for the sample inbox does not cover a real account", async (context) => {
    const { page, view, prompts } = await launchSample(context);
    await page.keyboard.press(",");
    await page.getByLabel("Claude, from Anthropic").check();
    await page.getByLabel("API key", { exact: true }).fill("sk-ant-test");
    await page
      .getByRole("button", { name: "Agree and send mail to Claude" })
      .click();
    // Ollama's categories stay in view until the agreement is saved, so wait
    // for that first, and then for Claude's.
    await page.locator("#dialog").waitFor({ state: "hidden" });
    await page.locator('#sortingJob[data-state="finished"]').waitFor();
    await view("Important 8").waitFor();
    const before = (await prompts()).filter((to) => to === "claude").length;
    assert.ok(before > 0);
    await page.locator("#account").click();
    await page.getByRole("button", { name: "Connect Gmail" }).click();
    await signIn(page);
    await loadInbox(page);
    await page.getByText("Tea at four").first().waitFor();
    await page.getByText("Sift needs your agreement").waitFor();
    const after = (await prompts()).filter((to) => to === "claude").length;
    assert.equal(after, before);
  });
});
