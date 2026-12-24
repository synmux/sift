// The progress row: how far loading and sorting have got, and how they ended.
import { $, setText } from "./dom.js";

/**
 * @typedef {object} Bar One job, as the progress row shows it.
 * @property {"waiting" | "running" | "finished" | "stopped"} state
 * @property {string} name
 * @property {string} detail How far it has got, if that needs saying.
 * @property {number} value
 * @property {number} max Never zero, which `<progress>` ignores.
 */

/** @typedef {{ loaded: number, total: number, error: string | null }} Load */

/**
 * A job that has a count, whether it is still going or was stopped.
 *
 * @param {string} name
 * @param {number} value
 * @param {number} total
 * @param {boolean} stopped
 * @returns {Bar}
 */
function counted(name, value, total, stopped) {
  const count = `${value.toLocaleString()} of ${total.toLocaleString()}`;
  return {
    state: stopped ? "stopped" : "running",
    name,
    detail: stopped ? `Stopped at ${count}` : count,
    value,
    max: Math.max(1, total),
  };
}

/**
 * @param {string} name
 * @returns {Bar}
 */
const finished = (name) => ({
  state: "finished",
  name: `✓ ${name}`,
  detail: "",
  value: 1,
  max: 1,
});

/**
 * How loading is going, or null before the user has any mail.
 *
 * @param {object} page
 * @param {boolean} page.refreshing Whether Sift is waiting for a new list.
 * @param {Load | null} page.progress A load that has not finished.
 * @param {Date | undefined} page.lastRefresh
 * @param {number | null} page.newest How many messages loaded, if Gmail holds
 *   more than Sift reads.
 * @returns {Bar | null}
 */
export function loadingBar({ refreshing, progress, lastRefresh, newest }) {
  if (refreshing)
    return { state: "waiting", name: "Loading", detail: "", value: 0, max: 1 };
  if (!lastRefresh) return null;
  if (progress)
    return counted(
      "Loading",
      progress.loaded,
      progress.total,
      Boolean(progress.error),
    );
  const time = lastRefresh.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const loaded =
    newest === null ? "Loaded" : `Loaded newest ${newest.toLocaleString()}`;
  return finished(`${loaded} · ${time}`);
}

/**
 * How sorting is going, or null while it is off or yet to be heard from.
 *
 * @param {object} page
 * @param {import("../src/sorting/sorter.js").SortingState | null} page.sorting
 * @param {"finished" | "stopped" | null} page.ended How the page stopped
 *   following it. Equal counts don't show that sorting has finished, as the
 *   answer may be older than the last mail to load.
 * @param {Load | null} page.progress A load that has not finished.
 * @returns {Bar | null}
 */
export function sortingBar({ sorting, ended, progress }) {
  if (!sorting?.enabled) return null;
  const loading = progress && !progress.error;
  const stopped = Boolean(sorting.problem) || ended === "stopped";
  if (!stopped && !loading && ended === "finished")
    return finished(progress ? "Sorted what loaded" : "Sorted");
  // The sorter knows only the mail loaded so far. Counting against that would
  // fill the bar, then empty it again as more arrives.
  const total = loading
    ? Math.max(progress.total, sorting.total)
    : sorting.total;
  return counted("Sorting", sorting.sorted, total, stopped);
}

/**
 * Update one half of the row in place, so that its animation carries on.
 *
 * @param {string} selector
 * @param {Bar | null} bar
 */
function renderJob(selector, bar) {
  const job = $(selector);
  job.hidden = !bar;
  if (!bar) return;
  job.dataset.state = bar.state;
  job.querySelector(".job-name").textContent = bar.name;
  job.querySelector(".job-detail").textContent = bar.detail;
  const meter = job.querySelector("progress");
  meter.max = bar.max;
  if (bar.state === "waiting") meter.removeAttribute("value");
  else meter.value = bar.value;
}

/**
 * Show how many messages failed, on the button that tries them again.
 *
 * @param {number} failed
 */
function renderRetry(failed) {
  const button = $("#retryFailed");
  button.hidden = !failed;
  const count = failed.toLocaleString();
  button.textContent = `Retry ${count} failed`;
  button.setAttribute(
    "aria-label",
    `Retry ${count} failed message${failed === 1 ? "" : "s"}`,
  );
}

/**
 * Tell screen readers that a job has ended. They don't hear every count.
 *
 * @param {string} selector
 * @param {Bar | null} bar
 * @param {number} [failed] How many messages it could not deal with.
 */
function announce(selector, bar, failed = 0) {
  const ending =
    bar?.state === "finished"
      ? `${bar.name.replace("✓ ", "")}.`
      : bar?.state === "stopped"
        ? `${bar.name}: ${bar.detail}.`
        : "";
  const text =
    ending && failed ? `${ending} ${failed.toLocaleString()} failed.` : ending;
  setText($(selector), text);
}

/**
 * Draw the progress row.
 *
 * @param {Bar | null} loading
 * @param {Bar | null} sorting
 * @param {number} failed How many messages sorting gave no category.
 */
export function renderProgress(loading, sorting, failed) {
  $("#progress").hidden = !loading && !sorting;
  renderJob("#loadingJob", loading);
  renderJob("#sortingJob", sorting);
  announce("#loadingEnded", loading);
  renderRetry(failed);
  announce("#sortingEnded", sorting, failed);
}
