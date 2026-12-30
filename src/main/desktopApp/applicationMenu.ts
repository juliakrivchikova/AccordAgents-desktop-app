import { app, Menu, type MenuItemConstructorOptions } from "electron";
import { t } from "../../shared/i18n";
import { openExternalUrl } from "./windows";

export function buildApplicationMenuTemplate(platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions[] {
  const isMac = platform === "darwin";
  const appMenu: MenuItemConstructorOptions[] = isMac
    ? [{
      label: app.name || "AccordAgents",
      submenu: [
        { role: "about", label: t("About AccordAgents") },
        { type: "separator" },
        { role: "services", label: t("Services") },
        { type: "separator" },
        { role: "hide", label: t("Hide AccordAgents") },
        { role: "hideOthers", label: t("Hide Others") },
        { role: "unhide", label: t("Show All") },
        { type: "separator" },
        { role: "quit", label: t("Quit AccordAgents") }
      ]
    }]
    : [];

  return [
    ...appMenu,
    {
      label: t("File"),
      submenu: [
        isMac
          ? { role: "close", label: t("Close Window") }
          : { role: "quit", label: t("Quit AccordAgents") }
      ]
    },
    {
      label: t("Edit"),
      submenu: [
        { role: "undo", label: t("Undo") },
        { role: "redo", label: t("Redo") },
        { type: "separator" },
        { role: "cut", label: t("Cut") },
        { role: "copy", label: t("Copy") },
        { role: "paste", label: t("Paste") },
        ...(isMac
          ? [
            { role: "pasteAndMatchStyle" as const, label: t("Paste and Match Style") },
            { role: "delete" as const, label: t("Delete") },
            { role: "selectAll" as const, label: t("Select All") }
          ]
          : [
            { role: "delete" as const, label: t("Delete") },
            { type: "separator" as const },
            { role: "selectAll" as const, label: t("Select All") }
          ])
      ]
    },
    {
      label: t("View"),
      submenu: [
        { role: "reload", label: t("Reload") },
        { role: "forceReload", label: t("Force Reload") },
        { role: "toggleDevTools", label: t("Toggle Developer Tools") },
        { type: "separator" },
        { role: "resetZoom", label: t("Actual Size") },
        { role: "zoomIn", label: t("Zoom In") },
        { role: "zoomOut", label: t("Zoom Out") },
        { type: "separator" },
        { role: "togglefullscreen", label: t("Toggle Full Screen") }
      ]
    },
    {
      label: t("Window"),
      submenu: [
        { role: "minimize", label: t("Minimize") },
        { role: "zoom", label: t("Zoom") },
        ...(isMac
          ? [
            { type: "separator" as const },
            { role: "front" as const, label: t("Bring All to Front") }
          ]
          : [{ role: "close" as const, label: t("Close Window") }])
      ]
    },
    {
      role: "help",
      label: t("Help"),
      submenu: [
        {
          label: "GitHub",
          click: () => { void openExternalUrl("https://github.com/juliakrivchikova/AccordAgents-desktop-app").catch(() => undefined); }
        }
      ]
    }
  ];
}

export function installApplicationMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate()));
}
