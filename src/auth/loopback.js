import http from "node:http";
import { signInError } from "./sign-in-error.js";

const callbackPath = "/oauth/callback";
const defaultTimeoutMs = 5 * 60_000;

const page = (title, text) => `<!doctype html>
<html lang="en-GB">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Sift</title>
<style>
  body { display: grid; min-height: 90vh; place-content: center; margin: 0 1.5rem;
    background: #1e1e2e; color: #cdd6f4; font: 1rem/1.5 system-ui, sans-serif; text-align: center }
  h1 { font-size: 1.5rem }
</style>
<h1>${title}</h1>
<p>${text}</p>
</html>
`;

const pages = {
  approved: page("You’re signed in", "Close this tab and go back to Sift."),
  declined: page(
    "Sift wasn’t given access",
    "Close this tab and go back to Sift to try again.",
  ),
  unknown: page(
    "This sign-in link isn’t valid",
    "Start again from Sift to get a new one.",
  ),
};

/**
 * Wait for Google to send the browser back with an authorisation code.
 *
 * Listens on this computer only, on a free port, for one sign-in. Requests
 * without the expected `state` are refused without ending the wait, so another
 * page cannot complete or spoil it.
 *
 * @param {{ state: string, timeoutMs?: number }} options
 * @returns {Promise<{ redirectUri: string, code: Promise<string>, close: () => void }>}
 *   `code` rejects with a sign-in error if the user declines, nothing arrives
 *   in time, or `close` is called first.
 */
export async function listenForCallback({
  state,
  timeoutMs = defaultTimeoutMs,
}) {
  /** @type {PromiseWithResolvers<string>} */
  const { promise: code, resolve, reject } = Promise.withResolvers();
  // The caller may still be opening the browser when this settles.
  code.catch(() => {});

  const server = http.createServer((request, response) => {
    const answer = (status, body) => {
      response.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        Connection: "close",
      });
      response.end(body);
    };
    // Any program on this computer can ask for any address, even an invalid one.
    const url = URL.parse(request.url ?? "/", "http://127.0.0.1");
    if (request.method !== "GET" || url?.pathname !== callbackPath)
      return answer(404, pages.unknown);
    if (url.searchParams.get("state") !== state)
      return answer(400, pages.unknown);
    const granted = url.searchParams.get("code");
    answer(200, granted ? pages.approved : pages.declined);
    if (granted) resolve(granted);
    else
      reject(
        signInError(
          url.searchParams.get("error") === "access_denied"
            ? "consent_declined"
            : "google_refused",
        ),
      );
    stop();
  });

  const timer = setTimeout(() => {
    reject(signInError("sign_in_timeout"));
    stop();
  }, timeoutMs);

  function stop() {
    clearTimeout(timer);
    server.close();
  }

  try {
    await new Promise((listening, failed) => {
      server.once("error", failed);
      server.listen(0, "127.0.0.1", () => listening(undefined));
    });
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }

  const { port } = /** @type {import("node:net").AddressInfo} */ (
    server.address()
  );
  return {
    redirectUri: `http://127.0.0.1:${port}${callbackPath}`,
    code,
    close() {
      reject(signInError("sign_in_cancelled"));
      stop();
      server.closeAllConnections();
    },
  };
}
