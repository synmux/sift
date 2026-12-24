import { app, Menu } from "electron";

const repositoryUrl = "https://github.com/synmux/sift";

/** @type {import("electron").MenuItemConstructorOptions[]} */
const macOnlyMenus = process.platform === "darwin" ? [{ role: "appMenu" }] : [];

/**
 * Install the application menu. Copy and paste depend on it on macOS.
 *
 * @param {{ openLink: (url: string) => void, openLogs: () => void }} handlers
 */
export function installMenu({ openLink, openLogs }) {
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const developerItems = app.isPackaged
    ? []
    : [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }];
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const template = [
    ...macOnlyMenus,
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        ...developerItems,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Sift on GitHub", click: () => openLink(repositoryUrl) },
        {
          label: "Report a Problem",
          click: () => openLink(`${repositoryUrl}/issues`),
        },
        { type: "separator" },
        { label: "Open Logs", click: openLogs },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
