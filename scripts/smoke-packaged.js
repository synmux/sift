// Starts the app electron-builder has just packaged for this computer, or an
// installed one if given its path, and checks from its log that the page loaded
// and could talk to Sift.
//
// The fuses set in electron-builder.yml stop Playwright attaching to a
// packaged app, so the log is the only way to see in.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// macOS scans an app it has not seen before, which can hold up its first start.
const timeoutMs = 90_000;
const output = fileURLToPath(new URL("../dist/", import.meta.url));
const suffix = process.arch === "x64" ? "" : `-${process.arch}`;
const installed = process.argv[2];
const executable = installed
  ? resolve(installed)
  : join(
      output,
      {
        darwin: `mac${suffix}/Sift.app/Contents/MacOS/Sift`,
        win32: `win${suffix}-unpacked/Sift.exe`,
        linux: `linux${suffix}-unpacked/sift`,
      }[process.platform],
    );
if (!existsSync(executable))
  throw new Error(
    installed
      ? `There is no ${executable}`
      : `Package Sift first: there is no ${executable}`,
  );
/**
 * Ubuntu keeps Chromium's sandbox to apps that a package installed, so an
 * unpacked one can't have it. Any other must start as it would for a user.
 */
const needsNoSandbox =
  !installed && process.env.CI && process.platform === "linux";

/** What the log must show, in any order. */
const expected = [/Sift window ready/, /GET \/api\/session 200/];
const profile = await mkdtemp(join(tmpdir(), "sift-smoke-"));
const readLog = () =>
  readFile(join(profile, "logs", "sift.log"), "utf8").catch(() => "");

const sift = spawn(
  executable,
  [
    "--hidden",
    `--user-data-dir=${profile}`,
    "--use-mock-keychain",
    "--password-store=basic",
    ...(needsNoSandbox ? ["--no-sandbox"] : []),
  ],
  { stdio: "ignore", env: { ...process.env, SIFT_LOG_LEVEL: "debug" } },
);
/** @type {string | null} Why the app stopped, if it has. */
let ended = null;
sift.once("error", (error) => (ended = error.message));
sift.once("exit", (code, signal) => (ended ??= `exited (${code ?? signal})`));

try {
  const deadline = Date.now() + timeoutMs;
  const isReady = (text) => expected.every((line) => line.test(text));
  let text = "";
  while (!isReady(text) && !ended && Date.now() < deadline) {
    await delay(200);
    text = await readLog();
  }
  // It may log all that and then stop, which is no better.
  const problem = ended ?? (isReady(text) ? null : "timed out");
  if (problem) {
    console.error(text || "The app wrote no log.");
    throw new Error(`Sift did not start and stay open: ${problem}`);
  }
  console.log(`${executable} started and loaded its page.`);
} finally {
  if (!ended) {
    const exited = new Promise((resolve) => sift.once("exit", resolve));
    sift.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
