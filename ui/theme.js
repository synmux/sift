import { api } from "./api.js";
import { $ } from "./dom.js";

export function updateThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  const button = $("#themeToggle");
  button.setAttribute("aria-pressed", String(dark));
  button.setAttribute(
    "aria-label",
    `Switch to ${dark ? "light" : "dark"} theme`,
  );
  button.innerHTML = `${dark ? "☾" : "☀"} <kbd>t</kbd>`;
}

/** Saves run one at a time, so that the last choice is the last to be saved. */
let saved = Promise.resolve();

export function toggleTheme() {
  const theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  updateThemeButton();
  // If Sift cannot save it, the choice lasts until reload.
  saved = saved
    .then(() => api("/api/preferences/theme", { theme }))
    .catch(() => {});
}
