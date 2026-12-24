/**
 * An error the API reported. `code` is set when the page can act on it, and
 * `mustShow` when the user has to see the message whatever the page does.
 */
export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, mustShow?: boolean }} [details]
   */
  constructor(message, { code, mustShow = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.mustShow = mustShow;
  }
}

/**
 * Call Sift's API: a GET, or a POST when there is data to send.
 *
 * @param {string} path
 * @param {object} [data]
 * @returns {Promise<any>}
 */
export async function api(path, data) {
  const response = await fetch(
    path,
    data && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  const result = await response.json();
  if (!response.ok)
    throw new ApiError(result.error || "Request failed", result);
  return result;
}
