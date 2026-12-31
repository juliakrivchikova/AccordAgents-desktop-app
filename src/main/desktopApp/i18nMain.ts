import { app } from "electron";
import {
  normalizeAppLanguage,
  resolveAppLanguage,
  setActiveLocale,
  t,
  type AppLanguage,
  type ResolvedLocale
} from "../../shared/i18n";
import { updateBackgroundTrayMenu } from "../backgroundTray";
import { showMainWindow } from "./appEvents";
import { installApplicationMenu } from "./applicationMenu";
import type { DesktopApp } from "./desktopApp";

export function getElectronSystemLanguages(): string[] {
  const languages: string[] = [];
  try {
    if (typeof app.getPreferredSystemLanguages === "function") {
      languages.push(...app.getPreferredSystemLanguages());
    }
  } catch {
    // Electron may not be ready yet during early startup.
  }
  try {
    if (typeof app.getLocale === "function") {
      const locale = app.getLocale();
      if (locale) languages.push(locale);
    }
  } catch {
    // Ignore before app ready.
  }
  return languages.length > 0 ? languages : ["en"];
}

export function applyMainProcessLanguage(
  desktopApp: DesktopApp,
  rawLanguage: AppLanguage | undefined,
  options: { broadcast?: boolean } = {}
): ResolvedLocale {
  const normalized = normalizeAppLanguage(rawLanguage);
  const resolved = resolveAppLanguage(normalized, getElectronSystemLanguages());
  setActiveLocale(resolved);

  try {
    installApplicationMenu();
  } catch {
    // Safe guard before app is ready or in headless test harnesses.
  }

  if (desktopApp.backgroundTray && !desktopApp.backgroundTray.isDestroyed()) {
    updateBackgroundTrayMenu(desktopApp.backgroundTray, () => showMainWindow(desktopApp));
  }

  if (desktopApp.boardWindow && !desktopApp.boardWindow.isDestroyed()) {
    desktopApp.boardWindow.setTitle(t("Tasks"));
  }

  if (options.broadcast) {
    for (const win of [desktopApp.mainWindow, desktopApp.boardWindow]) {
      if (win && !win.isDestroyed()) {
        win.webContents.send("app:language-changed", normalized);
      }
    }
  }

  return resolved;
}
