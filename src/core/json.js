import { statusError } from "./errors.js";

const bodyLimit = 200_000;

/**
 * A JSON response that is never cached.
 *
 * @param {unknown} data
 * @param {number} [status]
 */
export const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Parse a request body that holds a JSON object, refusing one over `bodyLimit`
 * characters. An empty body reads as an empty object.
 *
 * @param {Request} request
 * @returns {Promise<any>}
 */
export async function readJson(request) {
  let text = "";
  if (request.body)
    for await (const chunk of request.body.pipeThrough(
      new TextDecoderStream(),
    )) {
      text += chunk;
      if (text.length > bodyLimit) throw statusError("Request too large", 413);
    }
  let data;
  try {
    data = JSON.parse(text || "{}");
  } catch {
    throw statusError("Invalid JSON", 400);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data))
    throw statusError("Expected a JSON object", 400);
  return data;
}
