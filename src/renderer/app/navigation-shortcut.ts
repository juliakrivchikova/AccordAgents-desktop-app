import { useEffect, useRef } from "react";

import { isMacPlatform } from "../lib/platform";
import { OPEN_DIALOG_SELECTOR, type ShortcutKeyEvent } from "./chat-search-shortcut";
import type { NavigationStep } from "./navigation-history";

const STEP_BY_CODE: Partial<Record<string, NavigationStep>> = { BracketLeft: -1, BracketRight: 1 };
const STEP_BY_ARROW: Partial<Record<string, NavigationStep>> = { ArrowLeft: -1, ArrowRight: 1 };

/** Back or Forward, as browsers have them: ⌘[ and ⌘] on a Mac, Alt with an arrow elsewhere. */
export function navigationShortcutStep(event: ShortcutKeyEvent, mac = isMacPlatform()): NavigationStep | undefined {
  if (event.shiftKey || event.ctrlKey) return undefined;
  if (mac) return event.metaKey && !event.altKey ? STEP_BY_CODE[event.code] : undefined;
  return event.altKey && !event.metaKey ? STEP_BY_ARROW[event.key] : undefined;
}

export function useNavigationShortcut(onStep: (step: NavigationStep) => void): void {
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  useEffect(() => {
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent): void => {
      // The file editor takes these keys for its indent; a dialog owns the keyboard.
      const step = event.defaultPrevented || event.repeat ? undefined : navigationShortcutStep(event, mac);
      if (!step || document.querySelector(OPEN_DIALOG_SELECTOR)) return;
      event.preventDefault();
      onStepRef.current(step);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
