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
  updateInfo: { version },
  downloadPromise: download(),
});

test("a downloaded update is announced once", async () => {
  const announced = [];
  const check = createUpdateCheck({
    updater: updaterFinding(found("1.1.0", async () => [])),
    announce: (version) => announced.push(version),
  });
  await check();
  await check();
  assert.deepEqual(announced, ["1.1.0"]);
});

test("nothing is announced when Sift is up to date or cannot be updated", async () => {
  for (const result of [null, { updateInfo: { version: "1.0.0" } }])
    await createUpdateCheck({
      updater: updaterFinding(() => result),
      announce: assert.fail,
    })();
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
  const requests = [];
  updater.httpExecutor = {
    async request(options) {
      requests.push(options);
      throw new Error("offline");
    },
  };
  await createUpdateCheck({ updater, announce: () => {} })();
  assert.equal(requests.length, 1);
  assert.deepEqual(
    Object.entries(requests[0].headers).filter(([name]) =>
      name.startsWith("x-"),
    ),
    [["x-user-staging-id", "none"]],
  );
});
