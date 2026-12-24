/**
 * The first element matching a selector.
 *
 * @param {string} selector
 * @returns {any}
 */
export const $ = (selector) => document.querySelector(selector);

/**
 * Every element matching a selector.
 *
 * @param {string} selector
 * @returns {any[]}
 */
export const $$ = (selector) => [...document.querySelectorAll(selector)];

const entities = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for use in HTML, including inside quoted attributes. */
export const esc = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (character) => entities[character]);

/**
 * Set an element's text, unless it would be the same. Screen readers can read
 * a live region out again each time it is written to.
 *
 * @param {HTMLElement} element
 * @param {string} text
 */
export function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/** What each element was last given to show. */
const shown = new WeakMap();

/**
 * Replace an element's contents, unless they would be the same. The items
 * inside that can take the focus each have a `data-key`. If the keyboard's
 * focus is in there, it moves to the new item with the same key.
 *
 * @param {HTMLElement} element
 * @param {string} html
 * @param {string | null} [key] The item to focus instead, or null for none.
 */
export function redraw(element, html, key) {
  if (shown.get(element) === html) return;
  // A clicked button has the focus too, but isn't where the user is.
  const focused = element.querySelector(":focus-visible");
  const wanted = key === undefined ? focused?.getAttribute("data-key") : key;
  element.innerHTML = html;
  shown.set(element, html);
  if (!focused || !wanted) return;
  /** @type {NodeListOf<HTMLElement>} */
  const items = element.querySelectorAll("[data-key]");
  [...items]
    .find((item) => item.dataset.key === wanted)
    ?.focus({ preventScroll: true });
}
