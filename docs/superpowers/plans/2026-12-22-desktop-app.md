# Sift desktop app implementation plan

> **Status on 25 December 2026:** built, and merged to `main` on 24 December. This is a record, not work to carry out.
>
> The gate in Task 3 was passed last. On 25 December, the owner confirmed that Sift works with their real Gmail on macOS, through a Personal mode client. Nobody has tried real Gmail on Windows or Linux yet.
>
> What has changed since:
>
> - Sift uses Electron 46, not 45, and Node 26, not 24.
> - Credentials are in `secrets.json`, and the credential store takes a `slot` instead of a `path`.
> - `external-links.js` is in `src/core/`. `inbox.js` and `log-file.js` don't exist: their work is in `mail.js`, `mailbox-gmail.js`, and `logging.js`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Sift as a signed-in, installable desktop app on macOS, Windows and Linux.

**Architecture:** `server.js` becomes a set of factories in `src/core` and `src/auth` that never import Electron. One `Request` → `Response` API serves both the Electron `app://sift/` scheme and a fake-inbox dev server. Electron adds windows, encryption, menus and updates around it.

**Tech stack:** Electron 45, electron-builder 26, electron-updater 6, LogTape 2.4, `node --test`, Playwright (`_electron`).

**Spec:** `docs/superpowers/specs/2026-12-22-desktop-app-design.md`

## Global constraints

- Plain ES modules with JSDoc types. No bundler, no React, no single-letter names, UK English in copy and comments.
- Code in `src/` must run on Node 24.24 (Electron 45's runtime).
- Never `await app.whenReady()` at the top level of the entry module: it deadlocks startup (confirmed by the spike). Use `.then()`.
- Use only the async `safeStorage` methods. The sync ones go in Electron 46.
- Logs never contain tokens, client secrets, query strings, message content or unsubscribe paths.
- OAuth scope is exactly `https://www.googleapis.com/auth/gmail.modify`.
- Client credentials are never committed. A built-in client comes from the gitignored `build/oauth-client.json`.
- Commits use Conventional Commits with GitMoji. Nothing is pushed without the owner's approval.

## Review focus

1. **A message deleted between listing and loading** (404): skip it and load the rest. Task 2.
2. **Going offline or sleeping during a long load:** keep what is loaded, show the error, and resume on refresh. Task 2.
3. **Abandoned or repeated sign-in:** a second click replaces the first attempt, and its listener closes. Task 3.
4. **A credentials file that cannot be decrypted** (restored to another machine): start signed out with an explanation, not a crash. Task 3.
5. **An unsubscribe link that is not `http(s)`** (`file:`, `smb:`): never opened. Task 4.

## Task 1: Split `server.js` without changing behaviour

**Files:** create `src/core/{logging,http,parallel,mail,gmail-client,mailbox-gmail,mailbox-mock,inbox,actions,assets,api}.js` and `src/dev-server.js`. Move `index.html`, `app.js` and `style.css` to `ui/`, and tests to `test/`. Delete `server.js`.

**Produces:**

- `createFetcher({ fetch?, sleep? })` → `{ tracedFetch(url, options, trace), fetchWithBackoff(url, options, trace) }`, where `trace` is `{ logger, target }`
- `createGmailClient({ auth, fetcher })` → `{ request(path, options?) }`, where `auth` is `{ accessToken(): Promise<string>, invalidate(token): void }`
- **Mailbox** (Gmail and mock): `{ kind, unread(), metadata(id), full(id), modify(ids, add, remove), labels(), createLabel(name), send(raw) }`
- `groupMessages(messages)` → sender groups; `createActions({ mailbox, fetcher })` → `{ perform(data), undo() }`
- `createApi({ getWorkspace, assets })` → `(request: Request) => Promise<Response>`; `getWorkspace()` returns `{ mailbox, actions }`
- `createDevServer(handle)` → `http.Server`

- [x] Move the tests, replacing `?query` re-imports with factory calls. Keep every existing assertion except the cross-origin check, which protected a server that held real mail.
- [x] Run `pnpm test`. Expect import failures.
- [x] Move the code into the modules above.
- [x] Run `pnpm test`. Expect all 24 tests to pass. Load the dev server and check the page.
- [x] Commit.

## Task 2: Fit Gmail's quota

**Files:** create `src/core/quota.js` and `ui/{api,dom,theme,view}.js`. Modify `gmail-client.js`, `mailbox-gmail.js`, `actions.js`, `api.js` and `ui/app.js`.

**Produces:**

- `createQuota({ perMinute = 5800, backgroundPerMinute = 4000, now?, sleep? })` → `{ spend(units, { background }) }`
- `costOf(method, path)` → units: `messages/{id}` 20 (metadata) or 60 (full), `messages` 5, `history` 2, `profile` 1, `labels` 1 (GET) or 5 (POST), `messages/batchModify` 50, `messages/send` 100
- `mailbox.unread({ refresh, waitMs = 2000 })` → `{ messages, loaded, total, complete, truncated, error }`
- `GET /api/unread` starts a refresh; `GET /api/unread?continue=1` returns progress without listing again
- `keepPlace({ index, email, messageId, selected }, groups)` → `{ index, focus, selected }`, so the current sender, message and selection survive new results

- [x] Test `createQuota` with a fake clock: background stops at 4,000 and resumes as the window slides; an interactive request made while background waits is granted at once; order within a lane is first come, first served.
- [x] Test the mailbox: newest messages load first; a partial result reports `complete: false`; a 404 on one message is skipped; a network failure keeps loaded messages and a later refresh fetches only the missing ones; a second refresh costs no `messages.get`.
- [x] Test history sync: label changes made elsewhere appear; a 404 from `history` clears the cache.
- [x] Test retries on 403 `rateLimitExceeded` and `userRateLimitExceeded`, with a wait of at least one second when Google gives none, and no retry on other 403s.
- [x] Test undo: 300 messages with one shared change make one `batchModify` call.
- [x] Implement, run `pnpm test`, commit.

## Task 3: Sign-in

**Files:** create `src/auth/{client-config,google-oauth,loopback,credential-store,token-source,session}.js` with a test file each, plus `test/fake-google.js`.

**Produces:**

- `parseClientFile(text)` → `{ clientId, clientSecret, projectId }`, or throws `SignInError` with code `client_not_json`, `client_is_web` or `client_unrecognised`
- `createPkce()` → `{ verifier, challenge }`; `createGoogleOAuth({ fetcher })` → `{ authorisationUrl(…), exchangeCode(…), refresh(…), revoke(token) }`
- `listenForCallback({ state, timeoutMs = 300_000 })` → `Promise<{ redirectUri, code: Promise<string>, close() }>`
- `createCredentialStore({ path, cipher })` → `{ load(), save(credentials), clear(), isPersistent() }`, where `cipher` is `{ available(), encrypt(text), decrypt(bytes) }`, all async
- `createSession({ store, builtInClient, openBrowser, … })` → `{ restore(), state(), setClient(text), signIn(), cancel(), signOut({ forgetClient }), startDemo(), workspace() }`
- `state()` → `{ status: "signed_out" | "signing_in" | "signed_in" | "demo", account, client: "own" | "built_in" | null, projectId, persistent, notice }`
- `/api/session` routes. Mail routes answer 401 with `code: "signed_out"` when there is no workspace.

- [x] Test PKCE against RFC 7636 appendix B: `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk` → `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`.
- [x] Test the listener: binds `127.0.0.1` only; wrong `state`, wrong path and a second callback are refused; `access_denied` and timeout reject with their own codes.
- [x] Test the store: file mode `0600`, atomic replace, no plaintext on disk, unreadable file gives a notice, unavailable cipher keeps the session in memory.
- [x] Test the session end to end against the fake Google server: sign in, restart and restore, `invalid_grant` returns to signed out and keeps the client, sign-out revokes, a second sign-in replaces the first, Gmail API disabled, no secrets in logs.
- [x] Implement, run `pnpm test`, commit.
- [x] **Gate:** sign in with a real Personal mode client. If Google refuses `gmail.modify`, stop. _Confirmed on macOS on 25 December 2026._

## Task 4: Electron shell

**Files:** create `src/electron/{main,window,menu,secure-storage,external-links,log-file}.js`. Modify `ui/app.js` and `package.json`.

- `isExternalLink(url)` → `true` only for parseable `http:` and `https:` URLs. Unit-tested with `file:`, `smb:`, `javascript:` and malformed input.
- Windows: sandbox, context isolation, no Node integration, permissions denied, navigation blocked, new windows denied and passed to `shell.openExternal` through `isExternalLink`.
- Single instance, standard menu without Reload in packaged builds, Help → Open Logs, rotating log file.
- Logs `Sift window ready` once the page has loaded. The packaged smoke test waits for this line.

- [x] Write the unit test and the Playwright test (`e2e/app.test.js`): fake inbox navigation, done, undo, label, unsubscribe, blocked navigation.
- [x] Implement, run `pnpm test` and `pnpm e2e`, commit.

## Task 5: Sign-in screen and inbox controls

**Files:** create `ui/connect.js`. Modify `ui/{index.html,app.js,style.css}`.

- Order on screen: create the client, drop the file, turn on the Gmail API. The file names the project, so the API link can point straight at it.
- The data-use statement sits directly above the sign-in button, as Google requires.
- Account menu with sign out and "forget this Google client"; "Loaded 200 of 1,000"; Gmail links use `authuser=<address>`.
- The footer links to `https://github.com/synmux/sift/issues`.

- [x] Extend the Playwright test: bad client file, web client file, sample inbox, sign out, keyboard-only use.
- [x] Implement, check both themes by screenshot, run all tests, commit.

## Task 6: Packaging and updates

**Files:** create `electron-builder.yml`, `build/{icon.png,entitlements.mac.plist}`, `src/electron/updater.js` and `scripts/smoke-packaged.js`.

- App ID `as.syn.sift`. Targets: `dmg`, `zip`, `nsis`, `AppImage`, `deb`, for x64 and arm64.
- Fuses: `runAsNode`, `enableNodeOptionsEnvironmentVariable`, `enableNodeCliInspectArguments` and `grantFileProtocolExtraPrivileges` off; ASAR integrity and `onlyLoadAppFromAsar` on.
- Updates download in the background and install on restart. Off when unpackaged.

- [x] Build for this Mac unsigned, run the smoke script, inspect the package for stray files, commit.

## Task 7: CI, docs and housekeeping

**Files:** create `.github/workflows/{ci,release}.yml`, `.github/dependabot.yml`, `LICENSE`, `PRIVACY.md`, `AGENTS.md`, `CLAUDE.md` (symlink) and `tsconfig.json`. Rewrite `README.md`. Update `mise.toml`, `env.example`, `package.json` and the Serena logging memory.

- `pnpm check` runs `tsc` over the JSDoc types. CI runs check, test and e2e on three systems.
- A `v*` tag builds a draft release. Actions are pinned by commit.
- Node pinned to 24 in `mise.toml` and `engines`.

- [x] Run all copy through `slop-cop`, run every check, commit.
- [x] Final review of the whole branch by a fresh reviewer, then fix what it finds.
