import { log } from "./loggers.js";
import { headlineOf } from "./logging.js";

/**
 * A function that looks for a new release and waits for it to download. It
 * never rejects: being offline is no reason to disturb anybody.
 *
 * @param {object} dependencies
 * @param {Pick<import("electron-updater").AppUpdater, "checkForUpdates" | "requestHeaders">} dependencies.updater
 * @param {(version: string) => void} dependencies.announce Called once for
 *   each version that is ready to install.
 * @returns {() => Promise<void>}
 */
export function createUpdateCheck({ updater, announce }) {
  /** @type {string | null} */
  let announced = null;
  // The library would send GitHub an identifier unique to this installation.
  updater.requestHeaders = { "x-user-staging-id": "none" };
  return async () => {
    try {
      const result = await updater.checkForUpdates();
      if (!result?.downloadPromise) return;
      const { version } = result.updateInfo;
      log.updates.info("Downloading Sift {version}", { version });
      await result.downloadPromise;
      if (version === announced) return;
      announced = version;
      log.updates.info("Sift {version} will be installed on quitting", {
        version,
      });
      announce(version);
    } catch (error) {
      log.updates.warning("Could not update Sift: {reason}", {
        reason: headlineOf(error.message),
      });
    }
  };
}
