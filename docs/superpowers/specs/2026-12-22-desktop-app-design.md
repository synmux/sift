# Sift as a published desktop app

> **Status on 25 December 2026:** release 1 is built, and merged to `main` on 24 December. It hasn't been published. The owner has confirmed that it works with real Gmail on macOS, so a Personal mode client does accept `gmail.modify`. Nobody has tried real Gmail on Windows or Linux yet. Release 2 hasn't started. This is a record of the design, and `AGENTS.md` describes Sift as it is now.
>
> What has changed since:
>
> - Sift uses Electron 46, not 45, and Node 26, not 24.
> - Settings and encrypted secrets are in electron-store files, not files of their own. The theme is there too, not in `localStorage`. See [the storage design](2026-12-24-storage-and-sorting-engines-design.md).
> - The sign-in screen asks for the client file before the Gmail API.
> - Sorting can send mail to Claude or Jev if the user agrees, so mail no longer always stays on the device.
> - The repository is public, and the `electron` branch is gone.

## Context

Sift is a local Node server plus a vanilla JS page. Connecting it to Gmail means creating a Google OAuth client, going through the OAuth Playground and pasting a refresh token into environment variables. The goal is a cross-platform desktop app that anyone can install and sign in to.

**Decisions**

- **Sign-in:** each user's own Google client first (Personal mode), then one-click sign-in once Google has verified a shared client.
- **Signing:** macOS signed and notarised. Windows unsigned for now. Linux needs no signing.
- **Server mode:** real Gmail access is desktop only. The browser version stays as a fake-inbox mode for development and tests.

**Outcome of this plan:** release 1, with own-client sign-in, ready to publish. One-click sign-in is release 2, outlined at the end.

## Approach

**Electron 45 with electron-builder 26, plain JS, no bundler.** The backend is already Node, so it carries over. Tauri would need a Rust rewrite or a bundled Node.

**No network port for the app.** The page loads from a private `app://sift/` scheme through `protocol.handle`. The page's existing `fetch("/api/…")` calls keep working, and no other program can reach the API. (Today any local process can read mail from `GET /api/unread`.) No preload script or IPC is needed.

**Structure:** split `server.js` (852 lines, module-level state) into factories that take their dependencies.

| Path                | Contents                                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`         | `mail.js` (`normalize`, `bodyText`), `gmail-client.js` (`tracedFetch`, `fetchWithBackoff`), `quota.js`, `mailbox-gmail.js`, `mailbox-mock.js`, `actions.js` (actions, undo, unsubscribe), `api.js` (`Request` → `Response`), `logging.js` |
| `src/auth/`         | `client-config.js`, `google-oauth.js`, `loopback.js`, `credential-store.js`, `session.js`                                                                                                                                                 |
| `src/electron/`     | `main.js`, `window.js`, `menu.js`, `secure-storage.js`, `updater.js`                                                                                                                                                                      |
| `src/dev-server.js` | HTTP adapter over `api.js`, fake inbox only                                                                                                                                                                                               |
| `ui/`               | `index.html`, `app.js`, `style.css`, sign-in screen                                                                                                                                                                                       |
| `test/`, `e2e/`     | Existing tests moved; new unit tests; Playwright tests                                                                                                                                                                                    |

`src/core` and `src/auth` never import Electron, so `node --test` covers them. Existing helpers and the log privacy rules in `logging.js` are reused as they are.

## Sign-in design

```text
┌──────────────────────────────────────────────┐
│  ≋ Sift                                      │
│  Connect your Gmail account                  │
│  Sift reads, labels, archives and sends      │
│  unsubscribe emails. Mail stays on this      │
│  device and is never sent to us.             │
│                                              │
│  1  Create a Google client        [Open ↗]   │
│  2  Turn on the Gmail API         [Open ↗]   │
│  3  Drop the JSON file here    [Choose file] │
│                                              │
│  [ Sign in with Google ]   Try a sample inbox│
└──────────────────────────────────────────────┘
```

- **Flow:** system browser, PKCE (S256), random `state`, one-shot listener on `127.0.0.1` with a random port and a five-minute timeout. Scope is `gmail.modify` only. The account's address comes from `users.getProfile`, so no extra scopes.
- **Client file:** accept only Google's Desktop (`installed`) JSON. Reject Web client files with a message that says what to do instead.
- **Storage:** client details and refresh token, encrypted with Electron's async `safeStorage`, in the user data folder. The sync API is removed in Electron 46. If Linux has no secret store, keep the session in memory and say so; never write plaintext.
- **API:** `GET /api/session`, and `POST /api/session/{client,sign-in,cancel,sign-out,demo}`.
- **Failures with their own message:** consent declined, timeout, expired or revoked token (`invalid_grant` returns to sign-in and keeps the client), Gmail API not enabled. Google reports a Workspace admin block on its own page and never tells Sift, so the README covers that one.
- **Sign out:** revoke at Google and delete the token. A separate option forgets the client too.
- **Built-in client:** read from a gitignored file that CI injects at build time. If it is absent, only the own-client route appears. Release 2 is therefore mostly paperwork.

## Quota design

Google's current limit is 6,000 units per user per minute, and a message summary costs 20. The existing 10-at-a-time loader would hit that at about 300 messages.

- **Pacing:** a sliding-window limiter gives background loading 4,000 units a minute and keeps the rest for actions and previews, so pressing `e` never waits behind loading.
- **Partial results:** newest 200 messages at once, then 200 a minute. The page shows "Loaded 200 of 1,000" and keeps the current sender, focus and selection as more arrive. The 1,000 cap stays.
- **Caching:** keep summaries in memory for the session instead of 30 seconds, and pick up label changes through `history.list` (2 units). A 404 triggers a full reload. Nothing is cached on disk.
- **Undo:** group messages by identical label change. Today it makes one 50-unit call per message.
- **Retries:** also treat 403 `rateLimitExceeded` and `userRateLimitExceeded` as retryable, waiting at least one second.

## Steps

Each step ends with tests passing and its own commit, on the `electron` branch.

1. **Record the design.** Save this as `docs/superpowers/specs/2026-12-22-desktop-app-design.md`, then write the task-level plan with the `writing-plans` skill. Save the Google, signing and quota research to Basic Memory.
2. **Test the two risky assumptions** with throwaway code:
   - A Personal mode Desktop client accepts `gmail.modify`. Google's docs imply it but never say so. _Needs the owner in Google's console._ If it fails, stop and rethink sign-in.
   - `app://sift/` works with the current CSP, `localStorage` and POST requests.
3. **Split `server.js`** with no behaviour change. Move the tests with it, and replace the `?query` re-import trick with factory calls.
4. **Quota work**, as above.
5. **Sign-in**, test-first, against a fake Google server that exists only in tests.
6. **Electron shell:**
   - Sandbox and context isolation on, all permission requests denied, navigation blocked.
   - New windows denied; `http(s)` links open in the system browser. This replaces the popup handling in `app.js`.
   - Single instance, a standard menu (macOS copy and paste needs one), and rotating log files with Help → Open Logs.
7. **UI:** sign-in screen, account and sign-out control, loading progress. Open Gmail links by account address instead of the hard-coded `/u/0/`. Replace the footer link, which points to a private Devin session, with GitHub issues.
8. **Packaging** (`electron-builder.yml`):
   - macOS `dmg` and `zip`, Windows NSIS, Linux AppImage and `deb`; x64 and arm64.
   - Hardened runtime, notarisation, fuses locked down, app icon from the ≋ mark.
   - Updates through `electron-updater` and GitHub Releases, installed on restart.
9. **CI:** tests on macOS, Windows and Linux for each push. A version tag builds all platforms into a **draft** release for the owner to publish.
10. **Docs and housekeeping:** rewrite the README, add `LICENSE` (MIT), `PRIVACY.md`, and `AGENTS.md` with its `CLAUDE.md` symlink. Pin Node 24 to match Electron's runtime (currently 26). Add type checking of the JSDoc with `tsc`. Run user-facing copy through `slop-cop`.

## Defaults chosen by the implementer

- One Gmail account at a time.
- "Try a sample inbox" on the sign-in screen, so people can look before doing Google's setup. The fake inbox already exists.
- No offline mail cache, as Google requires stored mail to be encrypted.
- App ID `as.syn.sift`.

## Needed from the owner

| When           | What                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------- |
| Step 2         | Create a Personal mode project and Desktop client, and turn on the Gmail API                    |
| Step 8         | Apple Developer Program membership, a Developer ID certificate and an App Store Connect API key |
| Step 9         | Add those as GitHub Actions secrets, and approve pushing                                        |
| Before release | Approve making the repo public. It is private now, and auto-update needs public releases        |

**Before going public:** run a dedicated secret scanner over the full history and review the commit metadata. Nothing is pushed, published or rewritten without the owner's approval.

## Verification

- **Unit:** `pnpm test`. All 24 existing tests keep their intent, apart from the ones whose caching behaviour changes on purpose. New tests cover PKCE, state mismatch, timeout, token refresh, sign-out, limiter priority, history sync and grouped undo, and check that no secrets reach the logs.
- **End to end:** Playwright drives the unpackaged app with the fake inbox: navigation, done, undo, label, unsubscribe and the sign-in screen.
- **Packaged build:** CI launches each build and waits for its "window ready" log line. Playwright can't attach here because the fuses block it.
- **Signing:** `codesign --verify --deep --strict` and `spctl --assess` on the macOS build, then an update from one test version to the next.
- **By hand with real Gmail:** sign in, triage, undo, restart (still signed in), sign out (gone from Google's permissions page), and a large inbox to watch pacing.
- **Real machines:** Windows VM for install and the SmartScreen warning. Ubuntu for `deb` and AppImage, checking that the sandbox starts and the no-secret-store case.

## Release 2: one-click sign-in (separate plan)

1. Create a separate Google Cloud project, External audience, with a Desktop client.
2. Publish a homepage, privacy policy and terms on a domain the owner controls, for example `sift.syn.as`.
3. Record the demo video and submit for restricted-scope verification. Google says this can take several weeks.
4. Add the client to CI once approved. Shipping it earlier would use up the 100-user lifetime limit.

**Open risk:** Google may ask for its annual security assessment. Its rules tie that to server access, which Sift doesn't have, but no page explicitly exempts device-only apps.
