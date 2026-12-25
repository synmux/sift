import { api } from "./api.js";
import { showConnect } from "./connect.js";
import { $, $$, esc, redraw } from "./dom.js";
import { gmailThreadUrl, googlePermissionsUrl } from "./links.js";
import { loadingBar, renderProgress, sortingBar } from "./progress.js";
import {
  categoryBadge,
  inCategory,
  mostPressing,
  nextCategory,
  renderCategories,
  showSortingSettings,
} from "./sorting.js";
import { toggleTheme, updateThemeButton } from "./theme.js";
import { isSamePlace, keepPlace } from "./view.js";

/** How long to wait between progress checks while the inbox loads. */
const progressPauseMs = 1000;
/** Stands in for the id of a label that Gmail has yet to create. */
const pendingLabelId = "Label_pending";
/** Keys that move through senders or messages. */
const moveKeys = ["j", "k", "ArrowDown", "ArrowUp"];
/** Every other key that does something in the inbox. */
const otherKeys = [
  "Enter",
  "o",
  "Escape",
  "e",
  "m",
  "s",
  "l",
  "u",
  "z",
  "r",
  "/",
  "x",
  "g",
  "c",
  "C",
  ",",
  "?",
];

let groups = [],
  index = 0,
  focus = -1,
  selected = new Set(),
  query = "",
  busy = false,
  /** Whether an action is waiting for its answer. */
  acting = false,
  /** Whether the session is over, so that the page has to start again. */
  ended = false,
  /** @type {string | null} What the user has to see, even after a reload. */
  mustSee = null,
  /** Whether the user has asked for their mail. Nothing fetches it before. */
  loadStarted = false,
  labels = [],
  /** What the user has called a label that Gmail has yet to create. */
  pendingLabelName = "",
  preview = null,
  previewText = "",
  previewRun = 0,
  lastRefresh,
  /** Whether a refresh is still waiting for its first answer. */
  refreshing = false,
  /** @type {import("./progress.js").Load | null} */
  progress = null,
  /** @type {number | null} How many loaded, if Gmail holds more. */
  newest = null,
  /** @type {import("../src/sorting/sorter.js").SortingState | null} */
  sorting = null,
  /** @type {"finished" | "stopped" | null} */
  sortingEnded = null,
  /** @type {string | null} The category on show, or null for all mail. */
  category = null,
  refreshRun = 0,
  sortingRun = 0,
  labelsRun = 0,
  revision = 0,
  dialogMode = "",
  /**
   * Lists the labels that match what is typed in the open label picker. Enter
   * presses the first. With `keepFirst`, that stays the one on show, as the
   * user has yet to see the others.
   *
   * @type {(options?: { keepFirst?: boolean }) => void}
   */
  showLabelOptions = () => {},
  /** @type {(() => void) | null} */
  confirmAction = null,
  /** @type {import("../src/auth/session.js").SessionState} */
  session;
/** The mail that actions can reach: the category on show. */
const reachable = () => inCategory(groups, sorting?.categories ?? {}, category);
const visible = () =>
  reachable().filter((g) =>
    `${g.displayName} ${g.email} ${g.messages.map((m) => m.subject).join(" ")}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
const current = () => visible()[index];
/** @returns {import("./view.js").Place} */
const here = () => ({
  index,
  focus,
  email: current()?.email,
  messageId: current()?.messages[focus]?.id,
  selected: new Set(selected),
});
/** @param {string} id */
const labelName = (id) =>
  id === pendingLabelId
    ? pendingLabelName
    : labels.find((label) => label.id === id)?.name || id;
const relative = (date) => {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000));
  return m < 60
    ? `${m || 1}m`
    : m < 1440
      ? `${Math.floor(m / 60)}h`
      : `${Math.floor(m / 1440)}d`;
};
const initials = (g) =>
  g.displayName
    .split(/[ .@]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0])
    .join("")
    .toUpperCase();
function toast(text, undo = false, tone = "success") {
  $("#toast").dataset.tone = tone;
  $("#toast").hidden = false;
  $("#toast").innerHTML =
    `${esc(text)}${undo ? '<button id="undoToast">Undo <kbd>z</kbd></button>' : ""}`;
  if (undo) $("#undoToast").onclick = undoAction;
}
/** Where a message waits while the page reloads. */
const unshownKey = "unshown";
/**
 * Show the sign-in screen, as the session is over. An action that is still
 * waiting for its answer comes first: it may say that an unsubscribe was sent.
 */
function startAgain() {
  ended = true;
  if (acting) {
    toast("You’re signed out. Sift is waiting for your last action to finish.");
    return;
  }
  if (mustSee) sessionStorage.setItem(unshownKey, mustSee);
  location.reload();
}
/** Show an error, or the sign-in screen if the session has ended. */
function report(error) {
  // Another request can end the session before the user has read this.
  if (error.mustShow) mustSee = error.message;
  if (error.code !== "signed_out" && !ended) {
    toast(error.message, false, "error");
    return;
  }
  startAgain();
}
/** What to say in place of an empty list of senders. */
function emptyList() {
  if (lastRefresh)
    return "<h2>All clear.</h2>No unread messages match this view.";
  if (busy) return "<h2>Loading your inbox…</h2>";
  return `<h2>Your inbox is waiting</h2><p>Sift hasn’t loaded any mail yet. You can check your AI settings first.</p><div class="connect-actions"><button class="primary" id="loadInbox">Load my inbox</button><button id="readySettings">AI settings</button></div>`;
}
/** Draw the list of senders, or what stands in for it. */
function renderGroups(list) {
  // Drawing the ready state again would take the focus from its buttons.
  if (!lastRefresh && !busy && $("#loadInbox")) return;
  redraw(
    $("#groups"),
    list.length
      ? list
          .map(
            (g, i) =>
              `<button data-key="${esc(g.email)}" class="group ${index === i ? "active" : ""} ${selected.has(g.email) ? "selected" : ""}" data-index="${i}" role="listitem" aria-current="${index === i}"><span class="avatar">${selected.has(g.email) ? "✓" : esc(initials(g))}</span><div class="group-content"><div class="group-top"><span class="group-name">${esc(g.displayName)}</span><span class="count">${g.messages.length}</span><span class="time">${relative(g.messages[0].date)}</span></div><div class="address">${esc(g.email)}</div><div class="subject">${categoryBadge(mostPressing(g.messages, sorting?.categories ?? {}))}${esc(g.messages[0].subject)}</div></div></button>`,
          )
          .join("")
      : `<div class="empty">${emptyList()}</div>`,
  );
  const load = $("#loadInbox");
  if (load) {
    load.onclick = refresh;
    $("#readySettings").onclick = openSortingSettings;
  }
}
function render() {
  const list = visible();
  index = Math.max(0, Math.min(index, list.length - 1));
  const g = current();
  if (g) focus = Math.min(focus, g.messages.length - 1);
  $("#total").textContent = groups.reduce((n, g) => n + g.messages.length, 0);
  $("#senders").textContent = groups.length;
  $("#groupCount").textContent = list.length;
  renderGroups(list);
  $$(".group").forEach(
    (el) =>
      (el.onclick = (e) => {
        index = Number(el.dataset.index);
        focus = -1;
        preview = null;
        if (e.target.classList.contains("avatar")) toggleSelection();
        else render();
      }),
  );
  $$("#actions button").forEach(
    (b) => (b.disabled = busy || !targets().length),
  );
  $("#detailHeading").innerHTML = g
    ? `<span class="avatar">${esc(initials(g))}</span><div><h2>${esc(g.displayName)}</h2><div class="sender-meta"><span class="address">${esc(g.email)}</span>${g.unsubscribe.hasOneClick ? '<span class="pill">One-click unsubscribe</span>' : ""}</div></div>`
    : "<h2>Your inbox, with breathing room.</h2>";
  redraw(
    $("#messages"),
    g
      ? `<div class="section-label"><span>${g.messages.length} unread message${g.messages.length === 1 ? "" : "s"}</span><span>${focus < 0 ? "Enter to explore messages" : "Esc to return to sender"}</span></div>${g.messages
          .map(
            (m, i) =>
              `<article data-key="${esc(m.id)}" class="message ${i === focus ? "focused" : ""}" data-message="${i}" tabindex="0" aria-label="${esc(m.subject)}"><div class="message-title"><span>${m.labelIds.includes("STARRED") ? "★ " : ""}${esc(m.subject)}</span><span class="time">${relative(m.date)} ago</span></div><p>${esc(m.snippet)}</p><div class="message-labels">${categoryBadge(sorting?.categories[m.id])}${m.labelIds
                .filter((id) => id.startsWith("Label_"))
                .map((id) => esc(labelName(id)))
                .join(
                  " · ",
                )}</div>${preview === m.id ? `<pre>${esc(previewText)}</pre>` : ""}</article>`,
          )
          .join("")}`
      : lastRefresh
        ? `<div class="empty">${groups.length ? "Your other mail is hidden from this view." : "You’re caught up. Refresh whenever you’re ready."}</div>`
        : "",
    // The focus chooses a message, so it may only be where the cursor is.
    // Elsewhere it would take the cursor back when the window next gets it.
    g?.messages[focus]?.id ?? null,
  );
  $$(".message").forEach((el) => {
    el.onclick = () => {
      focus = Number(el.dataset.message);
      openPreview();
    };
    el.onfocus = () => {
      if (focus !== Number(el.dataset.message)) {
        focus = Number(el.dataset.message);
        render();
      }
    };
  });
  renderCategories({ sorting, groups, chosen: category, choose });
  $("#scope").textContent = selected.size
    ? `Actions apply to ${selected.size} selected senders`
    : focus >= 0
      ? "Actions apply to the focused message"
      : category
        ? "Actions apply to the messages shown"
        : "Actions apply to this sender’s messages";
  showProgress();
}
/** Draw the progress row alone, leaving the inbox as it is. */
function showProgress() {
  renderProgress(
    loadingBar({ refreshing, progress, lastRefresh, newest }),
    sortingBar({ sorting, ended: sortingEnded, progress }),
    sorting?.failed ?? 0,
  );
}
function showInbox(inbox) {
  groups = inbox.groups;
  lastRefresh = new Date(inbox.refreshedAt);
  progress = inbox.complete ? null : inbox;
  newest = inbox.truncated ? inbox.total : null;
  if (inbox.error)
    toast(
      `Loading stopped: ${inbox.error}. Refresh to resume.`,
      false,
      "error",
    );
}
/** Bring in the rest of a long load without disturbing the user's place. */
async function followLoad(run) {
  while (progress && !progress.error && run === refreshRun) {
    await new Promise((resolve) => setTimeout(resolve, progressPauseMs));
    const before = revision;
    let inbox;
    try {
      inbox = await api("/api/unread?continue=1");
    } catch (e) {
      if (run === refreshRun) {
        progress = progress && { ...progress, error: e.message };
        showProgress();
        report(e);
      }
      return;
    }
    // An action since asking makes this answer out of date: ask again.
    if (run !== refreshRun || busy || revision !== before) continue;
    const place = here();
    showInbox(inbox);
    ({ index, focus, selected } = keepPlace(place, visible(), reachable()));
    render();
  }
}
/**
 * Keep the categories up to date until every loaded message has been sorted.
 *
 * @param {object} [options]
 * @param {boolean} [options.retryFailed] Whether to try the failed ones again.
 */
async function followSorting({ retryFailed = false } = {}) {
  const run = ++sortingRun;
  // How it ended last time says nothing about this time.
  sortingEnded = null;
  showProgress();
  let retry = retryFailed ? "?retry=failed" : "?retry=1";
  for (;;) {
    // As it was before asking: the answer may be older than the last of a load.
    const loading = progress && !progress.error;
    let answer;
    try {
      answer = await api(`/api/categories${retry}`);
      retry = "";
    } catch (e) {
      if (run !== sortingRun) return;
      sortingEnded = "stopped";
      showProgress();
      report(e);
      return;
    }
    // A later refresh or change of settings has taken over.
    if (run !== sortingRun) return;
    const place = here();
    sorting = answer;
    ({ index, focus, selected } = keepPlace(place, visible(), reachable()));
    if (!answer.enabled) showAllMail(place);
    const finished = answer.sorted === answer.total && !loading;
    sortingEnded = answer.problem ? "stopped" : finished ? "finished" : null;
    render();
    if (!answer.enabled || sortingEnded) return;
    await new Promise((resolve) => setTimeout(resolve, progressPauseMs));
  }
}
/**
 * Leave a category that has gone, staying on the same sender. A selection made
 * there ends, as it would grow to cover mail that was not on show.
 */
function showAllMail(place = here()) {
  if (category === null) return;
  category = null;
  ({ index, focus, selected } = keepPlace(
    { ...place, selected: new Set() },
    visible(),
    reachable(),
  ));
}
/** Show one category, or all mail. A selection made in another view ends. */
function choose(next) {
  if (busy) return;
  category = next;
  selected.clear();
  index = 0;
  focus = -1;
  preview = null;
  render();
}
async function openSortingSettings() {
  delete $("#dialog").dataset.tone;
  dialogMode = "sorting";
  try {
    await showSortingSettings({
      close: closeDialog,
      saved() {
        showAllMail();
        sorting = null;
        sortingEnded = null;
        render();
        // Asking for categories starts a load, so only do that once the user
        // has, and show the load if the first one failed.
        if (!loadStarted) return;
        if (lastRefresh) followSorting();
        else refresh();
      },
      failed: report,
    });
  } catch (e) {
    report(e);
  }
}
/** Fetch the user's labels, unless a later call gets there first. */
async function loadLabels() {
  const run = ++labelsRun;
  const answer = await api("/api/labels").catch((error) => {
    if (run === labelsRun) throw error;
  });
  if (run !== labelsRun) return;
  labels = answer.labels;
  // The picker can be opened before they arrive.
  if (dialogMode === "label") showLabelOptions({ keepFirst: true });
}
async function refresh() {
  if (busy) return;
  busy = true;
  loadStarted = true;
  refreshing = true;
  const run = ++refreshRun;
  let refreshed = false;
  // Say that the first load is under way: it can take a while.
  if (lastRefresh) showProgress();
  else render();
  try {
    const inbox = await api("/api/unread");
    refreshing = false;
    refreshed = true;
    const place = here();
    showInbox(inbox);
    ({ index } = keepPlace(place, visible(), reachable()));
    selected.clear();
    focus = -1;
    preview = null;
    followLoad(run);
    followSorting();
    // Actions must work as soon as there is mail to see, so don't wait.
    loadLabels().then(render, report);
  } catch (e) {
    refreshing = false;
    report(e);
    // Carry on with a load that was under way before this refresh.
    if (!refreshed) followLoad(run);
  } finally {
    busy = false;
    render();
    // After a failed first load, let Enter try again.
    if (!lastRefresh && document.activeElement === document.body)
      $("#loadInbox")?.focus();
  }
}
function targets() {
  if (selected.size)
    return reachable()
      .filter((g) => selected.has(g.email))
      .flatMap((g) => g.messages);
  const g = current();
  return g ? (focus >= 0 ? [g.messages[focus]] : g.messages) : [];
}
/**
 * Apply an action. A dialog passes the messages it was opened for, as the inbox
 * can change while it is open.
 */
async function perform(action, extra = {}, messages = targets()) {
  if (busy || !messages.length) return;
  const ids = messages.map((m) => m.id),
    old = structuredClone(groups),
    start = here(),
    startCategory = category;
  busy = true;
  mustSee = null;
  const ownRevision = ++revision;
  if (["done", "read", "unsubscribe"].includes(action)) {
    groups = groups
      .map((g) => ({
        ...g,
        messages: g.messages.filter((m) => !ids.includes(m.id)),
      }))
      .filter((g) => g.messages.length);
    selected.clear();
    focus = -1;
    preview = null;
  } else
    for (const g of groups)
      for (const m of g.messages)
        if (
          ids.includes(m.id) &&
          action === "star" &&
          !m.labelIds.includes("STARRED")
        )
          m.labelIds.push("STARRED");
  if (action === "label") {
    const id =
      extra.labelId ||
      labels.find(
        (l) => l.name.toLowerCase() === extra.labelName?.toLowerCase(),
      )?.id ||
      pendingLabelId;
    pendingLabelName = extra.labelName ?? "";
    for (const g of groups)
      for (const m of g.messages)
        if (ids.includes(m.id) && !m.labelIds.includes(id)) m.labelIds.push(id);
  }
  groups.sort(
    (a, b) =>
      b.messages.length - a.messages.length ||
      b.messages[0].date.localeCompare(a.messages[0].date),
  );
  // Stay on the same sender, who may have moved now that they have less mail.
  ({ index } = keepPlace(start, visible(), reachable()));
  render();
  const next = here();
  acting = true;
  try {
    const result = await api("/api/action", { action, ids, ...extra });
    const links = result.urls || [result.url].filter(Boolean);
    for (const link of links) window.open(link, "_blank", "noopener");
    if (action === "label") {
      for (const g of groups)
        for (const m of g.messages)
          m.labelIds = m.labelIds.filter((id) => id !== pendingLabelId);
      const { labelId } = result;
      if (!labels.some(({ id }) => id === labelId))
        labels.push({ id: labelId, name: extra.labelName });
      for (const g of groups)
        for (const m of g.messages)
          if (ids.includes(m.id) && !m.labelIds.includes(labelId))
            m.labelIds.push(labelId);
      // The mail has its label now, whatever becomes of the list.
      loadLabels().then(render, (error) => {
        if (error.code === "signed_out" || ended) report(error);
        // Undo reverses the latest action, which may no longer be this one.
        else if (revision === ownRevision)
          toast(
            `The label was applied, but Sift couldn’t reload your labels: ${error.message}`,
            true,
            "error",
          );
      });
    }
    toast(
      action === "unsubscribe"
        ? `${links.length ? "Archived. Finish unsubscribing in your browser." : `Unsubscribed via ${result.method}; archived.`} Undo restores archive only.`
        : `${ids.length} message${ids.length === 1 ? "" : "s"} ${{ done: "cleared", read: "marked read", star: "starred", label: "labelled" }[action]}.`,
      true,
    );
  } catch (e) {
    // Go back to where the action was taken, unless the user has moved on.
    const stayed = category === startCategory && isSamePlace(here(), next);
    const place = stayed ? start : here();
    groups = old;
    ({ index, focus, selected } = keepPlace(place, visible(), reachable()));
    report(e);
  } finally {
    busy = acting = false;
    render();
    if (ended) startAgain();
  }
}
async function undoAction() {
  if (busy) return;
  busy = true;
  mustSee = null;
  revision++;
  try {
    const d = await api("/api/undo", {});
    toast(d.note || "Action undone.");
    busy = false;
    await refresh();
  } catch (e) {
    report(e);
  } finally {
    busy = false;
  }
}
function toggleSelection() {
  const g = current();
  if (!g) return;
  selected.has(g.email) ? selected.delete(g.email) : selected.add(g.email);
  render();
}
async function openPreview() {
  const g = current();
  if (!g) return;
  if (focus < 0) {
    focus = 0;
    render();
    return;
  }
  const m = g.messages[focus];
  preview = m.id;
  previewText = "Loading message…";
  const run = ++previewRun;
  /** Whether nothing has been closed, or opened again, since asking. */
  const isWanted = () => preview === m.id && run === previewRun;
  render();
  try {
    const d = await api(`/api/message/${encodeURIComponent(m.id)}`);
    if (isWanted()) {
      previewText = d.text;
      render();
    }
  } catch (e) {
    if (isWanted()) {
      previewText = e.message;
      render();
    }
  }
}
function closeDialog() {
  delete $("#dialog").dataset.tone;
  $("#dialog").close();
  dialogMode = "";
  confirmAction = null;
}
function showHelp() {
  delete $("#dialog").dataset.tone;
  dialogMode = "help";
  $("#dialogContent").innerHTML =
    "<h2>A few keys. A calmer inbox.</h2>" +
    [
      ["j / k or ↓ / ↑", "Move through senders or messages"],
      ["Enter / o", "Explore sender / preview message"],
      ["Esc", "Back to sender"],
      ["e", "Done: mark read + archive"],
      ["m", "Mark read"],
      ["s", "Star"],
      ["l", "Choose or create a label"],
      ["u", "Unsubscribe + archive"],
      ["x", "Select sender for batch actions"],
      ["z", "Undo last action"],
      ["r", "Refresh inbox"],
      ["t", "Toggle dark/light theme"],
      ["/", "Filter inbox"],
      ["c / C", "Next / previous category"],
      [",", "AI settings"],
      ["g", "Open in Gmail"],
      ["?", "Show shortcuts"],
    ]
      .map(
        ([key, text]) =>
          `<div class="shortcut"><span>${text}</span><kbd>${key}</kbd></div>`,
      )
      .join("");
  $("#dialog").showModal();
}
function showAccount() {
  delete $("#dialog").dataset.tone;
  dialogMode = "account";
  $("#dialogContent").innerHTML =
    session.status === "demo"
      ? '<h2>Sample inbox</h2><p>These messages are made up, so you can try anything.</p><div class="dialog-actions"><button class="primary" data-sign-out>Connect Gmail</button></div>'
      : `<h2>${esc(session.account)}</h2><p>Signing out ends Sift’s access to this account and removes your sign-in from this computer.</p><div class="dialog-actions"><button class="primary" data-sign-out>Sign out</button>${session.client === "own" ? '<button data-sign-out="forget">Sign out and forget the Google client</button>' : ""}<a href="${googlePermissionsUrl}" target="_blank" rel="noopener">Review access at Google ↗</a></div>`;
  $$("#dialogContent [data-sign-out]").forEach(
    (button) =>
      (button.onclick = async () => {
        try {
          await api("/api/session/sign-out", {
            forgetClient: button.dataset.signOut === "forget",
          });
          closeDialog();
          startAgain();
        } catch (e) {
          closeDialog();
          report(e);
        }
      }),
  );
  $("#dialog").showModal();
}
function labelPicker() {
  delete $("#dialog").dataset.tone;
  const messages = targets();
  if (!messages.length) return;
  dialogMode = "label";
  $("#dialogContent").innerHTML =
    '<h2>Move ideas into place.</h2><p>Choose a label, or type a new name to create one.</p><input id="labelInput" placeholder="Find or create a label…" aria-label="Find or create a label"><div id="labelOptions"></div>';
  $("#dialog").showModal();
  const input = $("#labelInput");
  showLabelOptions = ({ keepFirst = false } = {}) => {
    const q = input.value.trim();
    const typed = q.toLowerCase();
    const isExact = ({ name }) => name.toLowerCase() === typed;
    const options = labels
      .filter(({ name }) => name.toLowerCase().includes(typed))
      .map((label) => ({
        key: label.id,
        isFirst: isExact(label),
        html: `<button data-key="${esc(label.id)}" class="label-option" data-label="${esc(label.id)}">${esc(label.name)}</button>`,
      }));
    if (q && !labels.some(isExact))
      options.push({
        key: "new",
        isFirst: false,
        html: `<button data-key="new" class="label-option" data-new="true">Create “${esc(q)}”</button>`,
      });
    const shownFirst = $("#labelOptions button")?.dataset.key;
    if (keepFirst && options.some(({ key }) => key === shownFirst))
      for (const option of options) option.isFirst = option.key === shownFirst;
    redraw(
      $("#labelOptions"),
      options
        .toSorted(
          (first, second) => Number(second.isFirst) - Number(first.isFirst),
        )
        .map(({ html }) => html)
        .join(""),
    );
    $$(".label-option").forEach(
      (b) =>
        (b.onclick = () => {
          const data = b.dataset.new
            ? { labelName: q }
            : { labelId: b.dataset.label };
          closeDialog();
          perform("label", data, messages);
        }),
    );
  };
  input.oninput = () => showLabelOptions();
  input.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("#labelOptions button")?.click();
    }
  };
  showLabelOptions();
  input.focus();
}
function unsubscribe() {
  $("#dialog").dataset.tone = "warning";
  const messages = targets();
  const count = messages.length;
  if (!count) return;
  dialogMode = "confirm";
  confirmAction = () => {
    closeDialog();
    perform("unsubscribe", {}, messages);
  };
  $("#dialogContent").innerHTML =
    `<h2>Leave a little noise behind?</h2><p>Unsubscribe and archive ${count} message${count === 1 ? "" : "s"}. The archive can be undone, but unsubscribing cannot.</p><button class="primary" id="confirmUnsubscribe">Unsubscribe and archive <kbd>Enter</kbd></button>`;
  $("#dialog").showModal();
  $("#confirmUnsubscribe").onclick = confirmAction;
  $("#confirmUnsubscribe").focus();
}
function invoke(action) {
  if (action === "label") labelPicker();
  else if (action === "unsubscribe") unsubscribe();
  else perform(action);
}
$$("[data-action]").forEach(
  (b) => (b.onclick = () => invoke(b.dataset.action)),
);
$("#refresh").onclick = refresh;
$("#retryFailed").onclick = () => followSorting({ retryFailed: true });
$("#account").onclick = showAccount;
$("#aiSettings").onclick = openSortingSettings;
$("#themeToggle").onclick = toggleTheme;
updateThemeButton();
$("#help").onclick = showHelp;
$("#helpFooter").onclick = showHelp;
$("#closeDialog").onclick = closeDialog;
$("#dialog").addEventListener("cancel", () => {
  dialogMode = "";
  confirmAction = null;
});
$("#filter").oninput = (e) => {
  query = e.target.value;
  index = 0;
  focus = -1;
  preview = null;
  render();
};
$("#gmail").onclick = () => {
  const g = current();
  const m = g?.messages[Math.max(focus, 0)];
  if (!m) return;
  if (session.account)
    window.open(
      gmailThreadUrl(session.account, m.threadId),
      "_blank",
      "noopener",
    );
  else toast("Sample messages aren’t in Gmail.");
};
// A clicked button keeps the focus, so the next Enter would press it again.
document.addEventListener("click", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  const usedPointer = e.detail > 0;
  if (usedPointer) target.closest("button")?.blur();
});
// Held down since it opened a dialog, Enter has chosen nothing there. So it acts
// once on any screen, except to add lines. This runs before any other handler.
document.addEventListener(
  "keydown",
  (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (e.key !== "Enter" || !e.repeat || target.matches("textarea")) return;
    e.preventDefault();
    e.stopPropagation();
  },
  { capture: true },
);
document.addEventListener("keydown", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  if (
    e.key === "t" &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !target.matches('input,textarea,[contenteditable="true"]')
  ) {
    e.preventDefault();
    if (!e.repeat) toggleTheme();
    return;
  }
  if (document.body.dataset.screen !== "inbox") return;
  if ($("#dialog").open) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeDialog();
    } else if (
      e.key === "Enter" &&
      dialogMode === "confirm" &&
      target.id !== "closeDialog"
    ) {
      e.preventDefault();
      confirmAction?.();
    }
    return;
  }
  if (target.matches('input,textarea,[contenteditable="true"]')) {
    if (e.key === "Escape") {
      target.blur();
    }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = e.key;
  const moves = moveKeys.includes(key);
  const isShortcut = moves || otherKeys.includes(key);
  // Holding a key moves through the mail. It must not repeat anything else, or
  // it would act on each sender in turn, even through a button.
  if (e.repeat && isShortcut && !moves) {
    e.preventDefault();
    return;
  }
  // Someone who has tabbed to a button or link means to press it. The sender on
  // show has nothing left to press, so there Enter opens their messages.
  if (key === "Enter" && target.closest("button:not(.group.active), a")) return;
  if (isShortcut) e.preventDefault();
  if (moves) {
    const delta = ["j", "ArrowDown"].includes(key) ? 1 : -1;
    if (focus >= 0)
      focus = Math.max(
        0,
        Math.min((current()?.messages.length || 1) - 1, focus + delta),
      );
    else index = Math.max(0, Math.min(visible().length - 1, index + delta));
    preview = null;
    render();
    // Left behind, the focus would have Enter press the sender it is on.
    if (focus < 0 && target.matches(".group"))
      $(".group.active")?.focus({ preventScroll: true });
    const place = $(".message.focused") ?? $(".group.active");
    place?.scrollIntoView({ block: "nearest" });
  } else if (key === "Enter" || key === "o") openPreview();
  else if (key === "Escape") {
    if (preview) {
      preview = null;
    } else focus = -1;
    render();
  } else if (key === "/") $("#filter").focus();
  else if (key === "?") showHelp();
  else if (key === "z") undoAction();
  else if (key === "r") refresh();
  else if (key === "x") toggleSelection();
  else if (key === ",") openSortingSettings();
  else if (["c", "C"].includes(key)) {
    if (sorting?.enabled) choose(nextCategory(category, key === "c" ? 1 : -1));
  } else if (key === "g") $("#gmail").click();
  else if (
    { e: "done", m: "read", s: "star", l: "label", u: "unsubscribe" }[key]
  )
    invoke(
      { e: "done", m: "read", s: "star", l: "label", u: "unsubscribe" }[key],
    );
});
async function start() {
  try {
    session = await api("/api/session");
  } catch (e) {
    report(e);
    return;
  }
  const unshown = sessionStorage.getItem(unshownKey);
  sessionStorage.removeItem(unshownKey);
  const hasInbox = ["signed_in", "demo"].includes(session.status);
  document.body.dataset.screen = hasInbox ? "inbox" : "connect";
  if (!hasInbox) {
    await showConnect(session, unshown);
    return;
  }
  $("#account").textContent = session.account ?? "Sample inbox";
  render();
  if (unshown) toast(unshown, false, "error");
  $("#loadInbox").focus();
}
start();
