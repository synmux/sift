import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import electron from "electron";

test("Sift carries on when the terminal that started it closes", async (context) => {
  const profile = await mkdtemp(join(tmpdir(), "sift-e2e-"));
  const sift = spawn(
    String(electron),
    [
      fileURLToPath(new URL("../", import.meta.url)),
      "--hidden",
      `--user-data-dir=${profile}`,
      "--use-mock-keychain",
      "--password-store=basic",
      ...(process.env.CI && process.platform === "linux"
        ? ["--no-sandbox"]
        : []),
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      // This waits for a line that a higher level would leave out.
      env: { ...process.env, SIFT_LOG_LEVEL: "info" },
    },
  );
  context.after(async () => {
    if (sift.exitCode === null && sift.kill()) await once(sift, "exit");
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  const started = new AbortController();
  // Whichever comes first. `once` also rejects if Sift could not be started.
  await Promise.race([
    once(sift.stdout, "data", {
      signal: AbortSignal.any([started.signal, AbortSignal.timeout(20_000)]),
    }),
    once(sift, "exit", { signal: started.signal }).then(([code]) =>
      assert.fail(`Sift stopped before it logged anything (${code})`),
    ),
  ]).finally(() => started.abort());
  sift.stdout.destroy();
  sift.stderr.destroy();
  let log = "";
  for (
    let attempt = 0;
    attempt < 100 && !/api.session 200/.test(log);
    attempt++
  ) {
    await delay(200);
    log = await readFile(join(profile, "logs", "sift.log"), "utf8").catch(
      () => "",
    );
  }
  assert.match(log, /api.session 200/);
  assert.doesNotMatch(log, /fatal/);
  assert.equal(sift.exitCode, null);
});
