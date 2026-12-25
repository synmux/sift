// Runs Sift from source, passing on any arguments.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { appFolder, developmentElectron } from "./development-electron.js";

const sift = spawn(
  await developmentElectron(),
  [appFolder, ...process.argv.slice(2)],
  { stdio: "inherit" },
);
sift.once("error", (error) => {
  console.error(`Could not start Sift: ${error.message}`);
  process.exitCode = 1;
});
// Ctrl+C reaches Sift too. Stay until it has quit, and end as it did.
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"]))
  process.on(signal, () => sift.kill(signal));
sift.once("exit", (code, signal) =>
  // What a shell reports for a program that a signal ended.
  process.exit(code ?? 128 + constants.signals[signal ?? "SIGTERM"]),
);
