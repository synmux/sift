import { app, Notification } from "electron";
import electronUpdater from "electron-updater";
import { createUpdateCheck } from "../core/updates.js";

const checkIntervalMs = 24 * 60 * 60 * 1000;

/**
 * Look for a new release now and once a day. One that is found downloads in
 * the background and is installed when the user next quits.
 */
export function startUpdates() {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  // Its own logging includes signed download addresses.
  autoUpdater.logger = null;
  // The check reports failures. Without a listener they would also be thrown.
  autoUpdater.on("error", () => {});
  // Not `checkForUpdatesAndNotify`: it leaves a failed download unhandled.
  const check = createUpdateCheck({
    updater: autoUpdater,
    announce: (version) =>
      new Notification({
        title: `Sift ${version} is ready`,
        body: "It will be installed when you quit Sift.",
      }).show(),
  });
  check();
  setInterval(check, checkIntervalMs);
}
