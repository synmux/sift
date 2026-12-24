import { json, readJson } from "../core/json.js";

/**
 * The session as API routes, for `createApi`.
 *
 * @param {ReturnType<typeof import("./session.js").createSession>} session
 * @returns {Record<string, (request: Request) => Promise<Response>>}
 */
export const createSessionRoutes = (session) => ({
  "GET /api/session": async () => json(session.state()),
  "POST /api/session/client": async (request) => {
    const { file } = await readJson(request);
    return json(await session.setClient(String(file)));
  },
  // Answers when the user has finished in their browser, or given up.
  "POST /api/session/sign-in": async () => json(await session.signIn()),
  "POST /api/session/cancel": async () => {
    session.cancel();
    return json(session.state());
  },
  "POST /api/session/sign-out": async (request) => {
    const { forgetClient } = await readJson(request);
    return json(await session.signOut({ forgetClient: forgetClient === true }));
  },
  "POST /api/session/demo": async () => json(session.startDemo()),
});
