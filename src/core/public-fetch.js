import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "./public-address.js";

/** The `code` of the error for a link that leads to a private address. */
export const notPublic = "not_public";

const refusal = () =>
  Object.assign(new Error("Not a public address"), { code: notPublic });

/** Some sites refuse a request without these. `fetch` sends the same. */
const usualHeaders = { Accept: "*/*", "User-Agent": "node" };

/**
 * A `fetch` for links that come from mail. A sender must not be able to make
 * Sift reach this computer or its network, so it connects only to a public
 * address, and only over HTTPS.
 *
 * It isn't built on the real `fetch`, which would look the host up again after
 * a check, and could get a different answer. Here the connection uses the
 * addresses that were checked. Each request also has a TLS session of its own,
 * as one that is resumed sends back data that the other side chose.
 *
 * It never follows a redirect, and its responses have only a status.
 *
 * @param {object} [options]
 * @param {(host: string) => Promise<{ address: string, family: number }[]>} [options.resolve]
 *   Every address of a host.
 * @param {(address: string) => boolean} [options.isAllowed]
 * @param {typeof httpsRequest} [options.request]
 * @returns {(url: string, options?: { method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal }) => Promise<Response>}
 */
export function createPublicFetch({
  resolve = (host) => lookup(host, { all: true }),
  isAllowed = isPublicAddress,
  request = httpsRequest,
} = {}) {
  /** @type {import("node:net").LookupFunction} */
  const lookUpPublic = (host, options, callback) => {
    resolve(host).then(
      (found) => {
        if (!found.length || !found.every(({ address }) => isAllowed(address)))
          callback(refusal(), []);
        else if (options.all) callback(null, found);
        else callback(null, found[0].address, found[0].family);
      },
      (error) => callback(error, []),
    );
  };

  return async (url, { method, headers, body, signal } = {}) => {
    const link = new URL(url);
    // Nothing looks up a host that is already an address.
    const host = link.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isAllowed(host)) throw refusal();
    const sending = request(link, {
      method,
      headers: { ...usualHeaders, ...headers },
      signal,
      lookup: lookUpPublic,
      agent: false,
    });
    // One that comes after the answer changes nothing, but would stop the app.
    sending.on("error", () => {});
    sending.end(body);
    try {
      const [response] = await once(sending, "response");
      response.destroy();
      return new Response(null, { status: response.statusCode });
    } catch (error) {
      // As `fetch` does, so that running out of time can be told apart.
      throw signal?.aborted ? signal.reason : error;
    }
  };
}
