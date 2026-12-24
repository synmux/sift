const $ = (s) => document.querySelector(s);
function updateThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("#themeToggle").setAttribute("aria-pressed", String(dark));
  $("#themeToggle").setAttribute(
    "aria-label",
    `Switch to ${dark ? "light" : "dark"} theme`,
  );
  $("#themeToggle").innerHTML = `${dark ? "☾" : "☀"} <kbd>t</kbd>`;
}
function toggleTheme() {
  const theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("sift-theme", theme);
  } catch {}
  updateThemeButton();
}
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
let groups = [],
  index = 0,
  focus = -1,
  selected = new Set(),
  query = "",
  busy = false,
  labels = [],
  preview = null,
  previewText = "",
  lastRefresh,
  dialogMode = "",
  confirmAction = null;
const visible = () =>
  groups.filter((g) =>
    `${g.displayName} ${g.email} ${g.messages.map((m) => m.subject).join(" ")}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
const current = () => visible()[index];
const relative = (date) => {
  const m = Math.max(0, Math.floor((Date.now() - new Date(date)) / 60000));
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
async function api(path, data) {
  const r = await fetch(
    path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}
function toast(text, undo = false, tone = "success") {
  $("#toast").dataset.tone = tone;
  $("#toast").hidden = false;
  $("#toast").innerHTML =
    `${esc(text)}${undo ? '<button id="undoToast">Undo <kbd>z</kbd></button>' : ""}`;
  if (undo) $("#undoToast").onclick = undoAction;
}
function render() {
  const list = visible();
  index = Math.max(0, Math.min(index, list.length - 1));
  const g = current();
  if (g) focus = Math.min(focus, g.messages.length - 1);
  $("#total").textContent = groups.reduce((n, g) => n + g.messages.length, 0);
  $("#senders").textContent = groups.length;
  $("#groupCount").textContent = list.length;
  $("#groups").innerHTML = list.length
    ? list
        .map(
          (g, i) =>
            `<button class="group ${index === i ? "active" : ""} ${selected.has(g.email) ? "selected" : ""}" data-index="${i}" role="listitem" aria-current="${index === i}"><span class="avatar">${selected.has(g.email) ? "✓" : esc(initials(g))}</span><div class="group-content"><div class="group-top"><span class="group-name">${esc(g.displayName)}</span><span class="count">${g.messages.length}</span><span class="time">${relative(g.messages[0].date)}</span></div><div class="address">${esc(g.email)}</div><div class="subject">${esc(g.messages[0].subject)}</div></div></button>`,
        )
        .join("")
    : '<div class="empty"><h2>All clear.</h2>No unread messages match this view.</div>';
  document.querySelectorAll(".group").forEach(
    (el) =>
      (el.onclick = (e) => {
        index = Number(el.dataset.index);
        focus = -1;
        preview = null;
        if (e.target.classList.contains("avatar")) toggleSelection();
        else render();
      }),
  );
  $("#actions")
    .querySelectorAll("button")
    .forEach((b) => (b.disabled = busy || !g));
  $("#detailHeading").innerHTML = g
    ? `<span class="avatar">${esc(initials(g))}</span><div><h2>${esc(g.displayName)}</h2><div class="sender-meta"><span class="address">${esc(g.email)}</span>${g.unsubscribe.hasOneClick ? '<span class="pill">One-click unsubscribe</span>' : ""}</div></div>`
    : "<h2>Your inbox, with breathing room.</h2>";
  $("#messages").innerHTML = g
    ? `<div class="section-label"><span>${g.messages.length} unread message${g.messages.length === 1 ? "" : "s"}</span><span>${focus < 0 ? "Enter to explore messages" : "Esc to return to sender"}</span></div>${g.messages
        .map(
          (m, i) =>
            `<article class="message ${i === focus ? "focused" : ""}" data-message="${i}" tabindex="0" aria-label="${esc(m.subject)}"><div class="message-title"><span>${m.labelIds.includes("STARRED") ? "★ " : ""}${esc(m.subject)}</span><span class="time">${relative(m.date)} ago</span></div><p>${esc(m.snippet)}</p><div class="message-labels">${m.labelIds
              .filter((id) => id.startsWith("Label_"))
              .map((id) => esc(labels.find((l) => l.id === id)?.name || id))
              .join(
                " · ",
              )}</div>${preview === m.id ? `<pre>${esc(previewText)}</pre>` : ""}</article>`,
        )
        .join("")}`
    : '<div class="empty">You’re caught up. Refresh whenever you’re ready.</div>';
  document.querySelectorAll(".message").forEach((el) => {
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
  $("#scope").textContent = selected.size
    ? `Actions apply to ${selected.size} selected senders`
    : focus >= 0
      ? "Actions apply to the focused message"
      : "Actions apply to this sender’s messages";
  $("#updated").textContent = lastRefresh
    ? `Refreshed ${lastRefresh.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "Not yet refreshed";
}
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const d = await api("/api/unread");
    groups = d.groups;
    lastRefresh = new Date(d.refreshedAt);
    $("#mode").textContent = d.mock ? "Mock inbox" : "Gmail connected";
    selected.clear();
    focus = -1;
    preview = null;
    labels = (await api("/api/labels")).labels;
    render();
  } catch (e) {
    $("#mode").textContent = "Not connected";
    $("#groups").innerHTML =
      `<div class="empty"><h2>${esc(e.message)}</h2>Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN on the server, or start with SIFT_MOCK=1.</div>`;
    toast(e.message, false, "error");
  } finally {
    busy = false;
    $("#actions")
      .querySelectorAll("button")
      .forEach((b) => (b.disabled = !current()));
  }
}
function targets() {
  if (selected.size)
    return groups
      .filter((g) => selected.has(g.email))
      .flatMap((g) => g.messages);
  const g = current();
  return g ? (focus >= 0 ? [g.messages[focus]] : g.messages) : [];
}
async function perform(action, extra = {}) {
  if (busy) return;
  const targetsNow = targets();
  if (!targetsNow.length) return;
  const ids = targetsNow.map((m) => m.id),
    old = structuredClone(groups),
    oldSelected = new Set(selected),
    oldFocus = focus;
  busy = true;
  const popup =
    action === "unsubscribe" &&
    targetsNow.some(
      (m) =>
        !m.unsubscribe.hasOneClick &&
        !m.unsubscribe.mailto &&
        m.unsubscribe.http,
    )
      ? window.open("about:blank", "_blank")
      : null;
  if (popup) popup.opener = null;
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
      "Label_pending";
    if (id === "Label_pending") labels.push({ id, name: extra.labelName });
    for (const g of groups)
      for (const m of g.messages)
        if (ids.includes(m.id) && !m.labelIds.includes(id)) m.labelIds.push(id);
  }
  groups.sort(
    (a, b) =>
      b.messages.length - a.messages.length ||
      b.messages[0].date.localeCompare(a.messages[0].date),
  );
  render();
  try {
    let methods = [];
    const result = await api("/api/action", { action, ids, ...extra });
    if (action === "unsubscribe") {
      methods = [result.method];
      let usedPopup = false;
      for (const link of result.urls || [result.url].filter(Boolean)) {
        if (popup && !usedPopup) {
          popup.location = link;
          usedPopup = true;
        } else window.open(link, "_blank", "noopener");
      }
    }
    if (action === "label") {
      for (const g of groups)
        for (const m of g.messages)
          m.labelIds = m.labelIds.filter((id) => id !== "Label_pending");
      labels = (await api("/api/labels")).labels;
      const label = labels.find(
        (l) =>
          l.id === extra.labelId ||
          l.name.toLowerCase() === extra.labelName?.toLowerCase(),
      );
      if (label)
        for (const g of groups)
          for (const m of g.messages)
            if (ids.includes(m.id) && !m.labelIds.includes(label.id))
              m.labelIds.push(label.id);
    }
    toast(
      action === "unsubscribe"
        ? `Unsubscribed via ${methods.join(", ")}; archived. Undo restores archive only.`
        : `${ids.length} message${ids.length === 1 ? "" : "s"} ${{ done: "cleared", read: "marked read", star: "starred", label: "labeled" }[action]}.`,
      true,
    );
  } catch (e) {
    popup?.close();
    groups = old;
    selected = oldSelected;
    focus = oldFocus;
    toast(e.message, false, "error");
  } finally {
    busy = false;
    render();
  }
}
async function undoAction() {
  if (busy) return;
  busy = true;
  try {
    const d = await api("/api/undo", {});
    toast(d.note || "Action undone.");
    busy = false;
    await refresh();
  } catch (e) {
    toast(e.message, false, "error");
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
  render();
  try {
    const d = await api(`/api/message/${encodeURIComponent(m.id)}`);
    if (preview === m.id) {
      previewText = d.text;
      render();
    }
  } catch (e) {
    previewText = e.message;
    render();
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
function labelPicker() {
  delete $("#dialog").dataset.tone;
  if (!targets().length) return;
  dialogMode = "label";
  $("#dialogContent").innerHTML =
    '<h2>Move ideas into place.</h2><p>Choose a label, or type a new name to create one.</p><input id="labelInput" placeholder="Find or create a label…" aria-label="Find or create a label"><div id="labelOptions"></div>';
  $("#dialog").showModal();
  const input = $("#labelInput");
  const update = () => {
    const q = input.value.trim();
    const matches = labels.filter((l) =>
      l.name.toLowerCase().includes(q.toLowerCase()),
    );
    $("#labelOptions").innerHTML =
      matches
        .map(
          (l) =>
            `<button class="label-option" data-label="${esc(l.id)}">${esc(l.name)}</button>`,
        )
        .join("") +
      (q && !labels.some((l) => l.name.toLowerCase() === q.toLowerCase())
        ? `<button class="label-option" data-new="true">Create “${esc(q)}”</button>`
        : "");
    document.querySelectorAll(".label-option").forEach(
      (b) =>
        (b.onclick = () => {
          const data = b.dataset.new
            ? { labelName: q }
            : { labelId: b.dataset.label };
          closeDialog();
          perform("label", data);
        }),
    );
  };
  input.oninput = update;
  input.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("#labelOptions button")?.click();
    }
  };
  update();
  input.focus();
}
function unsubscribe() {
  $("#dialog").dataset.tone = "warning";
  const count = targets().length;
  if (!count) return;
  dialogMode = "confirm";
  confirmAction = () => {
    closeDialog();
    perform("unsubscribe");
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
document
  .querySelectorAll("[data-action]")
  .forEach((b) => (b.onclick = () => invoke(b.dataset.action)));
$("#refresh").onclick = refresh;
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
  if (m)
    window.open(
      `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(m.threadId)}`,
      "_blank",
      "noopener",
    );
};
document.addEventListener("keydown", (e) => {
  if (
    e.key === "t" &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.target.matches('input,textarea,[contenteditable="true"]')
  ) {
    e.preventDefault();
    toggleTheme();
    return;
  }
  if ($("#dialog").open) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeDialog();
    } else if (e.key === "Enter" && dialogMode === "confirm") {
      e.preventDefault();
      confirmAction?.();
    }
    return;
  }
  if (e.target.matches('input,textarea,[contenteditable="true"]')) {
    if (e.key === "Escape") {
      e.target.blur();
    }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const key = e.key;
  if (
    [
      "j",
      "k",
      "ArrowDown",
      "ArrowUp",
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
      "?",
    ].includes(key)
  )
    e.preventDefault();
  if (["j", "k", "ArrowDown", "ArrowUp"].includes(key)) {
    const delta = ["j", "ArrowDown"].includes(key) ? 1 : -1;
    if (focus >= 0)
      focus = Math.max(
        0,
        Math.min((current()?.messages.length || 1) - 1, focus + delta),
      );
    else index = Math.max(0, Math.min(visible().length - 1, index + delta));
    preview = null;
    render();
    $(".message.focused, .group.active")?.scrollIntoView({ block: "nearest" });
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
  else if (key === "g") $("#gmail").click();
  else if (
    { e: "done", m: "read", s: "star", l: "label", u: "unsubscribe" }[key]
  )
    invoke(
      { e: "done", m: "read", s: "star", l: "label", u: "unsubscribe" }[key],
    );
});
render();
refresh();
