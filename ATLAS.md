# ATLAS — Sift

Last updated: 2026-12-28

## Where to Look

| I want to...                                  | Open                                                  | Why                                                                                                    |
| --------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| See how everything is wired together          | `src/electron/main.js`                                | `start()` builds the stores, session, sorter, and API, and passes each its dependencies                |
| Add or change an API route                    | `src/core/api.js`                                     | Mail routes are here; `*-routes.js` and `preferences.js` add the rest                                  |
| Change what an action does to mail            | `src/core/actions.js`                                 | Archive, read, star, label, unsubscribe, and the undo stack                                            |
| Change a keyboard shortcut                    | `ui/app.js`                                           | Key lists at the top, the `keydown` handler near the end, and `showHelp`; the README has a table too   |
| Change how the inbox is drawn                 | `ui/app.js`                                           | `render` and `renderGroups`; the static markup is in `ui/index.html`                                   |
| Change how Gmail is loaded, cached, or synced | `src/core/mailbox-gmail.js`                           | Listing, background loading, history sync, and the 1,000-message limit                                 |
| Make a new Gmail call                         | `src/core/gmail-client.js`                            | One method for each call; its cost goes in `src/core/quota.js`                                         |
| Change how failed requests are retried        | `src/core/http.js`                                    | `createFetcher` makes and logs every request, apart from update checks and LM Studio's own connection  |
| Fix how a sender or subject is read           | `src/core/mail.js`                                    | Parses `From`, unsubscribe, and GitHub headers, and groups by sender                                   |
| Change one-click or emailed unsubscribes      | `src/core/actions.js`                                 | `unsubscribeFromSenders` chooses the method; `src/core/public-fetch.js` guards the request             |
| Change the categories or the model's guidance | `src/sorting/categories.js`                           | Descriptions, guidance, and exactly what a model sees of an email                                      |
| Change when sorting runs, stops, or retries   | `src/sorting/sorter.js`                               | Batches, failures, consent, and API keys                                                               |
| Change one sorting engine                     | `src/sorting/`                                        | `ollama.js`, `lm-studio.js`, `claude.js`, and `jev.js`; `decision.js` is shared by the decision models |
| Change the AI settings dialog                 | `ui/sorting.js`                                       | `showSortingSettings`; the checks on what it saves are in `src/sorting/settings.js`                    |
| Change Google sign-in                         | `src/auth/session.js`                                 | The sign-in state machine; OAuth itself is in `src/auth/google-oauth.js`                               |
| Reword an error                               | `src/sorting/problem.js`, `src/auth/sign-in-error.js` | Codes and messages for sorting and for sign-in                                                         |
| Change what is saved, or where                | `src/core/stores.js`                                  | Sections of `preferences.json` and slots of `secrets.json`                                             |
| Change the window, links, or permissions      | `src/electron/window.js`                              | `createWindow`, `openInBrowser`, and `restrictWebContents`                                             |
| Change colours or the theme                   | `ui/style.css`                                        | Theme variables are at the top; `ui/theme.js` switches, and `src/core/preferences.js` saves            |
| Change the progress bars                      | `ui/progress.js`                                      | Wording and drawing; `followLoad` and `followSorting` in `ui/app.js` poll for the numbers              |
| Add mail to the sample inbox                  | `src/core/mailbox-mock.js`                            | The same `Mailbox` contract as Gmail, in memory                                                        |
| Add a log message                             | `src/core/loggers.js`                                 | One logger for each area; the redacting helpers are in `src/core/logging.js`                           |
| Compare sorting models                        | `scripts/score-sorting.js`                            | Scores any engine on the invented inboxes in `test/`                                                   |
| Fake Gmail, Google, or a model in a test      | `test/fake-gmail.js`, `test/fake-google.js`           | Also `test/fake-models.js`, and `test/fake-lm-studio.js` for LM Studio's real SDK                      |
| Drive the real app in a test                  | `e2e/launch.js`                                       | Starts it with its own profile and fakes, and has helpers to sign in and load mail                     |
| Change packages, icons, or signing            | `electron-builder.yml`                                | Every target; the artwork and entitlements are in `build/`                                             |
| Change how updates arrive                     | `src/electron/updater.js`                             | Decides between installing and announcing; `src/core/updates.js` does the checking                     |
| Change CI                                     | `.github/workflows/ci.yml`                            | Tests and packages on each system, with `.github/actions/check-packages`                               |
| Prepare a release                             | `docs/releasing.md`                                   | The steps; `.github/workflows/release.yml` carries them out                                            |
| Check what Sift promises about privacy        | `PRIVACY.md`                                          | The public promise; `#disclosure` in `ui/sorting.js` says it in the app                                |

## Entry Points

| File                            | Role           | Starts                                                                                       |
| ------------------------------- | -------------- | -------------------------------------------------------------------------------------------- |
| `src/electron/main.js`          | Desktop app    | `main` in `package.json`. Takes `--hidden` and `--user-data-dir`                             |
| `ui/index.html`                 | Page           | Loads `ui/app.js`, whose `start()` asks `/api/session` which screen to show                  |
| `scripts/start.js`              | `pnpm start`   | The app from source, in a branded copy of Electron on macOS                                  |
| `src/dev-server.js`             | `pnpm dev`     | An HTTP server with the sample inbox only                                                    |
| `scripts/score-sorting.js`      | Command line   | Scores one engine: `ollamaChat`, `ollamaDecision`, `lmStudioChat`, `claude`, or `jev`        |
| `scripts/smoke-packaged.js`     | `pnpm smoke`   | A packaged app, then reads its log to see whether it started                                 |
| `scripts/fetch-models.fish`     | Command line   | Downloads models for scoring, into Ollama and LM Studio                                      |
| `.github/workflows/ci.yml`      | CI             | Checks and tests, then packages offered as downloads                                         |
| `.github/workflows/release.yml` | Release        | A `v*` tag builds a draft release; started by hand, it is a rehearsal that publishes nothing |
| `.github/workflows/devskim.yml` | Security scan  | DevSkim, with results sent to code scanning                                                  |
| `.github/workflows/claude.yml`  | GitHub comment | Claude Code, on request; `claude-code-review.yml` reviews pull requests                      |

## Module Map

| Directory              | One-line purpose                                                       | Key files                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `./`                   | Settings for the tools, and documents for people                       | `package.json`, `electron-builder.yml`, `tsconfig.json`, `mise.toml`, `README.md`, `PRIVACY.md`, `TODO.md` |
| `src/`                 | The code outside the page; only the development server sits at its top | `dev-server.js`                                                                                            |
| `src/core/`            | Mail, Gmail, actions, API, stores, and logging                         | `api.js`, `actions.js`, `mail.js`, `mailbox-gmail.js`, `gmail-client.js`, `http.js`, `stores.js`           |
| `src/auth/`            | Google sign-in and saved credentials                                   | `session.js`, `google-oauth.js`, `loopback.js`, `token-source.js`, `credential-store.js`                   |
| `src/sorting/`         | Categories, the engines, and their settings                            | `sorter.js`, `categories.js`, `lm-studio.js`, `ollama.js`, `decision.js`, `settings.js`                    |
| `src/electron/`        | Window, menu, secret storage, and updates                              | `main.js`, `window.js`, `menu.js`, `updater.js`, `secure-storage.js`, `repository.js`                      |
| `ui/`                  | The page, as plain modules and one stylesheet                          | `app.js`, `sorting.js`, `connect.js`, `progress.js`, `dom.js`, `view.js`, `style.css`                      |
| `scripts/`             | Starting from source, scoring engines, and checking packages           | `start.js`, `brand-electron.js`, `score-sorting.js`, `scoring.js`, `smoke-packaged.js`                     |
| `test/`                | Unit tests, one file for most modules                                  | `sorting.test.js`, `session.test.js`, `gmail.test.js`, `log-capture.js`, `test-cipher.js`                  |
| `test/` (fakes)        | Stand-ins for services                                                 | `fake-gmail.js`, `fake-google.js`, `fake-models.js`, `fake-lm-studio.js`                                   |
| `test/` (scored mail)  | Invented emails with their right categories                            | `github-inbox.js`, `everyday-inbox.js`, `hostile-inbox.js`, `scored-email.js`                              |
| `e2e/`                 | Playwright tests of the real app                                       | `launch.js`, `fake-google-preload.cjs`, `app.test.js`, `sign-in.test.js`, `sorting.test.js`                |
| `build/`               | Inputs for electron-builder, not its output, which is `dist/`          | `icon.svg`, `background.svg`, `entitlements.mac.plist`                                                     |
| `docs/`                | Guides for contributors                                                | `development.md`, `releasing.md`, `ci-builds.md`                                                           |
| `docs/release-notes/`  | Notes for each release, named after its tag                            | `v1.0.0.md`                                                                                                |
| `docs/superpowers/`    | Finished designs and plans, kept as history                            | `specs/`, `plans/`                                                                                         |
| `.github/`             | Workflows, a shared action, and Dependabot                             | `workflows/`, `actions/check-packages/action.yml`, `dependabot.yml`, `CODEOWNERS`                          |
| `.serena/`             | Settings and one memory for the Serena agent                           | `project.yml`, `memories/logging-architecture.md`                                                          |
| `.agents/`, `.claude/` | Only ignore files, for the LogTape skill that `pnpm` links in          | `skills/.gitignore`; `.github/skills/` is the same                                                         |

## Key Symbols

(20-30 most-referenced; heuristic, not AST-exhaustive.)

| Symbol                | File:line-range                    | Kind     |
| --------------------- | ---------------------------------- | -------- |
| `createApi`           | `src/core/api.js:52-162`           | function |
| `createActions`       | `src/core/actions.js:32-351`       | function |
| `Mailbox`             | `src/core/mailbox-gmail.js:37-53`  | typedef  |
| `createGmailMailbox`  | `src/core/mailbox-gmail.js:78-349` | function |
| `createMockMailbox`   | `src/core/mailbox-mock.js:121-170` | function |
| `createGmailClient`   | `src/core/gmail-client.js:69-139`  | function |
| `createQuota`         | `src/core/quota.js:54-124`         | function |
| `createFetcher`       | `src/core/http.js:65-145`          | function |
| `createPublicFetch`   | `src/core/public-fetch.js:35-77`   | function |
| `Message`             | `src/core/mail.js:32-45`           | typedef  |
| `normalize`           | `src/core/mail.js:281-304`         | function |
| `groupMessages`       | `src/core/mail.js:342-371`         | function |
| `createStores`        | `src/core/stores.js:38-116`        | function |
| `log`                 | `src/core/loggers.js:7-17`         | const    |
| `json`                | `src/core/json.js:11-12`           | function |
| `statusError`         | `src/core/errors.js:10-11`         | function |
| `createSession`       | `src/auth/session.js:72-329`       | function |
| `createGoogleOAuth`   | `src/auth/google-oauth.js:56-176`  | function |
| `createSorter`        | `src/sorting/sorter.js:268-710`    | function |
| `Provider`            | `src/sorting/sorter.js:20-31`      | typedef  |
| `guidance`            | `src/sorting/categories.js:22-29`  | const    |
| `describeEmail`       | `src/sorting/categories.js:95-110` | function |
| `parseSettings`       | `src/sorting/settings.js:48-81`    | function |
| `createDecider`       | `src/sorting/decision.js:110-154`  | function |
| `createLmStudioChat`  | `src/sorting/lm-studio.js:165-411` | function |
| `openInBrowser`       | `src/electron/window.js:14-27`     | function |
| `perform`             | `ui/app.js:449-544`                | function |
| `showSortingSettings` | `ui/sorting.js:134-328`            | function |
| `redraw`              | `ui/dom.js:52-65`                  | function |
| `keepPlace`           | `ui/view.js:31-52`                 | function |

## Integration Points

| System                      | Config key                                                                                                        | Path                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Gmail API                   | None; uses the signed-in account                                                                                  | `src/core/gmail-client.js`, `src/core/quota.js`           |
| Google OAuth                | The user's client file, or `build/oauth-client.json` in a build that ships one; kept in the `google` secrets slot | `src/auth/google-oauth.js`, `src/auth/client-config.js`   |
| Ollama                      | `ollamaChatModel`, `ollamaDecisionModel`; the address is fixed                                                    | `src/sorting/ollama.js`                                   |
| LM Studio                   | `lmStudioChatModel`, and `lmStudioToken` if the user set one; tries five known ports                              | `src/sorting/lm-studio.js`                                |
| Claude API                  | `claudeModel`, `claudeKey`                                                                                        | `src/sorting/claude.js`                                   |
| Jev, from TypeSafe          | `jevKey`; the model is pinned in the code                                                                         | `src/sorting/jev.js`                                      |
| Senders' unsubscribe links  | None; the address comes from each email                                                                           | `src/core/public-fetch.js`, `src/core/public-address.js`  |
| GitHub Releases             | `publish` in `electron-builder.yml`                                                                               | `src/electron/updater.js`, `src/core/updates.js`          |
| The system's secret storage | None; Electron's `safeStorage`                                                                                    | `src/electron/secure-storage.js`                          |
| Settings on disk            | `theme` and `sorting` sections in `preferences.json`; `google` and `sorting` slots in `secrets.json`              | `src/core/stores.js`                                      |
| Environment                 | `SIFT_LOG_LEVEL` and `NO_COLOR` everywhere; `HOST` and `PORT` for `pnpm dev` only                                 | `src/core/logging.js`, `src/dev-server.js`, `env.example` |
| Scoring from the shell      | `ANTHROPIC_API_KEY`, `TYPESAFE_API_KEY`, `LM_API_TOKEN`; the app reads none of them                               | `scripts/score-sorting.js`                                |
| Apple signing, in releases  | `MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`            | `.github/workflows/release.yml`                           |
| Claude Code on GitHub       | `CLAUDE_CODE_OAUTH_TOKEN`                                                                                         | `.github/workflows/claude.yml`                            |

## Conventions & Gotchas

- `AGENTS.md` holds the rules and the platform surprises; the points here are only the ones that it leaves out
- A new sorting engine has to be added by hand in many places:
  - `defaultSettings` and `parseSettings` in `src/sorting/settings.js`
  - `modelOf`, and where they apply `remoteProviders`, `keyedProviders`, and `thinkers`, in `src/sorting/sorter.js`
  - the `providers` maps in both `src/electron/main.js` and `src/dev-server.js`
  - `providers` and `modelSettings` in `scripts/score-sorting.js`
  - the radio buttons and fields in `ui/sorting.js`, and the messages in `src/sorting/problem.js`
- A new sorting setting needs a default in `createSettingsStore().load`, or settings saved by an older version count as damaged and turn sorting off
- Category names are written twice, in `descriptions` (`src/sorting/categories.js`) and `categoryNames` (`ui/sorting.js`), and their order is their priority
- `ui/app.js` changes its own copy of the inbox before the server answers, so a change to what an action does usually needs the same change in `perform`
- The `Mailbox` contract is a typedef in `src/core/mailbox-gmail.js`, and `src/core/mailbox-mock.js` has to keep up with it
- `src/auth/session.js` holds two fetchers: `fetcher` for known services, and `publicFetcher` for addresses that come from mail
- `pnpm check` covers `src/`, `ui/`, and `scripts/`, but not `test/` or `e2e/`
- `scripts/score-sorting.js` takes its mail from `test/`, so those files are more than test fixtures
- `src/dev-server.js` is left out of packages, so nothing that ships may import it
- A built-in Google client is read from the top of the app: `oauth-client.json` beside `package.json` from source, but `build/oauth-client.json` when packaging
- `GET /favicon.ico` answers 204 on purpose, because the page has no icon and browsers ask for one anyway
- `198.18.0.0/15` counts as public on purpose, because some VPN and proxy apps answer every lookup from it
- `HOST` and `PORT` are `127.0.0.1` and `8080` by default, but `mise.toml` sets `localhost` and `8000`
- `TODO.md` is for people only below its "AI agents" heading
- `CLAUDE.md` and `.env.example` are symlinks, to `AGENTS.md` and `env.example`
- `.github/workflows/devskim.yml` ignores a `stubs/` folder that this repository doesn't have

<!-- 📌-prefixed lines are manual notes, preserved across atlas updates -->
<!-- atlas-hash:c85c613ff256 -->
