import { suite, test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  brandElectron,
  setPlistValues,
  toIcns,
} from "../scripts/brand-electron.js";

const icon = new URL("../build/icon.png", import.meta.url);
const plist = `<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleIconFile</key>
	<string>electron.icns</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>CFBundleName</key>
	<string>Electron</string>
	<key>CFBundleShortVersionString</key>
	<string>46.0.0</string>
</dict>
</plist>
`;

/** A stand-in for Electron.app, and somewhere to put the copy. */
async function setUp(context) {
  const root = await mkdtemp(join(tmpdir(), "sift-brand-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const electronApp = join(root, "Electron.app");
  const contents = {
    "Info.plist": plist,
    "MacOS/Electron": "the executable",
    "Resources/electron.icns": "their icon",
    "Frameworks/Some.framework/Versions/A/Some": "a framework",
  };
  for (const [name, text] of Object.entries(contents)) {
    const path = join(electronApp, "Contents", name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  return {
    electronApp,
    options: {
      electronApp,
      directory: join(root, "cache"),
      name: "Sift",
      version: "1.2.3",
      icon,
    },
  };
}

suite("the development Electron's name and icon", () => {
  test("a PNG is wrapped as an icon", async () => {
    const png = await readFile(icon);
    const icns = toIcns(png);
    assert.equal(icns.toString("latin1", 0, 4), "icns");
    assert.equal(icns.readUInt32BE(4), icns.length);
    assert.equal(icns.toString("latin1", 8, 12), "ic10");
    assert.equal(icns.readUInt32BE(12), png.length + 8);
    assert.deepEqual(icns.subarray(16), png);
  });

  test("an icon of the wrong kind or size is refused", async () => {
    assert.throws(() => toIcns(Buffer.from("<svg></svg>")), /not a PNG/);
    const small = Buffer.from(await readFile(icon));
    small.writeUInt32BE(512, 16);
    assert.throws(() => toIcns(small), /512 × 1024/);
  });

  test("a value that can't be set is an error", () => {
    assert.throws(() => setPlistValues(plist, { Missing: "x" }), /no Missing/);
    assert.throws(
      () => setPlistValues(plist, { CFBundleName: "Sift & co" }),
      /escaping/,
    );
  });

  test("the copy is Sift, and Electron is left alone", async (context) => {
    const { electronApp, options } = await setUp(context);
    const executable = await brandElectron(options);
    const app = resolve(executable, "../../..");
    assert.equal(basename(app), "Sift.app");
    // Electron takes any other name to mean that the app is packaged.
    assert.equal(basename(executable), "Electron");
    assert.equal(await readFile(executable, "utf8"), "the executable");
    const branded = await readFile(join(app, "Contents/Info.plist"), "utf8");
    const values = Object.fromEntries(
      [...branded.matchAll(/<key>(.*)<\/key>\s*<string>(.*)<\/string>/g)].map(
        ([, key, value]) => [key, value],
      ),
    );
    assert.deepEqual(values, {
      CFBundleDisplayName: "Sift",
      CFBundleExecutable: "Electron",
      CFBundleIconFile: "sift.icns",
      CFBundleIdentifier: "as.syn.sift.dev",
      CFBundleName: "Sift",
      CFBundleShortVersionString: "1.2.3",
    });
    assert.deepEqual(
      await readFile(join(app, "Contents/Resources/sift.icns")),
      toIcns(await readFile(icon)),
    );
    assert.equal(
      await readFile(join(electronApp, "Contents/Info.plist"), "utf8"),
      plist,
    );
  });

  test(
    "links inside the frameworks stay inside the copy",
    { skip: process.platform === "win32" && "links need extra rights" },
    async (context) => {
      const { electronApp, options } = await setUp(context);
      const link = "Contents/Frameworks/Some.framework/Versions/Current";
      await symlink("A", join(electronApp, link));
      const app = resolve(await brandElectron(options), "../../..");
      assert.equal(await readlink(join(app, link)), "A");
    },
  );

  test("a change makes a new copy, and leaves the one that may be running", async (context) => {
    const { electronApp, options } = await setUp(context);
    const first = await brandElectron(options);
    assert.equal(await brandElectron(options), first);
    await writeFile(
      join(electronApp, "Contents", "Info.plist"),
      plist.replace("46.0.0", "46.0.1"),
    );
    const second = await brandElectron(options);
    assert.notEqual(second, first);
    assert.equal(await readFile(first, "utf8"), "the executable");
    assert.equal(await readFile(second, "utf8"), "the executable");
    // The same version for another architecture has the same Info.plist.
    await writeFile(
      join(electronApp, "Contents", "MacOS", "Electron"),
      "another architecture",
    );
    const third = await brandElectron(options);
    assert.equal(await readFile(third, "utf8"), "another architecture");
  });

  test("starts that overlap share one complete copy", async (context) => {
    const { options } = await setUp(context);
    const executables = await Promise.all(
      Array.from({ length: 4 }, () => brandElectron(options)),
    );
    assert.equal(new Set(executables).size, 1);
    assert.equal(await readFile(executables[0], "utf8"), "the executable");
    // No draft is left behind.
    assert.equal((await readdir(options.directory)).length, 1);
  });

  test("an interrupted copy is cleared up, but not one under way", async (context) => {
    const { options } = await setUp(context);
    // Even a start that has nothing to copy clears up.
    await brandElectron(options);
    const abandoned = join(options.directory, "draft-old");
    const current = join(options.directory, "draft-new");
    await mkdir(abandoned, { recursive: true });
    await mkdir(current);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await utimes(abandoned, yesterday, yesterday);
    await brandElectron(options);
    const names = await readdir(options.directory);
    assert.equal(names.includes("draft-old"), false);
    assert.equal(names.includes("draft-new"), true);
  });

  test("a copy that fails leaves nothing that looks complete", async (context) => {
    const { electronApp, options } = await setUp(context);
    await writeFile(join(electronApp, "Contents", "Info.plist"), "<plist />");
    await assert.rejects(brandElectron(options), /Info.plist has no/);
    assert.deepEqual(await readdir(options.directory), []);
  });
});
