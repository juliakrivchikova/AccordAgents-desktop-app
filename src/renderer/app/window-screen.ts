import { useEffect } from "react";
import {
  windowScreenFor,
  type WindowScreenChatPanel,
  type WindowScreenSettingsSection,
  type WindowScreenView
} from "../../shared/windowCrashDetails";
import type { SettingsSection } from "../components/settings/settings-view";
import type { RailView } from "./app-state";

export interface WindowScreenViewInput {
  initializing: boolean;
  railView: RailView;
  settingsSection: SettingsSection;
  /** A chat or another result is open, not the new chat screen. */
  hasResultContext: boolean;
  hasChat: boolean;
}

/** Which view the window shows, in the words a crash report may carry. */
export function windowScreenView(input: WindowScreenViewInput): WindowScreenView {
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

// The app shell knows the view and the terminal, the chat view its side
// panel; the screen is told to the main process (and, while crash reports
// are on, kept for a crash report) whenever either changes.
let shownView: { view: WindowScreenView; terminalOpen: boolean } | undefined;
let shownChatPanel: WindowScreenChatPanel | undefined;
let toldScreen: string | undefined;

function tellScreen(): void {
  if (!shownView) return;
  const screen = windowScreenFor(shownView.view, shownView.terminalOpen, shownChatPanel);
  if (screen === toldScreen) return;
  toldScreen = screen;
  window.consensus?.reportWindowScreen(screen);
}

export function useWindowScreenReport(view: WindowScreenView, terminalOpen: boolean): void {
  useEffect(() => {
    shownView = { view, terminalOpen };
    tellScreen();
  }, [view, terminalOpen]);
}

/** The panel the open chat shows beside its timeline, if any. */
export function useWindowChatPanelReport(panel: WindowScreenChatPanel | undefined): void {
  useEffect(() => {
    shownChatPanel = panel;
    tellScreen();
  }, [panel]);
  useEffect(() => () => {
    shownChatPanel = undefined;
    tellScreen();
  }, []);
}
