import test from "node:test";
import assert from "node:assert/strict";
import { readJson } from "../src/core/json.js";

const read = (body) =>
  readJson(new Request("http://sift/", { method: "POST", body }));

test("an object is read, and an empty body is an empty object", async () => {
  assert.deepEqual(await read('{"theme":"dark"}'), { theme: "dark" });
  assert.deepEqual(await read(""), {});
});

test("anything but an object is the sender's mistake", async () => {
  for (const body of ["null", "1", '"text"', "[]", "{"])
    await assert.rejects(read(body), { status: 400 }, body);
});
