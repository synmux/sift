import { app, Notification } from "electron";
import electronUpdater from "electron-updater";
import { createUpdateCheck } from "../core/updates.js";
import { repositoryUrl } from "./repository.js";

const checkIntervalMs = 24 * 60 * 60 * 1000;
/**
 * Only macOS checks that an update comes from whoever signed this copy. Nothing
 * does on Linux, or on Windows while the installer is unsigned, so someone who
 * got into the releases could run their own code wherever Sift updated itself.
 */
const installs = process.platform === "darwin";

/**
 * Look for a new release now and once a day. On macOS, one that is found
 * downloads in the background and is installed when the user next quits.
 * Elsewhere, the user is told where to download it.
 *
 * @param {object} handlers
 * @param {(url: string) => void} handlers.openLink
 */
export function startUpdates({ openLink }) {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  // Its own logging includes signed download addresses.
  autoUpdater.logger = null;
  // The check reports failures. Without a listener they would also be thrown.
  autoUpdater.on("error", () => {});
  /**
   * Kept here because a notification that is garbage collected can't be clicked.
   * @type {Notification}
   */
  let notification;
  // Not `checkForUpdatesAndNotify`: it leaves a failed download unhandled.
  const check = createUpdateCheck({
    updater: autoUpdater,
    installs,
    announce(version) {
      notification = new Notification(
        installs
          ? {
              title: `Sift ${version} is ready`,
              body: "It will be installed when you quit Sift.",
            }
          : {
              title: `Sift ${version} is available`,
              body: "Select this message to open the download page.",
            },
      );
      if (!installs)
        notification.on("click", () =>
          openLink(`${repositoryUrl}/releases/latest`),
        );
      notification.show();
    },
  });
  check();
  setInterval(check, checkIntervalMs);
}
