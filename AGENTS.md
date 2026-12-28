# Sift

Sift is an Electron app for triaging Gmail from the keyboard. It uses plain JavaScript modules typed with JSDoc. It has no bundler or UI framework.

`CLAUDE.md` is a symlink to this file. `README.md` is for people who use Sift.

## Commands

Run all of these before you commit:

```sh
pnpm format && pnpm check && pnpm test && pnpm e2e
```

On Linux without a display, `pnpm e2e` and `pnpm smoke` need `xvfb-run`. See `docs/development.md`.

After you change packaging, also run `pnpm run pack && pnpm smoke`. `pnpm run pack` skips signing on purpose. Do not run `electron-builder` for macOS without `-c.mac.identity=null`, because it can pick any certificate in the keychain. It also treats `identity=-` as a search term, so that setting does not mean ad hoc signing.

## Structure

```mermaid
flowchart LR
  page["ui/ (page)"] -- "fetch /api/…" --> api["src/core/api.js"]
  main["src/electron/main.js"] -- "app://sift/" --> api
  dev["src/dev-server.js"] -- "HTTP, sample inbox only" --> api
  api --> session["src/auth/session.js"]
  session --> gmail["mailbox-gmail.js"]
  session --> mock["mailbox-mock.js"]
  gmail --> client["gmail-client.js + quota.js"]
  client --> google["Gmail API"]
  api --> sorter["src/sorting/sorter.js"]
  sorter --> chat["Ollama language model (local)"]
  sorter --> lmStudio["LM Studio language model (local)"]
  sorter --> claude["Claude API"]
  sorter --> decision["decision.js"]
  decision --> ollama["Ollama decision model (local)"]
  decision --> jev["Jev (TypeSafe API)"]
  main --> stores["src/core/stores.js"]
  stores --> files["preferences.json + secrets.json"]
```

| Path            | Contents                                                                       |
| --------------- | ------------------------------------------------------------------------------ |
| `src/core/`     | Mail, Gmail, actions, API routes, stores, and logging. Never imports Electron. |
| `src/auth/`     | Google sign-in, saved credentials, and the session. Never imports Electron.    |
| `src/sorting/`  | Categories, the five engines, and their settings. Never imports Electron.      |
| `src/electron/` | The window, menu, secret storage, updates, and startup.                        |
| `ui/`           | The page. Add a new file to the list in `src/core/assets.js` or it won't load. |
| `scripts/`      | Starting Sift from source, scoring engines, and the check on a packaged app.   |
| `test/`         | Unit tests, with fakes for Gmail and Google, and invented mail for scoring.    |
| `e2e/`          | Playwright tests that drive the real app with a fake Google inside it.         |
| `build/`        | The icon, macOS entitlements, and disk image background, for electron-builder. |
| `docs/`         | Guides to development and releases, and dated designs and plans.               |

Modules export factories that take their dependencies, such as `createSession({ store, fetcher, openBrowser })`. Keep module-level state out of `src/`.

## Rules

- **The page is untrusted.** It has no Node access, preload script, or IPC. It reaches Sift only through `fetch` to `app://sift/api/…`. Don't open a network port for it.
- **Links come from mail.** Send every link through `openInBrowser`, which allows only `http` and `https`. Sift itself sends a request to one only for a one-click unsubscribe, and only through `createPublicFetch`, which connects to nothing but public addresses. The ordinary `fetcher` can reach this computer and its network.
- **The repository is public.** The mail in `test/` is invented. Never commit a real email, even with the names changed.
- **Logs are private.** Never log tokens, API keys, client secrets, query strings, addresses, subjects, message previews or text, label names, categories, sorting preferences or their length, request bodies, or unsubscribe paths. Use the helpers in `logging.js`. Tests enforce this.
- **Credentials are never written unencrypted.** Sign-in and API keys go in `secrets.json` only as `safeStorage` ciphertext. Without secret storage, they stay in memory.
- **Settings live in electron-store, never in the page.** The page changes them through the API, where the main process checks them.
- **Only `src/electron/` imports `electron-store`.** Everything else takes a store from `createStores`.
- **Real Gmail is for the desktop app.** The development server has no authentication, so it serves only the sample inbox. It refuses API requests that come from other websites because it can hold a paid API key.
- **The inbox changes while people act.** Capture message IDs when a dialog opens. After a failure, put the cursor back where it was with `keepPlace`. Read labels through `mailbox.current` before you change them, because undo depends on them.
- **Models only label mail.** Nothing in `src/sorting/` may change mail or reach an action, because emails can try to instruct the model. Send a model only what `describeEmail` returns (or `describeMail`, which numbers several emails for a language model), plus the user's sorting preferences. The preferences are trusted text from the user, so they go only in instructions, never alongside the mail, and never in a decision request's `state`.
- **Mail leaves this computer only with consent.** Claude and Jev each need `consent` every time their settings are saved, and each agreement covers that engine, one Gmail account, and what the page said would be sent. When you send a provider more, update the `#disclosure` paragraph in `ui/sorting.js` and `PRIVACY.md`, and raise `disclosure` in `sorter.js` so that Sift asks again. Raise it on every such push, because people can run the builds from CI. Ollama models that run in the cloud are refused, and so are LM Studio models on the user's other devices.
- **Claude uses an API key.** Anthropic's terms don't let an app route requests through a user's subscription, so don't add Claude sign-in or call their `claude` command.
- **Only the user can retry failed messages.** The sorter counts messages that got no category. It doesn't ask about them again by itself because another request can cost money. The user's request covers one run, so messages that it doesn't reach stay failed.
- **Drawing must not move the focus.** The page redraws every second while mail loads. Use `redraw` in `ui/dom.js` for anything that redraws, and give each item a `data-key`.
- **Actions reach only what is on show.** Use `reachable()` in `ui/app.js`, not `groups`, to choose messages.
- **Every Gmail call has a cost.** Add new calls to the table in `quota.js`, which throws for calls it doesn't know. Each retry is paid for as well. Mark bulk reads as `background` so that they never delay a keypress.
- **Sift installs an update only where something checks who made it.** That is macOS, which compares signatures. Windows packages are unsigned, and electron-updater checks nothing on Linux, so Sift only announces updates there. `updater.js` decides.
- **Users see failures.** Give each new sign-in failure a code and a message in `sign-in-error.js`, and each new sorting failure one in `sorting/problem.js`.

## Things that surprise people

- macOS takes the app's name and icon from the bundle it runs from, and `app.setName` can't change them. `pnpm start` therefore runs a copy of `Electron.app` that `scripts/brand-electron.js` makes in `node_modules/.cache/sift`. Its executable must still be called `Electron`, because Electron takes any other name to mean that the app is packaged.
- Electron itself remembers the window's place, in its own `Local State` file, through `windowStatePersistence`. It isn't one of Sift's settings.
- The menu reaches the page by pressing one of its buttons with `pressButton`, so that the page still needs no IPC.
- Never use top-level `await app.whenReady()`. Electron becomes ready only after the entry module finishes, so it never resolves.
- Electron 46 removed the synchronous `safeStorage` methods, so only the asynchronous ones exist. Sift pins a 46 beta until `46.0.0` ships.
- `GET /api/categories` starts the Gmail load if nothing has loaded, so the page must not call it before the user presses **Load my inbox**.
- Decision models answer only on `/v1/systemone`. Ollama's `/api/chat` returns 400 for them.
- LM Studio's HTTP API can't keep mail on this computer. With LM Link, it passes requests to the user's other devices, prefers the one that they chose, and never says which device answered. A request that names an unknown model is answered by any that is loaded. Sift therefore uses LM Studio's SDK, always with `deviceIdentifier: null`, and checks where the model is before it sends mail. LM Studio Bionic, a separate app with models in the cloud, can answer the same SDK. Only `/lms-status` tells them apart, by its `package`, and LM Studio's other server answers 200 to any path.
- LM Studio's SDK needs an address. Left to find LM Studio itself, it leaves rejections unhandled when it can't, and those stop Sift. Its errors have no codes, and their text can list the user's models, so never log them. When a request is aborted, it returns an empty answer instead of throwing. It also keeps listening to a request's signal after the request ends, and throws where nothing can catch it if that signal is aborted once the connection is closed. Make each request through `request` in `lm-studio.js`, which prevents that. It throws at an API token of the wrong shape, so check one with `isLmStudioToken` first. Given no token, it takes `LM_API_TOKEN` from the environment, so `connectToLmStudio` makes Sift a guest instead.
- LM Studio gives a loaded model to anyone who asks for it, and ignores the context length in the request. A model that Sift loaded before the user let it think has too little context, so `lm-studio.js` unloads it and loads it again. It knows Sift's copy by its `ttlMs`, which is null for one that the user loaded. Never unload that one. LM Studio fails to load a model with more context than its `maxContextLength`, or than there is memory for. In the second case, Sift loads it with the context of a model that doesn't think, and remembers that copy by its `instanceReference`, so that it doesn't try again for every batch.
- LM Studio puts an answer in `reasoningContent`, even one with no thinking in it, unless `enableThinking` is false.
- Telling a model not to think doesn't always work. Muse Glimmer 1.5 ignores `enableThinking: false` in LM Studio, so Sift also sets `reasoningBudget` to 0, except for gpt-oss, which then sorts worse or answers nothing. In Ollama, `think: false` only makes Muse Glimmer 1.5 think less, so Sift ends the conversation with a thought that the model has already finished. `/api/show` lists what a model's `think` can be, and has `false` only if it can be turned off. `think: true` is an error for a model that can't think, so to allow thinking, Sift leaves `think` out.
- Importing `electron` in plain Node tries to download Electron, and so does `electron-store`. Unit tests pass `conf` to `createStores`.
- electron-store registers an `ipcMain` listener when constructed. With no preload and a sandboxed window, the page can't reach it. Never call `Store.initRenderer()`, and don't add a preload to "fix" the "no IPC" rule.
- GitHub's `X-GitHub-Reason` says why someone follows a thread, not what the email asks. A review request leaves `review_requested` on every later email about that pull request, so only `knownCategory` skips the model, and only for the reader's own activity. GitHub calls the reader's own pushes `push`, not `your_activity`, so compare the accounts instead. Its documentation doesn't mention these headers.
- Gmail reports rate limits as 403 as well as 429, and omits `labelIds` from a message that has no labels.
- On Windows, Playwright puts each argument in quotes without escaping backslashes. An app path that ends in one takes in the rest of the command line, and the launch times out.
- GitHub accepts code scanning results only from public repositories, or from organisations that pay for Code Security. This one is public. If it ever goes private, the DevSkim workflow keeps its results as an artifact instead.
- Playwright can't attach to a packaged app. Electron's fuses, which are switches set at build time, turn off the debugging it needs. That is why `scripts/smoke-packaged.js` reads the log.
- CI offers its packages for download, as `docs/ci-builds.md` describes. On Windows and Linux it also installs them and starts Sift, through `.github/actions/check-packages`, which the release workflow shares. On macOS that action only checks the apps in the disk images. An artifact zipped by `upload-artifact` loses executable bits, so CI uploads finished files with `archive: false`, which takes one file at a time and ignores `name`.
- `checkForUpdatesAndNotify` in electron-updater leaves a failed download as an unhandled rejection, which stops the app. Use `createUpdateCheck`.
- Each system must build both architectures in one run. macOS and Windows update manifests don't include the architecture in their names.
- `spellcheck: false` doesn't stop Electron asking Google for a spelling dictionary at startup on Windows and Linux, and neither does `setSpellCheckerEnabled(false)`. `setSpellCheckerLanguages([])` in `window.js` does, so keep it.
- An unpackaged Sift uses the same data folder as an installed one, and only one can run on a folder at a time. Pass `--user-data-dir` to keep them apart.
- Read the v26 documentation for electron-builder. The unversioned pages describe v27.

## Further reading

- Which file to open for a task, key symbols, and integration points: `ATLAS.md`. It lists line numbers, which go out of date, so update it with `/turbocharge:atlas` after you move code. It keeps lines that start with 📌.
- Environment variables, switches, scoring engines, tests, and API routes: `docs/development.md`
- Releases and signing: `docs/releasing.md`

The files in `docs/superpowers/` record why Sift was built as it was. They are finished work, not tasks to carry out. Each starts with a note on what has changed since. Where one disagrees with this file or the code, it is out of date.

- Desktop app: `docs/superpowers/specs/2026-12-22-desktop-app-design.md`
- Stores and sorting engines: `docs/superpowers/specs/2026-12-24-storage-and-sorting-engines-design.md`
- Progress bars: `docs/superpowers/specs/2026-12-24-progress-bars-design.md`
