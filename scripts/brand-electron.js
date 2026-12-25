// Makes a copy of the development Electron that macOS shows as Sift.
//
// macOS takes the name in the menu bar and the Dock, and the icon, from the
// bundle an app runs from. Nothing Sift does once it is running can change the
// name, so running from source needs a bundle of its own.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Not the packaged app's ID, so that macOS never mistakes one for the other.
 */
const developmentId = "as.syn.sift.dev";
const iconFile = "sift.icns";
const draftPrefix = "draft-";
/** Far longer than a copy takes, so an older draft is nobody's. */
const abandonedAfterMs = 60 * 60 * 1000;

/**
 * Wrap a PNG as a macOS icon, which is a list of images, each with a type.
 *
 * @param {Buffer} png 1024 pixels square.
 * @returns {Buffer}
 */
export function toIcns(png) {
  if (png.toString("latin1", 1, 4) !== "PNG")
    throw new Error("The icon is not a PNG");
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (width !== 1024 || height !== 1024)
    throw new Error(`The icon is ${width} × ${height}, not 1024 × 1024`);
  const headerSize = 8;
  /** Each header is four letters, then a size that counts the header too. */
  const header = (type, contentSize) => {
    const bytes = Buffer.alloc(headerSize);
    bytes.write(type, "latin1");
    bytes.writeUInt32BE(headerSize + contentSize, 4);
    return bytes;
  };
  // "ic10" is the type for 1024 pixels. macOS scales it down for other sizes.
  const image = Buffer.concat([header("ic10", png.length), png]);
  return Buffer.concat([header("icns", image.length), image]);
}

/**
 * Replace text values in an `Info.plist`.
 *
 * @param {string} plist
 * @param {Record<string, string>} values Plain text, by key.
 * @returns {string}
 */
export function setPlistValues(plist, values) {
  return Object.entries(values).reduce((text, [key, value]) => {
    if (/[<>&]/.test(value))
      throw new Error(`The value for ${key} would need escaping`);
    const entry = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*`);
    if (!entry.test(text)) throw new Error(`Info.plist has no ${key}`);
    return text.replace(entry, (_match, opening) => opening + value);
  }, plist);
}

/** @param {string} path */
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * Remove what is left of copies that were interrupted.
 *
 * @param {string} directory
 */
async function removeAbandonedDrafts(directory) {
  for (const name of await readdir(directory)) {
    if (!name.startsWith(draftPrefix)) continue;
    const draft = join(directory, name);
    // Another start may finish with its draft at any moment.
    const details = await stat(draft).catch(() => null);
    if (details && Date.now() - details.mtimeMs > abandonedAfterMs)
      // It only wastes space, so it must not stop Sift from starting.
      await rm(draft, { recursive: true, force: true }).catch((error) =>
        console.warn(`Could not remove ${draft}: ${error.message}`),
      );
  }
}

/**
 * Copy Electron as `<name>.app`, unless there is already a copy made from the
 * same things.
 *
 * Each copy has a folder of its own, named after what it was made from. None is
 * ever replaced, because Sift may be running from it.
 *
 * The executable keeps its name, because Electron takes any other to mean that
 * the app is packaged. The copy isn't signed again: Electron signs the
 * executable alone, so this leaves its signature, which Keychain remembers,
 * as it was.
 *
 * @param {object} options
 * @param {string} options.electronApp The `Electron.app` to copy.
 * @param {string} options.directory Where to keep the copies.
 * @param {string} options.name
 * @param {string} options.version
 * @param {URL} options.icon A PNG, 1024 pixels square.
 * @returns {Promise<string>} The copy's executable.
 */
export async function brandElectron({
  electronApp,
  directory,
  name,
  version,
  icon,
}) {
  await mkdir(directory, { recursive: true });
  await removeAbandonedDrafts(directory);
  const [plist, binary, png, recipe] = await Promise.all([
    readFile(join(electronApp, "Contents", "Info.plist"), "utf8"),
    readFile(join(electronApp, "Contents", "MacOS", "Electron")),
    readFile(icon),
    readFile(fileURLToPath(import.meta.url)),
  ]);
  const hash = createHash("sha256");
  // Electron's own Info.plist holds its version, but not its architecture.
  for (const part of [plist, binary, png, recipe, name, version])
    hash.update(part).update("\0");
  const home = join(directory, hash.digest("hex").slice(0, 16));
  const executable = join(home, `${name}.app`, "Contents/MacOS/Electron");
  if (await exists(executable)) return executable;

  const draft = await mkdtemp(join(directory, draftPrefix));
  const contents = join(draft, `${name}.app`, "Contents");
  try {
    await cp(electronApp, join(draft, `${name}.app`), {
      recursive: true,
      // The frameworks inside link to their own parts.
      verbatimSymlinks: true,
      // Takes no time or space where the disk can share the contents.
      mode: constants.COPYFILE_FICLONE,
    });
    await writeFile(join(contents, "Resources", iconFile), toIcns(png));
    await writeFile(
      join(contents, "Info.plist"),
      setPlistValues(plist, {
        CFBundleDisplayName: name,
        CFBundleName: name,
        CFBundleIdentifier: developmentId,
        CFBundleIconFile: iconFile,
        CFBundleShortVersionString: version,
      }),
    );
    // Moved into place whole, so that a copy that is there is complete.
    await rename(draft, home);
  } catch (error) {
    // Another start may have made the same copy meanwhile.
    if (!(await exists(executable))) throw error;
  } finally {
    await rm(draft, { recursive: true, force: true });
  }
  return executable;
}
