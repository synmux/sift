import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { NsisUpdater } from "electron-updater/out/NsisUpdater.js";
import { createUpdateCheck } from "../src/core/updates.js";
import { captureLogs } from "./log-capture.js";

/** An updater whose next check finds what `outcome` returns. */
const updaterFinding = (outcome) => ({
  checkForUpdates: async () => outcome(),
});
const found = (version, download) => () => ({
  isUpdateAvailable: true,
  updateInfo: { version },
  downloadPromise: download?.() ?? null,
});

/** electron-updater itself, as it is on Windows, with a GitHub of our own. */
async function realUpdater(context, request) {
  const directory = await mkdtemp(join(tmpdir(), "sift-updates-"));
  context.after(() => rm(directory, { recursive: true, maxRetries: 5 }));
  const configuration = join(directory, "app-update.yml");
  await writeFile(
    configuration,
    "provider: github\nowner: synmux\nrepo: sift\n",
  );
  const updater = new NsisUpdater(null, {
    version: "1.0.0",
    name: "sift",
    isPackaged: true,
    appUpdateConfigPath: configuration,
    userDataPath: directory,
    baseCachePath: directory,
    whenReady: async () => {},
    onQuit() {},
    quit() {},
    relaunch() {},
  });
  updater.logger = null;
  updater.on("error", () => {});
  updater.httpExecutor = { request };
  // Tests run on every system, but this has to read the Windows manifest.
  updater._testOnlyOptions = { platform: "win32" };
  return updater;
}

test("a downloaded update is announced once", async () => {
  const announced = [];
  const check = createUpdateCheck({
    updater: updaterFinding(found("1.1.0", async () => [])),
    installs: true,
    announce: (version) => announced.push(version),
  });
  await check();
  await check();
  assert.deepEqual(announced, ["1.1.0"]);
});

test("an update that Sift won't install is announced at every check", async () => {
  const announced = [];
  const outcomes = [found("1.1.0"), found("1.1.0"), found("1.2.0")];
  const check = createUpdateCheck({
    updater: updaterFinding(() => outcomes.shift()()),
    installs: false,
    announce: (version) => announced.push(version),
  });
  await check();
  await check();
  await check();
  assert.deepEqual(announced, ["1.1.0", "1.1.0", "1.2.0"]);
});

test("an update that could not be announced is announced at the next check", async () => {
  const announced = [];
  let isBroken = true;
  const check = createUpdateCheck({
    updater: updaterFinding(found("1.1.0", async () => [])),
    installs: true,
    announce(version) {
      if (isBroken) throw new Error("No notification service");
      announced.push(version);
    },
  });
  await check();
  isBroken = false;
  await check();
  await check();
  assert.deepEqual(announced, ["1.1.0"]);
});

test("nothing is announced when Sift is up to date or cannot be updated", async () => {
  const upToDate = {
    isUpdateAvailable: false,
    updateInfo: { version: "1.0.0" },
  };
  // Collected, because the check would catch and log a failure thrown here.
  const announced = [];
  for (const result of [null, upToDate])
    for (const installs of [true, false])
      await createUpdateCheck({
        updater: updaterFinding(() => result),
        installs,
        announce: (version) => announced.push(version),
      })();
  assert.deepEqual(announced, []);
});

test("a failed check or download is logged, and the next check still runs", async () => {
  const capture = await captureLogs();
  try {
    const announced = [];
    const outcomes = [
      () => {
        throw new Error("net::ERR_INTERNET_DISCONNECTED");
      },
      found("1.1.0", async () => {
        throw new Error(
          "404 https://cdn.example/a.zip?sig=secret\nHeaders: {}",
        );
      }),
      found("1.1.0", async () => []),
    ];
    const check = createUpdateCheck({
      updater: updaterFinding(() => outcomes.shift()()),
      installs: true,
      announce: (version) => announced.push(version),
    });
    await check();
    await check();
    assert.deepEqual(announced, []);
    await check();
    assert.deepEqual(announced, ["1.1.0"]);
    assert.deepEqual(
      capture
        .find("updates", ({ level }) => level === "warning")
        .map(({ properties }) => properties.reason),
      ["net::ERR_INTERNET_DISCONNECTED", "404 https://cdn.example/a.zip"],
    );
  } finally {
    await capture.stop();
  }
});

test("the real updater tells GitHub nothing that identifies this computer", async (context) => {
  const requests = [];
  const updater = await realUpdater(context, async (options) => {
    requests.push(options);
    throw new Error("offline");
  });
  await createUpdateCheck({ updater, installs: true, announce: () => {} })();
  assert.equal(requests.length, 1);
  assert.deepEqual(
    Object.entries(requests[0].headers).filter(([name]) =>
      name.startsWith("x-"),
    ),
    [["x-user-staging-id", "none"]],
  );
});

test("the real updater downloads nothing that Sift won't install", async (context) => {
  const releases = "/synmux/sift/releases";
  const answers = {
    [`${releases}.atom`]: `<feed><entry><link href="https://github.com${releases}/tag/v1.1.0"/><title>Sift 1.1.0</title><content>Notes</content></entry></feed>`,
    [`${releases}/latest`]: JSON.stringify({ tag_name: "v1.1.0" }),
    [`${releases}/download/v1.1.0/latest.yml`]:
      "version: 1.1.0\nfiles:\n  - url: Sift-1.1.0-windows-setup.exe\n    sha512: none\n    size: 1\n",
  };
  const requested = [];
  const updater = await realUpdater(context, async ({ path }) => {
    requested.push(path);
    return answers[path];
  });
  const announced = [];
  await createUpdateCheck({
    updater,
    installs: false,
    announce: (version) => announced.push(version),
  })();
  assert.deepEqual(announced, ["1.1.0"]);
  assert.deepEqual(requested, Object.keys(answers));
});
