import { app, Notification } from "electron";
import electronUpdater from "electron-updater";
import { createUpdateCheck } from "../core/updates.js";
import { latestReleaseUrl } from "./repository.js";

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
   * @type {Notification | undefined}
   */
  let notification;
  // Not `checkForUpdatesAndNotify`: it leaves a failed download unhandled.
  const check = createUpdateCheck({
    updater: autoUpdater,
    installs,
    announce(version) {
      // Yesterday's message would otherwise stay on show, unable to be clicked.
      notification?.close();
      notification = new Notification(
        installs
          ? {
              title: `Sift ${version} is ready`,
              body: "It will be installed when you quit Sift.",
            }
          : {
              title: `Sift ${version} is available`,
              body: "To download it, choose Help, then Latest Release.",
            },
      );
      // Some Linux desktops never report a click, so the message names the menu.
      if (!installs) notification.on("click", () => openLink(latestReleaseUrl));
      notification.show();
    },
  });
  check();
  setInterval(check, checkIntervalMs);
}
