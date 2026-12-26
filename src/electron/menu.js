import { app, Menu } from "electron";
import { latestReleaseUrl, repositoryUrl } from "./repository.js";

const isMac = process.platform === "darwin";
/** @type {import("electron").MenuItemConstructorOptions} */
const separator = { type: "separator" };

/**
 * The menus that come before Edit. Settings and Quit are in Sift's own menu on
 * macOS, and in the File menu elsewhere.
 *
 * @param {import("electron").MenuItemConstructorOptions} settings
 * @returns {import("electron").MenuItemConstructorOptions[]}
 */
const firstMenus = (settings) =>
  isMac
    ? [
        {
          label: app.name,
          submenu: [
            { role: "about" },
            separator,
            settings,
            separator,
            { role: "services" },
            separator,
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            separator,
            { role: "quit" },
          ],
        },
        { role: "fileMenu" },
      ]
    : [{ label: "File", submenu: [settings, separator, { role: "quit" }] }];

/**
 * Install the application menu, and what its About item shows. Copy and paste
 * depend on the menu on macOS.
 *
 * @param {object} handlers
 * @param {(url: string) => void} handlers.openLink
 * @param {() => void} handlers.openLogs
 * @param {() => void} handlers.openSettings
 */
export function installMenu({ openLink, openLogs, openSettings }) {
  app.setAboutPanelOptions({
    applicationName: app.name,
    applicationVersion: app.getVersion(),
    // In brackets after Sift's own version.
    version: `Electron ${process.versions.electron}`,
    copyright: "Copyright © 2026 syn",
    website: repositoryUrl,
  });
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const developerItems = app.isPackaged
    ? []
    : [{ role: "reload" }, { role: "toggleDevTools" }, separator];
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const template = [
    ...firstMenus({
      label: "AI Settings…",
      accelerator: "CommandOrControl+,",
      click: openSettings,
    }),
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        ...developerItems,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        separator,
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Sift on GitHub", click: () => openLink(repositoryUrl) },
        { label: "Latest Release", click: () => openLink(latestReleaseUrl) },
        {
          label: "Report a Problem",
          click: () => openLink(`${repositoryUrl}/issues`),
        },
        separator,
        { label: "Open Logs", click: openLogs },
        ...(isMac ? [] : [separator, { role: /** @type {const} */ ("about") }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
