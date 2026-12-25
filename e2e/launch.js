// Test support only: drives the real app, unpackaged and without a window.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { _electron as electron } from "playwright";
import { desktopClient } from "../test/fake-google.js";

/**
 * Sift's own folder. It must not end in a separator: Playwright puts each
 * argument in quotes on Windows, where a backslash before a quote escapes it.
 * The rest of the command line would then become part of this path.
 */
const appFolder = dirname(import.meta.dirname);

/** A JSON file for the file chooser. */
export const file = (contents) => ({
  name: "client.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(contents)),
});

/** Give Sift the client file and press the sign-in button. */
export async function signIn(page) {
  const button = page.getByRole("button", { name: "Sign in with Google" });
  // The file input works only once this screen is ready.
  await button.waitFor();
  await page.locator("#clientFile").setInputFiles(file(desktopClient));
  await page.getByText("personal-mode-app").waitFor();
  await button.click();
}

/**
 * Show the sample inbox's ready state, from whatever the page shows, without
 * asking for the mail.
 */
export async function openSample(page) {
  await page.evaluate(async () => {
    await fetch("/api/session/demo", { method: "POST" });
  });
  // Not in the call above: a page that reloads itself can go before it answers.
  await page.reload();
  await page.getByText("Sift hasn’t loaded any mail yet").waitFor();
}

/** Ask for the mail, which Sift leaves alone until told to. */
export async function loadInbox(page) {
  await page.getByRole("button", { name: "Load my inbox" }).click();
  await page.locator(".group").first().waitFor();
}

/**
 * Turn sorting on, with the engine already chosen, as it starts off. Call it
 * before the inbox loads.
 */
export async function turnOnSorting(page) {
  await page.evaluate(async () => {
    const settings = await (await fetch("/api/sorting")).json();
    const saved = await fetch("/api/sorting", {
      method: "POST",
      body: JSON.stringify({ ...settings, enabled: true }),
    });
    if (!saved.ok) throw new Error("Could not turn sorting on");
  });
}

/**
 * Start Sift with a profile of its own, a fake Google, and no way to reach the
 * network or the user's browser.
 *
 * @param {import("node:test").TestContext} context
 * @param {object} [options]
 * @param {string} [options.executablePath] An Electron other than the usual.
 */
export async function launch(context, { executablePath } = {}) {
  const profile = await realpath(await mkdtemp(join(tmpdir(), "sift-e2e-")));
  /** Errors the page has reported so far. */
  const faults = [];
  let app;

  /** @param {string[]} [grants] Refresh tokens Google still honours. */
  async function start(grants = []) {
    app = await electron.launch({
      executablePath,
      args: [
        "--require",
        join(import.meta.dirname, "fake-google-preload.cjs"),
        appFolder,
        "--hidden",
        `--user-data-dir=${profile}`,
        // Keep tests out of the real Keychain or keyring.
        "--use-mock-keychain",
        "--password-store=basic",
        ...(process.env.CI && process.platform === "linux"
          ? ["--no-sandbox"]
          : []),
      ],
      env: {
        ...process.env,
        SIFT_LOG_LEVEL: "info",
        NO_COLOR: "1",
        FAKE_GOOGLE_GRANTS: JSON.stringify(grants),
      },
      // macOS checks an app it has not seen before, which can take a while.
      timeout: executablePath ? 90_000 : 20_000,
    });
    const page = await app.firstWindow();
    // Generous, because CI machines are slow. It only costs time on failure.
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => faults.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") faults.push(message.text());
    });
    return page;
  }

  context.after(async () => {
    await app?.close();
    // Windows can hold on to files for a moment after the app has gone.
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });

  const page = await start();
  return {
    /** The app that is running now, which a restart replaces. */
    get app() {
      return app;
    },
    page,
    profile,
    faults,
    /** Links handed to the user's browser so far. */
    openedLinks: () => app.evaluate(() => globalThis.openedLinks),
    /** Refresh tokens Google honours now. */
    grants: () => app.evaluate(() => [...globalThis.google.grants]),
    /** Change how Google or its user behaves. */
    google: (settings) =>
      app.evaluate((_electron, changes) => {
        Object.assign(globalThis.google, changes);
      }, settings),
    /** Quit and start again as the same user. Returns the new page. */
    async restart() {
      const grants = await app.evaluate(() => [...globalThis.google.grants]);
      await app.close();
      return start(grants);
    },
  };
}
