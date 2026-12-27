import { navigationShortcutStep } from "../../app/navigation-shortcut";
import { isMacPlatform } from "../../lib/platform";

type ShortcutKey = Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

export type PanelAction = "address" | "new-tab" | "close-tab" | "reload" | "reload-uncached" | "pick-element" | "back" | "forward";

const PLAIN: Partial<Record<string, PanelAction>> = { KeyL: "address", KeyT: "new-tab", KeyW: "close-tab", KeyR: "reload" };
const WITH_SHIFT: Partial<Record<string, PanelAction>> = { KeyS: "pick-element", KeyR: "reload-uncached" };

function isCommand({ metaKey, ctrlKey, altKey }: ShortcutKey): boolean {
  return (isMacPlatform() ? metaKey && !ctrlKey : ctrlKey && !metaKey) && !altKey;
}

/** The browser's own shortcut a key is, while the keyboard is in its panel.
 *  Back and Forward are the page's there, as they are with the keyboard in the page. */
export function panelActionOf(event: ShortcutKey): PanelAction | undefined {
  const step = navigationShortcutStep(event);
  if (step) return step < 0 ? "back" : "forward";
  return isCommand(event) ? (event.shiftKey ? WITH_SHIFT : PLAIN)[event.code] : undefined;
}

/** ⇧⌘B on a Mac, Ctrl+Shift+B elsewhere, as in Claude's desktop app. */
export function isBrowserChord(event: ShortcutKey): boolean {
  return isCommand(event) && event.shiftKey && event.code === "KeyB";
}
