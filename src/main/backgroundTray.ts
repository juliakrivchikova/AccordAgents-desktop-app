import { app, Menu, Tray } from "electron";
import { t } from "../shared/i18n";

export function updateBackgroundTrayMenu(tray: Tray, openWindow: () => void): void {
  tray.setToolTip("AccordAgents");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t("Open AccordAgents"), click: openWindow },
    { type: "separator" },
    { label: t("Quit AccordAgents"), click: () => app.quit() }
  ]));
}

/**
 * Windows has no Dock. Closing the window there leaves the app running with
 * its icon in the notification area, as macOS leaves it running in the Dock:
 * phones and machines keep getting answers, and the icon opens the window
 * again or quits. The icon is the app's own, read from its executable.
 */
export async function createBackgroundTray(openWindow: () => void): Promise<Tray> {
  const tray = new Tray(await app.getFileIcon(process.execPath, { size: "normal" }));
  updateBackgroundTrayMenu(tray, openWindow);
  tray.on("click", openWindow);
  return tray;
}
