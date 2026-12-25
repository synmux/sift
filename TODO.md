# TODO

- [x] we should upgrade to electron 46. Check that only the asynchronous safeStorage methods are used (AGENTS.md already expects this), take care of the upgrade, run e2e, pack and smoke, then update the note in AGENTS.md.
- [ ] move `electron` from `46.0.0-beta.7` to `46.0.0` when it ships (due 5 January 2027), then run e2e, pack and smoke
- [x] instead of writing random files to disk, use electron's storage (for things which are just preferences) and secure storage (for secrets like API keys). any data the user enters should be persisted.
- [x] add a setting to use ollama to use a decision model, and also optional API key to use Jev instead. the options should be ollama (LLM), ollama (decision) (default pplx-decider-flash:4b), claude (LLM), Jev (decision). the user can pick one. make sure any entered information is persisted.
- [x] give me free text to tell the email classifier my preferences (like emails from dependabot are never important). give a short guide to writing it, and the keywords for the various filters (eg 'important', 'bulk', etc). save it like you're saving the rest of the stuff like api keys, ollama settings, etc. make sure any entered information is persisted.

---

## AI agents

AI agents should stop reading here. The remainder of the file is for humans only.

---

Findings from an advisory review on 2026-12-24 (commit `2317178`). Ordered by
leverage. S/M/L is the rough effort.

## Security and correctness

- [ ] **Stop a crashing page from reloading forever** (S). In
      `src/electron/window.js`, the `render-process-gone` handler reloads on any
      reason other than `clean-exit`. A page that crashes every time it loads, for
      example on one malformed message, will reload without end and burn CPU. Allow
      a small number of reloads in a time window, then show an error page and log
      it. Add a test with a fake `webContents`.
- [ ] **Make escaping the default in the page** (S). `ui/app.js` builds markup
      with `innerHTML` in nine places (`render`, `toast`, the dialogs) and relies on
      every mail field being wrapped in `esc()` by hand. Add a tagged-template
      `html` helper in `ui/dom.js` that escapes interpolations unless they are
      marked trusted. Move each `innerHTML` site to it and add a unit test that
      feeds it hostile subjects. The CSP in `src/core/assets.js` remains the
      backstop.
- [ ] **Fix the `semver` ReDoS advisory** (S). `pnpm audit --prod` reports
      GHSA-rfgr-cjwv-66j6 (semver below 7.8.6, reached through `electron-updater`).
      Add a `pnpm.overrides` entry or bump the updater, then add
      `pnpm audit --prod --audit-level moderate` to `ci.yml`.
- [ ] **Limit Claude calls when answers are unusable** (S). In
      `src/sorting/sorter.js`, `sortBatch` asks again one message at a time for
      every message the batch left unanswered. A model that keeps returning
      garbage costs up to `batchSize + 1` paid calls per batch, twice, before
      `maxUselessBatches` stops it. Count the single-message retries towards the
      limit, or skip them when the whole batch failed. Add a test in
      `test/sorting.test.js` that counts provider calls.
- [ ] **Decide on `HOST` in the dev server** (S). `src/dev-server.js:105` honours
      `HOST`, so `HOST=0.0.0.0` puts the unauthenticated sample inbox on the
      network. It is only sample data, but either refuse anything other than a
      loopback address or log a loud warning.

## Tests

- [ ] **Move the keyboard logic out of `ui/app.js`** (M). `reachable()`,
      cursor and selection handling, `keepPlace` and choosing which messages to
      undo all live in a 715-line file with module-level state, so unit tests
      can't reach them. Move them into pure functions in `ui/view.js` (it is
      already tested by `test/view.test.js`) and cover them, before the refactor
      below.
- [ ] **Run the open gate in the desktop plan** (S).
      `docs/superpowers/plans/2026-12-22-desktop-app.md:99` still has the
      unticked gate "sign in with a real Personal mode client". Run it, then tick
      it, or record why it doesn't apply.

## Tech debt

- [ ] **Split up `ui/app.js`** (M, after the tests above). Separate the
      rendering (sender list, detail pane, dialogs, toast) into modules, and list
      each new file in `src/core/assets.js`.
- [ ] **Rename single-letter variables** (S, together with the split). There
      are about 35 single-letter bindings in `ui/app.js` (`g`, `m`, `i`, `e`, `b`,
      `el`), which AGENTS.md forbids. Use `group`, `message`, `position`,
      `event`, `button` and similar.
- [ ] **Upgrade to Electron 46** (M). `package.json` pins `electron` 45.8.2.
      Check that only the asynchronous `safeStorage` methods are used (AGENTS.md
      already expects this), run e2e, pack and smoke, then update the note in
      AGENTS.md.

## Ideas

- [ ] **Show undo history** (M). `src/core/actions.js` already keeps 20 undo
      entries, but the page only offers the latest one in a toast. A small history
      panel would make bulk triage feel safer.
- [ ] **Suggest Gmail filters from categories** (L). If one sender always ends
      up in the same category, offer to create a filter. The user would create it,
      so the rule that models only label mail would still hold. This needs a new
      call in `quota.js` and an action in `actions.js`.

## Checked and fine

These came up during the review and need no work:

- OAuth uses PKCE with S256, checks `state`, listens only on `127.0.0.1` and
  times out (`src/auth/loopback.js`, `google-oauth.js`).
- The window is sandboxed and isolated, refuses permissions, navigation,
  webviews and new windows, and sends links through `openInBrowser`.
- Electron fuses are hardened (`runAsNode` off, ASAR integrity on).
- The page's CSP allows only `'self'` and hashes its one inline script.
- Claude consent is enforced when sorting runs, not just when settings are
  saved (`sorter.js:258` compares the account against `agreedAccount`).
- Every action pinned in CI and release workflows uses a commit SHA, and
  checkout doesn't keep credentials.
