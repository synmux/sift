# Logging architecture (updated 2026-12-22 for the desktop app)

- LogTape 2.4.x with @logtape/pretty and @logtape/file. `configureLogging({ env, interactive, sink, logFile })` is in `src/core/logging.js`. Only the entry points call it: `src/electron/main.js` and `src/dev-server.js`. A second call throws "Already configured".
- The desktop app also writes to a file, in up to 5 files of 1 MB each. Help → Open Logs shows them.
- Loggers are in `src/core/loggers.js`: `log.{app,requests,oauth,gmail,unsubscribe,inbox,actions,updates}` under the root category `sift` (`appCategory`).
- Request id: `src/core/api.js` wraps each request in `withContext({ requestId })`, and the formatter prefixes `#<id>`. This works because configureLogging sets `contextLocalStorage`. Without configuration, withContext only runs the callback.
- Outbound calls go through `tracedFetch(url, options, { logger, target })` in `src/core/http.js`. `target` is what gets logged: the Gmail path without its query, the OAuth host, or the unsubscribe host from `hostOf`.
- Tests enforce the privacy rules: no tokens, secrets, or Bearer headers, no OAuth error_description, no unsubscribe URL paths or mailto local parts, and no query strings.
- Tests capture records with `test/log-capture.js` (`captureLogs()` → `{ records, find(category, filter), stop }`), which reuses configureLogging with an injected sink. Always `await stop()` in finally.
- Environment: `SIFT_LOG_LEVEL` (default info, invalid throws) and `NO_COLOR`. Colours and word wrap apply only when stdout is a TTY.
- Pretty `value: "bare"` keeps control-sequence sanitisation. A custom `value` function would NOT sanitise.
- Log-safe helpers in logging.js: `hostOf` (URL → host, never throws), `domainOf` (email → domain after the last @, placeholder otherwise), `headlineOf` (first line of an error message, without query strings), `countOf`, `labelList`.
- `/favicon.ico` returns 204 on purpose, so page loads don't log 404 warnings.
- Real fetch errors (ECONNREFUSED, redirect:"error", timeout) don't include the URL. Verified 2026-12-09.
