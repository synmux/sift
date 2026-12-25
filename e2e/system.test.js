// How Sift fits in with the system around it.
import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { developmentElectron } from "../scripts/development-electron.js";
import { launch, openSample } from "./launch.js";

const run = promisify(execFile);

/** Wait for a change that nothing announces. */
async function until(check, description) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(`Timed out: ${description}`);
}

/** Choose a menu item by its label. */
const chooseMenuItem = (app, label) =>
  app.evaluate(({ Menu }, wanted) => {
    const items = Menu.getApplicationMenu().items.flatMap(
      ({ submenu }) => submenu?.items ?? [],
    );
    items.find((item) => item.label === wanted).click();
  }, label);

suite("Sift on the desktop", { concurrency: 3 }, () => {
  test(
    "macOS shows a source build as Sift, with Sift's icon",
    { skip: process.platform !== "darwin" && "only macOS uses bundles" },
    async (context) => {
      const executablePath = await developmentElectron();
      const { app, page, faults } = await launch(context, { executablePath });
      await page.getByText("Try a sample inbox").waitFor();
      assert.equal(await app.evaluate(({ app }) => app.isPackaged), false);
      // What the Dock and the menu bar call the running app.
      const script = `ObjC.import("AppKit");
        const app = $.NSRunningApplication
          .runningApplicationWithProcessIdentifier(${app.process().pid});
        const icon = $.NSBitmapImageRep.imageRepWithData(
          app.icon.TIFFRepresentation);
        // Above the waves, where Sift's icon is plain lime.
        const colour = icon
          .colorAtXY(icon.pixelsWide / 2, Math.round(icon.pixelsHigh / 5))
          .colorUsingColorSpace($.NSColorSpace.sRGBColorSpace);
        JSON.stringify({
          name: app.localizedName.js,
          id: app.bundleIdentifier.js,
          green: colour.greenComponent,
          blue: colour.blueComponent,
        });`;
      const { stdout } = await run("osascript", [
        "-l",
        "JavaScript",
        "-e",
        script,
      ]);
      const { name, id, green, blue } = JSON.parse(stdout);
      assert.deepEqual([name, id], ["Sift", "as.syn.sift.dev"]);
      assert.ok(green > 0.8 && blue < 0.4, `Not Sift's icon: ${stdout}`);
      const contents = resolve(executablePath, "../..");
      await run("plutil", ["-lint", `${contents}/Info.plist`]);
      const icon = await run("sips", [
        ...["-g", "format", "-g", "pixelWidth"],
        `${contents}/Resources/sift.icns`,
      ]);
      assert.match(icon.stdout, /format: icns/);
      assert.match(icon.stdout, /pixelWidth: 1024/);
      assert.deepEqual(faults, []);
    },
  );

  test("the window's surroundings follow Sift's theme", async (context) => {
    const sift = await launch(context);
    const surroundings = () =>
      sift.app.evaluate(({ BrowserWindow, nativeTheme }) => [
        nativeTheme.themeSource,
        BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(),
      ]);
    assert.deepEqual(await surroundings(), ["dark", "#1e1e2e"]);
    await sift.page.getByText("Try a sample inbox").waitFor();
    await sift.page.keyboard.press("t");
    await until(
      async () => (await surroundings())[0] === "light",
      "the theme turns light",
    );
    assert.deepEqual(await surroundings(), ["light", "#fcfcfc"]);
    // If a theme can't be saved, the page returns to the saved one when it is
    // loaded again, and the window has to go with it.
    await sift.app.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = "dark";
    });
    await sift.page.reload();
    assert.deepEqual(await surroundings(), ["light", "#fcfcfc"]);
    const page = await sift.restart();
    await page.getByText("Try a sample inbox").waitFor();
    assert.deepEqual(await surroundings(), ["light", "#fcfcfc"]);
  });

  test("the window opens where it was left", async (context) => {
    const sift = await launch(context);
    const bounds = () =>
      sift.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getBounds(),
      );
    await sift.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({
        x: 60,
        y: 70,
        width: 700,
        height: 500,
      }),
    );
    const left = await bounds();
    assert.equal(left.width, 700);
    // Electron saves the place a moment after the window comes to rest.
    await delay(1000);
    await sift.restart();
    assert.deepEqual(await bounds(), left);
  });

  test("the menu opens AI settings, but never over another dialog", async (context) => {
    const { app, page, faults } = await launch(context);
    const dialog = page.locator("#dialog");
    const settings = dialog.getByRole("heading", {
      name: "Sort mail into categories",
    });
    /** Choose the item, and count the presses that reach the page's button. */
    const pressesFromMenu = async () => {
      await page.evaluate(() => {
        globalThis.presses = 0;
        document
          .querySelector("#aiSettings")
          .addEventListener("click", () => globalThis.presses++);
      });
      await chooseMenuItem(app, "AI Settings…");
      // Scripts run in the order they are sent, so the menu's has finished.
      return app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
          "globalThis.presses",
        ),
      );
    };
    // The sign-in screen has no settings to open.
    await page.getByText("Try a sample inbox").waitFor();
    assert.equal(await pressesFromMenu(), 0);
    await openSample(page);
    await page.keyboard.press("?");
    await dialog.getByText("Show shortcuts").waitFor();
    assert.equal(await pressesFromMenu(), 0);
    await page.keyboard.press("Escape");
    await chooseMenuItem(app, "AI Settings…");
    await settings.waitFor();
    // On macOS, the menu can open a window that has yet to choose its screen.
    const loaded = page.waitForEvent("load");
    await app.evaluate(({ BrowserWindow, Menu }) => {
      const [{ webContents }] = BrowserWindow.getAllWindows();
      // By then the old page, with its open dialog, has gone.
      webContents.once("did-navigate", () =>
        Menu.getApplicationMenu()
          .items.flatMap(({ submenu }) => submenu?.items ?? [])
          .find(({ label }) => label === "AI Settings…")
          .click(),
      );
      webContents.reload();
    });
    await loaded;
    await settings.waitFor();
    assert.deepEqual(faults, []);
  });
});
