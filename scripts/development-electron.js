import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import electron from "electron";
import { brandElectron } from "./brand-electron.js";

/** Sift's own folder, with no separator at the end. */
export const appFolder = dirname(import.meta.dirname);

/**
 * The Electron to run Sift with from source. On macOS, it is a copy that has
 * Sift's name and icon.
 *
 * @returns {Promise<string>}
 */
export async function developmentElectron() {
  // Outside Electron, its package is the path of its executable.
  const executable = String(electron);
  if (process.platform !== "darwin") return executable;
  const { productName, version } = JSON.parse(
    await readFile(join(appFolder, "package.json"), "utf8"),
  );
  return brandElectron({
    electronApp: resolve(executable, "../../.."),
    directory: join(appFolder, "node_modules", ".cache", "sift"),
    name: productName,
    version,
    icon: new URL("../build/icon.png", import.meta.url),
  });
}
