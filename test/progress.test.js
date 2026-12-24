import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { loadingBar, sortingBar } from "../ui/progress.js";

const lastRefresh = new Date(2026, 11, 24, 14, 2);
const time = lastRefresh.toLocaleTimeString([], {
  hour: "2-digit",
  minute: "2-digit",
});

suite("the loading bar", () => {
  const page = {
    refreshing: false,
    progress: null,
    lastRefresh,
    newest: null,
  };
  const progress = { loaded: 700, total: 1000, error: null };

  test("is absent until the user asks for mail, or if that fails", () => {
    assert.equal(loadingBar({ ...page, lastRefresh: undefined }), null);
  });

  test("waits without a count until Gmail answers", () => {
    const waiting = {
      state: "waiting",
      name: "Loading",
      detail: "",
      value: 0,
      max: 1,
    };
    for (const already of [undefined, lastRefresh])
      assert.deepEqual(
        loadingBar({ ...page, refreshing: true, lastRefresh: already }),
        waiting,
      );
    // A load already under way has counts, but they are about to change.
    assert.deepEqual(
      loadingBar({ ...page, refreshing: true, progress }),
      waiting,
    );
  });

  test("counts mail as it loads", () => {
    assert.deepEqual(loadingBar({ ...page, progress }), {
      state: "running",
      name: "Loading",
      detail: `${(700).toLocaleString()} of ${(1000).toLocaleString()}`,
      value: 700,
      max: 1000,
    });
  });

  test("finishes full, even for an empty inbox", () => {
    assert.deepEqual(loadingBar(page), {
      state: "finished",
      name: `✓ Loaded · ${time}`,
      detail: "",
      value: 1,
      max: 1,
    });
  });

  test("says when Gmail holds more than it loaded", () => {
    assert.equal(
      loadingBar({ ...page, newest: 1000 })?.name,
      `✓ Loaded newest ${(1000).toLocaleString()} · ${time}`,
    );
  });

  test("stops where an error stopped it", () => {
    const failed = { loaded: 7, total: 23, error: "Offline" };
    assert.deepEqual(loadingBar({ ...page, progress: failed }), {
      state: "stopped",
      name: "Loading",
      detail: "Stopped at 7 of 23",
      value: 7,
      max: 23,
    });
  });
});

suite("the sorting bar", () => {
  const sorting = {
    enabled: true,
    categories: {},
    sorted: 7,
    total: 7,
    failed: 0,
    problem: null,
  };
  const loading = { loaded: 7, total: 23, error: null };
  const stopped = { ...loading, error: "Offline" };
  const problem = { code: "ollama_unreachable", message: "Not running" };

  test("is absent when sorting is off, or not heard from yet", () => {
    const page = { ended: null, progress: null };
    assert.equal(sortingBar({ ...page, sorting: null }), null);
    assert.equal(
      sortingBar({ ...page, sorting: { ...sorting, enabled: false } }),
      null,
    );
  });

  test("is measured against the whole load, not the mail so far", () => {
    // Even if sorting had finished before a refresh found more mail.
    for (const ended of /** @type {const} */ ([null, "finished"]))
      assert.deepEqual(sortingBar({ sorting, ended, progress: loading }), {
        state: "running",
        name: "Sorting",
        detail: "7 of 23",
        value: 7,
        max: 23,
      });
  });

  test("does not finish on an answer older than the last mail", () => {
    const bar = sortingBar({ sorting, ended: null, progress: null });
    assert.equal(bar?.state, "running");
  });

  test("finishes when all the mail is sorted", () => {
    assert.deepEqual(
      sortingBar({ sorting, ended: "finished", progress: null }),
      { state: "finished", name: "✓ Sorted", detail: "", value: 1, max: 1 },
    );
  });

  test("claims only the mail that loaded if loading stopped", () => {
    const bar = sortingBar({ sorting, ended: "finished", progress: stopped });
    assert.equal(bar?.state, "finished");
    assert.equal(bar?.name, "✓ Sorted what loaded");
  });

  test("stops on a problem, or when Sift can't ask about it", () => {
    const partial = { ...sorting, sorted: 10, total: 40 };
    const expected = {
      state: "stopped",
      name: "Sorting",
      detail: "Stopped at 10 of 40",
      value: 10,
      max: 40,
    };
    assert.deepEqual(
      sortingBar({
        sorting: { ...partial, problem },
        ended: null,
        progress: null,
      }),
      expected,
    );
    assert.deepEqual(
      sortingBar({ sorting: partial, ended: "stopped", progress: null }),
      expected,
    );
  });
});
