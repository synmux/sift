# Logging architecture (added 2026-12-09, commit 87124ba)

- LogTape 2.4.x + @logtape/pretty. Config lives in `logging.js` (`configureLogging`), called ONLY inside server.js's `process.argv[1] === fileURLToPath(import.meta.url)` guard. Tests import server.js multiple times with query strings (`./server.js?x`), so a module-level configure would throw "Already configured".
- Loggers: `log.{server,requests,oauth,gmail,unsubscribe,inbox,actions}` under root category `sift` (`appCategory`).
- Request id: `withContext({ requestId })` around `serveRequest`; formatter prefixes `#<id>`. Implicit context works because `contextLocalStorage` is set in configureLogging. Unconfigured LogTape: withContext just runs the callback.
- Outbound calls go through `tracedFetch(url, options, { logger, target })`; `target` is what gets logged (Gmail path without query, OAuth host, unsubscribe host only via `hostOf`).
- Privacy rules enforced by tests (gmail.test.js): no tokens/secrets/Bearer, no OAuth error_description, no unsubscribe URL paths or mailto local parts, no query strings.
- Tests capture records with `log-capture.js` (`captureLogs()` → `{ records, find(category, filter), stop }`), which reuses configureLogging with an injected sink. Always `await stop()` in finally.
- Env: `SIFT_LOG_LEVEL` (default info, invalid throws), `NO_COLOR`. Colours/wordWrap only when stdout is a TTY.
- Pretty `value: "bare"` keeps control-sequence sanitisation; a custom `value` function would NOT sanitise.
- Log-safe helpers in logging.js: `hostOf` (URL → host, never throws), `domainOf` (email → domain after last @, placeholder otherwise), `countOf`, `labelList`.
- `/favicon.ico` returns 204 on purpose (index.html has no icon; CSP blocks data: icons) so page loads don't log 404 warnings.
- Real fetch errors (ECONNREFUSED, redirect:"error", timeout) don't include the URL — verified 2026-12-09.
- Formatting: repo follows Prettier defaults (`pnpm dlx prettier@3`), no config file.
