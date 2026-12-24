/**
 * An error with the HTTP status the API should answer with, and optionally a
 * stable `code` the page can act on without parsing the message.
 *
 * @param {string} message
 * @param {number} status
 * @param {string} [code]
 * @returns {Error & { status: number, code?: string }}
 */
export const statusError = (message, status, code) =>
  Object.assign(new Error(message), { status, ...(code && { code }) });

/**
 * The same failure, with a message that says what had already been done. The
 * status and code are kept, as they tell the page what to do. The user must see
 * the message even when that is to leave the inbox and sign in again.
 *
 * @param {any} error
 * @param {string} message
 */
export const explained = (error, message) =>
  Object.assign(new Error(message, { cause: error }), {
    status: error.status,
    code: error.code,
    mustShow: true,
  });
