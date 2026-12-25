import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Conf from "conf";
import { createMemoryStore, createStores } from "../src/core/stores.js";

/** Stores in a folder of their own; calling `open` again is a restart. */
async function installation(context) {
  const directory = await mkdtemp(join(tmpdir(), "sift-stores-"));
  context.after(() => rm(directory, { recursive: true }));
  const openStore = (name, options) =>
    new Conf({ ...options, configName: name, cwd: directory });
  return { directory, open: () => createStores({ openStore }) };
}

test("a section survives reopening, in a file private to the user", async (context) => {
  const { directory, open } = await installation(context);
  open().section("sorting").write({ a: 1 });
  assert.deepEqual(open().section("sorting").read(), { a: 1 });
  if (process.platform !== "win32")
    assert.equal(
      (await stat(join(directory, "preferences.json"))).mode & 0o777,
      0o600,
    );
});

test("a damaged preferences file reads sorting as null and keeps working", async (context) => {
  const { directory, open } = await installation(context);
  await writeFile(join(directory, "preferences.json"), "{ damaged");
  const stores = open();
  assert.equal(stores.section("sorting").read(), null);
  assert.equal(stores.section("theme").read(), undefined);
  stores.section("theme").write("light");
  for (const reopened of [stores, open()]) {
    assert.equal(reopened.section("sorting").read(), null);
    assert.equal(reopened.section("theme").read(), "light");
  }
});

test("JSON that is not an object counts as damage", async (context) => {
  for (const contents of ["null", "[]", "3", '"text"']) {
    const { directory, open } = await installation(context);
    for (const name of ["preferences", "secrets"])
      await writeFile(join(directory, `${name}.json`), contents);
    const stores = open();
    assert.equal(stores.section("sorting").read(), null, contents);
    assert.equal(stores.slot("google").read(), "", contents);
    stores.section("theme").write("light");
    stores.slot("google").write("x");
    assert.equal(open().section("theme").read(), "light", contents);
    assert.equal(open().slot("google").read(), "x", contents);
  }
});

test("a byte order mark is not damage", async (context) => {
  const { directory, open } = await installation(context);
  await writeFile(
    join(directory, "preferences.json"),
    '\uFEFF{"theme":"light"}',
  );
  assert.equal(open().section("theme").read(), "light");
});

test("a slot holds text, and can be removed", async (context) => {
  const { open } = await installation(context);
  const slot = open().slot("google");
  assert.equal(slot.read(), undefined);
  slot.write("ciphertext");
  assert.equal(open().slot("google").read(), "ciphertext");
  slot.remove();
  assert.equal(open().slot("google").read(), undefined);
});

test("a damaged secrets file reads every slot as unreadable until written", async (context) => {
  const { directory, open } = await installation(context);
  await writeFile(join(directory, "secrets.json"), "{ damaged");
  const stores = open();
  assert.equal(stores.slot("google").read(), "");
  stores.slot("google").write("x");
  assert.equal(stores.slot("google").read(), "x");
  // Writing one slot leaves what the other held just as lost.
  assert.equal(stores.slot("sorting").read(), "");
  stores.slot("sorting").remove();
  assert.equal(stores.slot("sorting").read(), undefined);
});

test("damage found by a first write still marks the other slots", async (context) => {
  const { directory, open } = await installation(context);
  await writeFile(join(directory, "secrets.json"), "{ damaged");
  const stores = open();
  stores.slot("google").write("x");
  assert.equal(stores.slot("sorting").read(), "");
});

test("each store is opened once, and only when it is first used", () => {
  const opened = [];
  const stores = createStores({
    openStore: (name, { configFileMode, clearInvalidConfig }) => {
      opened.push({ name, configFileMode, clearInvalidConfig });
      return createMemoryStore();
    },
  });
  const theme = stores.section("theme");
  assert.deepEqual(opened, []);
  theme.write("dark");
  assert.equal(theme.read(), "dark");
  assert.equal(stores.section("sorting").read(), undefined);
  stores.slot("google").write("x");
  stores.slot("sorting").remove();
  assert.deepEqual(opened, [
    { name: "preferences", configFileMode: 0o600, clearInvalidConfig: false },
    { name: "secrets", configFileMode: 0o600, clearInvalidConfig: false },
  ]);
});
