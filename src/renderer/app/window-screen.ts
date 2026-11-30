import { useEffect } from "react";
import {
  windowScreenName,
  type WindowScreenPanel,
  type WindowScreenSettingsSection,
  type WindowScreenView
} from "../../shared/windowCrashDetails";
import type { SettingsSection } from "../components/settings/settings-view";
import type { RailView } from "./app-state";

export interface WindowScreenInput {
  initializing: boolean;
  railView: RailView;
  settingsSection: SettingsSection;
  /** A chat or another result is open, not the new chat screen. */
  hasResultContext: boolean;
  hasChat: boolean;
  terminalOpen: boolean;
  /** What the side panel shows, when it is open. */
  sidePanel?: "documents" | "file" | "attachment";
}

/** Which screen the window shows, in the words a crash report may carry. */
export function windowScreenOf(input: WindowScreenInput): string {
  const panels: WindowScreenPanel[] = [];
  if (input.terminalOpen) panels.push("terminal");
  if (input.sidePanel) panels.push(input.sidePanel);
  return windowScreenName(windowScreenView(input), panels);
}

function windowScreenView(input: WindowScreenInput): WindowScreenView {
  if (input.railView === "settings") {
    // A new settings section must join WINDOW_SCREEN_SETTINGS_SECTIONS, or
    // this does not compile.
    const section: WindowScreenSettingsSection = input.settingsSection;
    return `settings/${section}`;
  }
  if (input.initializing) return "loading";
  if (!input.hasResultContext) return "new-chat";
  return input.hasChat ? "chat" : "other";
}

/** Tells the main process the screen whenever it changes; the preload sends
 *  it only while crash reports are on. */
export function useWindowScreenReport(screen: string): void {
  useEffect(() => {
    window.consensus?.reportWindowScreen(screen);
  }, [screen]);
}
