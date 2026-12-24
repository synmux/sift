import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Conf from "conf";
import { createCredentialStore } from "../src/auth/credential-store.js";
import { createStores } from "../src/core/stores.js";
import { createTestCipher } from "./test-cipher.js";

const credentials = { client: { clientId: "id" }, refreshToken: "refresh-1" };

async function temporaryDirectory(context) {
  const directory = await mkdtemp(join(tmpdir(), "sift-store-"));
  context.after(() => rm(directory, { recursive: true }));
  return directory;
}

/** The Google slot of `secrets.json`, opened afresh as after a restart. */
function openSlot(directory) {
  return createStores({
    openStore: (name, options) =>
      new Conf({ ...options, configName: name, cwd: directory }),
  }).slot("google");
}

test("credentials survive a restart, encrypted and private to the user", async (context) => {
  const directory = join(await temporaryDirectory(context), "nested");
  const path = join(directory, "secrets.json");
  const cipher = createTestCipher();
  await createCredentialStore({ slot: openSlot(directory), cipher }).save(
    credentials,
  );
  assert.deepEqual(
    await createCredentialStore({ slot: openSlot(directory), cipher }).load(),
    { credentials, unreadable: false },
  );
  assert.doesNotMatch(await readFile(path, "latin1"), /refresh-1/);
  if (process.platform !== "win32")
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(directory), ["secrets.json"]);
});

test("nothing in secrets.json is readable without the cipher", async (context) => {
  const directory = await temporaryDirectory(context);
  const cipher = createTestCipher();
  await createCredentialStore({ slot: openSlot(directory), cipher }).save(
    credentials,
  );
  const saved = await readFile(join(directory, "secrets.json"), "utf8");
  assert.doesNotMatch(saved, /refresh-1/);
  // Nor once the base64 is undone.
  const { google } = JSON.parse(saved);
  assert.doesNotMatch(
    Buffer.from(google, "base64").toString("latin1"),
    /refresh-1/,
  );
});

test("an absent file is simply empty", async (context) => {
  const slot = openSlot(await temporaryDirectory(context));
  const store = createCredentialStore({ slot, cipher: createTestCipher() });
  assert.deepEqual(await store.load(), { credentials: {}, unreadable: false });
  await store.clear();
});

test("a file from another machine is reported, not fatal, and can be replaced", async (context) => {
  const directory = await temporaryDirectory(context);
  await createCredentialStore({
    slot: openSlot(directory),
    cipher: createTestCipher(1),
  }).save(credentials);
  const cipher = createTestCipher(2);
  const slot = openSlot(directory);
  const store = createCredentialStore({ slot, cipher });
  assert.deepEqual(await store.load(), { credentials: {}, unreadable: true });
  await store.save(credentials);
  assert.equal((await store.load()).unreadable, false);
  slot.write("");
  assert.equal((await store.load()).unreadable, true);
});

test("without encryption, credentials stay in memory and off the disk", async (context) => {
  const directory = await temporaryDirectory(context);
  const slot = openSlot(directory);
  const cipher = { ...createTestCipher(), available: async () => false };
  const store = createCredentialStore({ slot, cipher });
  assert.equal(await store.isPersistent(), false);
  await store.save(credentials);
  assert.deepEqual((await store.load()).credentials, credentials);
  for (const name of await readdir(directory)) {
    assert.equal(name, "secrets.json");
    assert.doesNotMatch(
      await readFile(join(directory, name), "utf8"),
      /refresh-1/,
    );
  }
  assert.equal(slot.read(), undefined);
  await store.clear();
  assert.deepEqual((await store.load()).credentials, {});
});

test("a rotated encryption key rewrites the file", async (context) => {
  const slot = openSlot(await temporaryDirectory(context));
  const cipher = createTestCipher();
  await createCredentialStore({ slot, cipher }).save(credentials);
  const before = slot.read();
  cipher.rotated = true;
  await createCredentialStore({ slot, cipher }).load();
  assert.notEqual(slot.read(), before);
});

test("a failed rewrite does not lose readable credentials", async (context) => {
  const slot = openSlot(await temporaryDirectory(context));
  const cipher = createTestCipher();
  await createCredentialStore({ slot, cipher }).save(credentials);
  const failing = {
    ...cipher,
    async decrypt(bytes) {
      return { ...(await cipher.decrypt(bytes)), shouldReEncrypt: true };
    },
    async encrypt() {
      throw new Error("keychain locked");
    },
  };
  assert.deepEqual(
    await createCredentialStore({ slot, cipher: failing }).load(),
    {
      credentials,
      unreadable: false,
    },
  );
});

test("signing out without encryption still removes an older file", async (context) => {
  const slot = openSlot(await temporaryDirectory(context));
  const cipher = createTestCipher();
  await createCredentialStore({ slot, cipher }).save(credentials);
  const locked = { ...cipher, available: async () => false };
  await createCredentialStore({ slot, cipher: locked }).save({});
  assert.equal(slot.read(), undefined);
});

test("overlapping saves finish in order", async (context) => {
  const slot = openSlot(await temporaryDirectory(context));
  const cipher = createTestCipher();
  const store = createCredentialStore({ slot, cipher });
  await Promise.all(
    ["first", "second", "third"].map((refreshToken) =>
      store.save({ refreshToken }),
    ),
  );
  assert.deepEqual((await store.load()).credentials, { refreshToken: "third" });
  await Promise.all([store.save(credentials), store.clear()]);
  assert.deepEqual((await store.load()).credentials, {});
});
