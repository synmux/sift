# Progress bars: implementation plan

> **Status on 25 December 2026:** built, and merged to `main` on 24 December. This is a record, not work to carry out.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show how far loading and sorting have got, and when each has finished, in a row below the header.

**Architecture:** Pure functions in `ui/progress.js` turn the page's state into two bar descriptions. One more function draws them into fixed elements in `index.html`. `ui/app.js` tracks whether a refresh is waiting and how sorting ended.

**Tech stack:** Plain ESM JavaScript with JSDoc, native `<progress>`, `node --test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-progress-bars-design.md`

## Global constraints

- Change only the page, its asset list, tests and documentation. No API, sorter, mailbox or quota changes.
- No inline styles or scripts, and no single-letter names in new code. Write UK English.
- The row has a fixed height, and its halves stay side by side down to 480 px.
- Update elements in place. `render()` runs on every keypress, so rebuilding them would restart the animation.
- The gate: `pnpm format && pnpm check && pnpm test && pnpm e2e`.

## Review focus

1. **The last sorting answer is older than the last mail to arrive.** No tick yet. Unit test in Task 1.
2. **An empty inbox.** The loading bar finishes full, although the total is zero. Unit test in Task 1.
3. **A refresh fails after a finished load.** The tick returns. End-to-end test in Task 2.
4. **A request for categories fails part of the way.** The sorting bar stops. End-to-end test in Task 2.
5. **Moving the cursor during a load.** The bars are the same elements afterwards. End-to-end test in Task 2.

---

### Task 1: Describe the bars

**Files:** create `ui/progress.js` and `test/progress.test.js`; modify `src/core/assets.js`.

**Produces:**

- `Bar`: `{ state: "waiting" | "running" | "finished" | "stopped", name: string, detail: string, value: number, max: number }`
- `loadingBar({ refreshing, progress, lastRefresh, newest }): Bar | null`, where `newest` is the number loaded if Gmail holds more, or null
- `sortingBar({ sorting, ended, progress }): Bar | null`, where `ended` is `"finished"`, `"stopped"` or null

- [x] Write failing tests for every row of both state tables in the spec, and for review focus 1 and 2.
- [x] Run `node --test test/progress.test.js`. It fails, as the module is missing.
- [x] Write both functions, and add `progress.js` to the asset list.
- [x] Run the tests again. They pass.

### Task 2: Draw the bars

**Files:** modify `ui/progress.js`, `ui/index.html`, `ui/app.js`, `ui/sorting.js`, `ui/style.css`, `README.md`, `e2e/long-load.test.js`, `e2e/sorting.test.js`.

**Consumes:** both functions from Task 1. **Produces:** `renderProgress(loading: Bar | null, sorting: Bar | null): void`. Each half is `#loadingJob` or `#sortingJob`, with its state in `data-state`.

- [x] Write failing end-to-end tests: both bars run and then finish; a load stops part of the way; sorting stops on a problem and on a failed request; sorting off has no bar; review focus 3 and 5.
- [x] Add the elements and styles. Remove `#updated` and the sidebar's sorting count, but keep its problem message.
- [x] Set `refreshing` until `/api/unread` answers or fails. Set `ended` in `followSorting`, and clear it when settings change.
- [x] Change the existing tests that wait for "Loaded 7 of 23" and "Refreshed".
- [x] Run the gate. Look at the real window at 1240, 800 and 480 px in both themes.
- [x] Update the README, then commit.
