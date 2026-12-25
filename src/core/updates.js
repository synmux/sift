import { log } from "./loggers.js";
import { headlineOf } from "./logging.js";

/**
 * A function that looks for a new release and, if Sift is to install it, waits
 * for it to download. It never rejects: being offline is no reason to disturb
 * anybody.
 *
 * @param {object} dependencies
 * @param {Pick<import("electron-updater").AppUpdater, "autoDownload" | "checkForUpdates" | "requestHeaders">} dependencies.updater
 * @param {boolean} dependencies.installs Whether to download a new release, to
 *   install when the user quits. Otherwise the user only hears of it.
 * @param {(version: string) => void} dependencies.announce Called once for
 *   each version that is ready to install. Called at every check for one that
 *   the user has to download, as a message is easy to miss.
 * @returns {() => Promise<void>}
 */
export function createUpdateCheck({ updater, installs, announce }) {
  /** @type {string | null} */
  let announced = null;
  // The library would send GitHub an identifier unique to this installation.
  updater.requestHeaders = { "x-user-staging-id": "none" };
  updater.autoDownload = installs;
  return async () => {
    try {
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) return;
      const { version } = result.updateInfo;
      if (installs) {
        log.updates.info("Downloading Sift {version}", { version });
        await result.downloadPromise;
      }
      if (installs && version === announced) return;
      log.updates.info(
        installs
          ? "Sift {version} will be installed on quitting"
          : "Sift {version} is available to download",
        { version },
      );
      announce(version);
      announced = version;
    } catch (error) {
      log.updates.warning("Could not update Sift: {reason}", {
        reason: headlineOf(error.message),
      });
    }
  };
}
