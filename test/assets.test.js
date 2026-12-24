import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { createAssets } from "../src/core/assets.js";

test("every file the page is made of is served, and nothing else is", async () => {
  const assets = createAssets();
  const names = await readdir(new URL("../ui/", import.meta.url));
  for (const name of names) {
    const path = name === "index.html" ? "/" : `/${name}`;
    assert.equal((await assets(path))?.status, 200, path);
  }
  for (const path of ["/index.html", "/../package.json", "/constructor"])
    assert.equal(await assets(path), null, path);
});
