# Progress bars for loading and sorting

> **Status on 25 December 2026:** built, and merged to `main` on 24 December. It still describes the progress row as it is.

## Intent

syn wants to see how far mail fetching and classification have got, and to know when each has finished. The page already receives both counts every second. It shows them as small text in two places: "Loaded 7 of 23" in the header and "Sorting: 10 of 40" in the sidebar. Neither says that the work is done.

## Goals

- Two progress bars side by side in a row below the header, one for loading and one for sorting.
- A clear finished state for each, which stays on screen.
- Counts that never reach the end and then go backwards because more mail arrived.

## Non-goals

- Time estimates.
- Changes to the API, the sorter, the mailbox or Gmail quota use.
- Raising the limit of 1,000 messages.

## Anti-goals

- A tick while work is still under way, or an active bar after work has stopped.
- Moving the user's cursor, focus or selection when a bar updates.

## Approaches

1. **Two bars side by side, in a row of their own below the header (syn's choice).** Each gets half the window, so its label and count are readable. The row costs about 45 px of height.
2. **Two bars stacked inside the header.** This was the first proposal. It costs no height, but the header is already crowded and wraps in narrow windows.
3. **One combined bar.** It takes less space but hides which job is slow. The two jobs also overlap and run at different speeds.
4. **A thin strip under the header.** It takes almost no space but has no room for counts or a finished label.

Toasts alone were also ruled out because people miss them.

## What the user sees

The row sits between the header and the inbox. Each half has its label and count on one line, with the bar below them. The row replaces the `#updated` text and the sidebar's sorting count.

```plaintext
Loading          700 of 1,000  │  Sorting          300 of 1,000
▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░░░  │  ▓▓▓▓▓▓▓▓▓░░░░░░░░░░░░░░░░░░░░

✓ Loaded newest 1,000 · 14:02  │  ✓ Sorted
▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓  │  ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓
```

The row appears when the user first loads the inbox, and then stays at the same height. A finished bar stays full, so nothing below it moves. With sorting off, the loading bar has the whole row.

### Loading

| State                               | Shown                                                  |
| ----------------------------------- | ------------------------------------------------------ |
| Nothing requested yet               | Nothing                                                |
| Waiting for the first answer        | Animated bar, "Loading", no count                      |
| Loading                             | Bar, "700 of 1,000"                                    |
| Finished                            | "✓ Loaded · 14:02"                                     |
| Finished, with more unread in Gmail | "✓ Loaded newest 1,000 · 14:02"                        |
| Stopped by an error                 | Bar frozen in the warning colour, "Stopped at 7 of 23" |
| First request failed                | Nothing, as the **Load my inbox** button returns       |

A refresh shows the animated bar until Gmail answers. If the refresh fails, the previous state returns and the existing toast explains why.

### Sorting

| State                         | Shown                                                   |
| ----------------------------- | ------------------------------------------------------- |
| Off, or no answer yet         | Nothing                                                 |
| Sorting                       | Bar, "300 of 1,000"                                     |
| Finished                      | "✓ Sorted"                                              |
| Finished, but loading stopped | "✓ Sorted what loaded"                                  |
| Stopped by a problem          | Bar frozen in the warning colour, "Stopped at 10 of 40" |

The explanation of a sorting problem stays in the sidebar, where there is room for it. A message that the model could not categorise counts as sorted, so the bar still fills. A button beside the bar counts those messages and tries them again: "Retry 3 failed". It shows only while there are some. Refreshing leaves them alone because asking again can cost money.

## How it works

- **State:** a new module, `ui/progress.js`, has pure functions that turn what the page knows into the states above. It also draws them. Add it to the list in `src/core/assets.js`.
- **Sorting total:** the sorter counts only the mail loaded so far. While a load is under way, the page uses the larger of the load's total and the sorter's total.
- **Sorting finished:** equal counts are not proof, because the last answer about sorting can be older than the last mail to arrive. The tick appears only when `followSorting` ends its loop with everything sorted.
- **Failed requests:** if a request for categories fails, its loop ends, so the bar shows as stopped.
- **Refreshing:** the page needs its own flag for this. `busy` is also true during actions, which must not start the loading bar.
- **Elements:** native `<progress>` elements. The page's content security policy, which limits what it can load and run, blocks inline styles. A `<progress>` element needs none.
- **Layout:** the row has a fixed height, and its halves stay side by side at every window size, down to the minimum width of 480 px.
- **Accessibility:** each bar has a label. Screen readers hear when a job finishes or stops, but not every count. The animation stops when the system asks for reduced motion.

## Tests

- **Unit tests** in `test/progress.test.js` cover every state in both tables, the sorting total during a load, and an old sorting answer that arrives after the load finishes.
- **End-to-end tests** hold back half an inbox and check that both bars show progress, then ticks. Others check a sorting problem, sorting turned off, and a load that stops part of the way.
- **Existing tests** that wait for "Loaded 7 of 23" and "Refreshed" change to the new labels.

The gate is `pnpm format && pnpm check && pnpm test && pnpm e2e`. A check of the real window at 1240, 800 and 480 px, in both themes, covers the layout.

## Calls made while writing this

syn chose the row below the header, and approved the ticks, the frozen bars and the module. These details came later:

- Loading's finished label shows a count only when the limit was reached, because the totals in the header already show one.
- "✓ Sorted what loaded" covers a load that stopped early.
- The row is hidden until the first load, and a finished bar stays full.
- A refresh uses the animated bar.
- Screen readers hear only the end of each job.
