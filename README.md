# Sift

A keyboard-first, single-user Gmail triage workbench. Group unread inbox messages by sender, clear the noise in batches, and preview messages without leaving the page. A small Node server talks directly to the Gmail REST API; the vanilla HTML/CSS/JS frontend needs no build step.

## Features

- Sender groups sorted by unread count, then newest message; filter by sender or subject.
- Done (archive and mark read), mark read only, star, and apply existing or newly created labels.
- Sender-level actions, focused-message actions, and multi-sender selection. A selection takes priority; otherwise actions apply to the focused message, or the whole sender if no message is focused.
- Unsubscribe through RFC 8058 one-click HTTPS, a mailto email, or a browser link, then archive and mark read. Confirmation is required. Browser links may need popup permission and further steps on the sender’s site.
- Optimistic updates with rollback on errors and undo for the last 20 actions. Undo restores label changes; it **cannot reverse an unsubscribe**. Restarting clears undo history.
- Plain-text message previews with stripped-HTML fallback and links to open threads in Gmail.
- Catppuccin Mocha dark theme by default, with a persistent light/dark toggle.
- Responsive, independently scrolling panes and an in-memory mock inbox for trying everything without credentials.

Unread fetching uses 500-message list pages, up to **1,000 messages per refresh**, metadata concurrency of 10, a 30-second metadata cache invalidated by actions, and bounded backoff retries for Gmail rate limits/transient errors. Counts describe fetched messages, not necessarily the entire mailbox when it exceeds that cap.

## Requirements

- **Node.js 18+** and pnpm.
- A Google account and Google Cloud OAuth client for real Gmail. Mock mode needs no credentials.
- The optional `.env` startup command requires **Node 20.6+**. Node 18 users can export environment variables instead.

## Quick start

```sh
git clone https://github.com/synmux/sift.git
cd sift
pnpm install
SIFT_MOCK=1 pnpm start
```

Open **http://127.0.0.1:8080**. Mock mode never calls Gmail; its messages and actions reset when the server restarts. Inline environment assignments shown here use a POSIX shell (Linux/macOS/Git Bash). In PowerShell, use `$env:SIFT_MOCK='1'; pnpm start`.

## Connect your Gmail account

1. **Enable the Gmail API.** Open the [Google Cloud console](https://console.cloud.google.com/), create or select a project, then go to **APIs & Services → Library → Gmail API → Enable**.
2. **Configure the OAuth consent screen.** In **Google Auth Platform** (or **APIs & Services → OAuth consent screen**), configure the application name, audience, and contact details. Add `https://www.googleapis.com/auth/gmail.modify` under data access/scopes. For an External app in Testing mode, add your Google account as a **test user**. With this Gmail scope, **Testing mode refresh tokens expire after 7 days**. Publishing the app to Production avoids that testing-mode expiration; Google may require verification depending on audience and use. Tokens can still expire or be revoked for other reasons.
3. **Create an OAuth client.** Under **Clients / Credentials → Create OAuth client ID**, choose **Web application**. Add this exact **Authorized redirect URI**:
   ```text
   https://developers.google.com/oauthplayground
   ```
   Save the client ID and client secret privately.
4. **Configure OAuth Playground.** Open [OAuth 2.0 Playground](https://developers.google.com/oauthplayground), click the **gear icon**, and tick **Use your own OAuth credentials**. Enter the client ID and secret from step 3. Keep OAuth flow **Server-side** and access type **Offline**. **Skipping “Use your own OAuth credentials” causes `unauthorized_client` when Sift exchanges a token issued to the Playground client instead of your client.**
5. **Get a refresh token.** In Playground step 1, enter `https://www.googleapis.com/auth/gmail.modify`, click **Authorize APIs**, sign in as your test user, and consent. In step 2, click **Exchange authorization code for tokens**. Copy the **refresh token**, not the short-lived access token. If none is returned, authorize again with offline access and consent, or revoke the previous app grant and repeat. Treat the refresh token like a password.

## Configuration

| Variable              | Default     | Purpose                                                                                                          |
| --------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `GMAIL_CLIENT_ID`     | unset       | OAuth Web application client ID.                                                                                 |
| `GMAIL_CLIENT_SECRET` | unset       | Secret for that same OAuth client.                                                                               |
| `GMAIL_REFRESH_TOKEN` | unset       | Refresh token issued to that client with `gmail.modify` access.                                                  |
| `HOST`                | `127.0.0.1` | Address the server binds to; localhost by default.                                                               |
| `PORT`                | `8080`      | HTTP listening port.                                                                                             |
| `SIFT_MOCK`           | unset       | Set to exactly `1` for the fake inbox; omit or use `0` for Gmail.                                                |
| `SIFT_LOG_LEVEL`      | `info`      | Lowest log level printed: `trace`, `debug`, `info`, `warning`, `error`, or `fatal`. Unknown values stop startup. |
| `NO_COLOR`            | unset       | Any non-empty value turns off coloured log output.                                                               |

### Using a `.env` file (Node 20.6+)

```sh
cp .env.example .env
# Edit .env locally: fill in all three Gmail credentials and set SIFT_MOCK=0.
pnpm run start:env
```

`start:env` runs `node --env-file=.env server.js`. Existing shell variables take precedence over `.env` entries. Ordinary `pnpm start` **does not load `.env`**. The file is gitignored; never put credentials in `.env.example`, source files, screenshots, or bug reports.

### Using shell variables (Node 18+)

Set all three Gmail variables in your shell or secret manager before running `pnpm start`. For example, Bash can read values without putting them into shell history:

```sh
read -r -p 'Client ID: ' GMAIL_CLIENT_ID
read -r -s -p 'Client secret: ' GMAIL_CLIENT_SECRET; printf '\n'
read -r -s -p 'Refresh token: ' GMAIL_REFRESH_TOKEN; printf '\n'
export GMAIL_CLIENT_ID GMAIL_CLIENT_SECRET GMAIL_REFRESH_TOKEN
unset SIFT_MOCK
pnpm start
```

Sift exchanges the refresh token server-side, caches the access token until shortly before expiry, and retries once after a Gmail 401. Credentials are never sent to the frontend. Stop the server with Ctrl+C.

## Logging

Sift logs to the console through [LogTape](https://logtape.org/) and its [pretty formatter](https://github.com/dahlia/logtape/tree/main/packages/pretty). Each line shows a timestamp, level, category, and message. Sift prefixes each line it logs during a request with that request's number, such as `#12`, so you can follow one request through interleaved work.

```text
2026-12-09 00:17:18.691  🐛 debug   sift·inbox           #4 Updating labels on 2 messages: add none, remove UNREAD, INBOX
2026-12-09 00:17:18.691  ✨ info    sift·actions         #4 Applied done to 2 messages
2026-12-09 00:17:18.691  ✨ info    sift·requests        #4 POST /api/action 200 in 1 ms
```

| Category           | What it records                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `sift·server`      | Startup, missing Gmail credentials, and listen failures.                                                                            |
| `sift·requests`    | One line per HTTP request with method, path, status, and duration. 4xx lines are warnings; 5xx lines are errors with a stack trace. |
| `sift·oauth`       | Access-token refreshes and token exchange failures.                                                                                 |
| `sift·gmail`       | Each Gmail API call (debug), backoff retries and rejected tokens (warning), and network failures (error).                           |
| `sift·unsubscribe` | One-click requests, unsubscribe emails, and browser-only links.                                                                     |
| `sift·inbox`       | Unread fetch summaries, with cache hits, and label changes (debug).                                                                 |
| `sift·actions`     | Applied actions, created labels, undo, and part-way unsubscribe rollbacks.                                                          |

The default `info` level shows startup, requests, actions, token refreshes, and failures. `SIFT_LOG_LEVEL=debug` adds every outbound call, which can mean 1,000 lines for a single refresh.

Logs never contain tokens, client secrets, the OAuth request body, query strings, or message content such as senders, subjects, snippets, and bodies. For unsubscribes, Sift logs only the destination host or email domain, because unsubscribe links usually carry a per-recipient token.

Colours appear only when stdout is a terminal and `NO_COLOR` is unset. `trace`, `debug`, and `info` lines go to stdout; `warning`, `error`, and `fatal` lines go to stderr.

## Keyboard shortcuts

Plain-key shortcuts are ignored while typing into inputs. In the label picker, Enter applies the first matching label (or creates a new name); in unsubscribe confirmation, Enter confirms.

| Key                    | Action                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `j` / `k` or `↓` / `↑` | Move between senders, or between messages inside a sender.                              |
| `Enter` / `o`          | Focus the first message; press again to open its preview.                               |
| `Esc`                  | Close preview, return to sender scope, or close a dialog. In an input, leave the input. |
| `e`                    | Done: mark read and archive.                                                            |
| `m`                    | Mark read only.                                                                         |
| `s`                    | Star.                                                                                   |
| `l`                    | Open label picker; type to filter or create a label.                                    |
| `u`                    | Confirm unsubscribe, then archive and mark read.                                        |
| `x`                    | Toggle focused sender in a batch selection. Clicking its avatar also selects it.        |
| `z`                    | Undo the last action’s label changes.                                                   |
| `r`                    | Refresh the inbox.                                                                      |
| `t`                    | Toggle dark/light theme.                                                                |
| `/`                    | Focus the sender/subject filter.                                                        |
| `g`                    | Open the focused message’s thread (or sender’s newest thread) in Gmail.                 |
| `?`                    | Show shortcut help.                                                                     |

## Security and hosting

Sift is **single-user and has no authentication of its own**. Anyone who can reach the server can read and modify the configured Gmail account. It binds to **127.0.0.1 by default** for local use; do not expose it directly to a LAN or the internet.

To host elsewhere, explicitly set `HOST` as needed (for example, `0.0.0.0` inside a container), and put an **authenticated HTTPS reverse proxy** in front. Restrict network access and preserve the original Host/Origin headers for same-origin action checks. Those checks are not authentication. Keep OAuth credentials in private environment configuration, never in git. `node_modules/` and `.env` files are gitignored.

## Tests

```sh
pnpm test
```

Tests use mock data and simulated Google responses; they need no Gmail credentials and do not access your mailbox.

## Troubleshooting

| Symptom                                            | What to check                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Gmail token exchange failed: unauthorized_client` | In Playground, tick **Use your own OAuth credentials** and enter the same client ID/secret Sift uses. Generate a new refresh token with those credentials. Check that the client is a Web application and its redirect URI exactly matches the Playground URI. |
| `Gmail token exchange failed: invalid_grant`       | The refresh token is expired, revoked, or otherwise invalid. External apps in Testing mode have a 7-day refresh-token lifetime for Gmail scopes. Reauthorize for a new token, and consider publishing the consent screen to Production.                        |
| HTTP 503 / `Gmail credentials not configured`      | All three Gmail variables must be nonempty in the **server process**. Use `pnpm run start:env` on Node 20.6+ to load `.env`, or export variables before `pnpm start`. Restart after changes. Use `SIFT_MOCK=1` to try without Gmail.                           |
| `node: bad option: --env-file=.env`                | Node is older than 20.6. Upgrade or use shell variables with `pnpm start`.                                                                                                                                                                                     |
| Port already in use                                | Choose another port, for example `PORT=8090 SIFT_MOCK=1 pnpm start`.                                                                                                                                                                                           |
| Undo did not resubscribe                           | Unsubscribe is irreversible from Sift; undo only restores message labels/archive state.                                                                                                                                                                        |
