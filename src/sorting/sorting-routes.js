import { json, readJson } from "../core/json.js";

/**
 * Sorting as API routes, for `createApi`.
 *
 * @param {ReturnType<typeof import("./sorter.js").createSorter>} sorter
 * @param {Pick<ReturnType<typeof import("../auth/session.js").createSession>, "workspace" | "state">} session
 * @returns {Record<string, (request: Request) => Promise<Response>>}
 */
export const createSortingRoutes = (sorter, session) => {
  /** Whose mail is open. The sample inbox counts as an account of its own. */
  const currentAccount = () => {
    const { status, account } = session.state();
    return status === "demo" ? "sample inbox" : account;
  };
  return {
    // Sorts whatever has loaded. `?retry=1` also tries again after a problem,
    // and `?retry=failed` tries the failed messages again too.
    "GET /api/categories": async (request) => {
      const { mailbox } = session.workspace();
      // Read now: the user could switch accounts while this waits.
      const account = currentAccount();
      const retry = new URL(request.url).searchParams.get("retry");
      const { messages } = await mailbox.unread({ waitMs: 0 });
      return json(
        sorter.sort(mailbox, messages, {
          account,
          retry: retry !== null,
          retryFailed: retry === "failed",
        }),
      );
    },
    "GET /api/sorting": async () => json(await sorter.describe()),
    "POST /api/sorting": async (request) => {
      const account = currentAccount();
      await sorter.configure(await readJson(request), account);
      return json(await sorter.describe());
    },
  };
};
