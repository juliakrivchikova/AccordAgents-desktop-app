import { Menu, type MenuItemConstructorOptions } from "electron";
import { t, tMessage } from "../../shared/i18n";
import { openExternalUrl } from "./windows";

/** The items of a menu Electron made, each with its role (what it does, its
 *  keys, macOS's own list of windows under Window) and its words in the app's
 *  language: nothing the standard menu has is lost, whatever the platform. */
function inAppLanguage(menu: Menu): MenuItemConstructorOptions[] {
  return menu.items.map(({ type, role, label, submenu }) => (type === "separator" ? { type } : {
    label: tMessage(label),
    ...(role ? { role } : {}),
    ...(submenu ? { submenu: inAppLanguage(submenu) } : {})
  }));
}

/** Electron's standard menu in the app's language, and Help with the project's page. */
export function installApplicationMenu(): void {
  const standard = Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" }
  ]);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...inAppLanguage(standard),
    {
      role: "help",
      label: t("Help"),
      submenu: [{
        label: "GitHub",
        click: () => { void openExternalUrl("https://github.com/juliakrivchikova/AccordAgents-desktop-app").catch(() => undefined); }
      }]
    }
  ]));
}
