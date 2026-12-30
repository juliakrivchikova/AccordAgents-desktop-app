import type { BrowserColorScheme, BrowserViewport } from "../../../shared/browser";
import { type AppText, appSentence } from "../../../shared/i18n/appText";

/** A tab nobody has looked at yet is as large as this. */
export const UNSEEN_SIZE = { width: 1280, height: 800 };

/** Why a page did not open, by Chromium's name of the failure. `computer`:
 *  the one the browser runs on. */
export function loadProblem(failure: string, computer: "This computer" | "The machine"): AppText {
  switch (failure) {
    case "ERR_CONNECTION_REFUSED": return "Nothing answers at this address. If it is a dev server, start it.";
    case "ERR_NAME_NOT_RESOLVED": return "This site could not be found.";
    case "ERR_INTERNET_DISCONNECTED": return `${computer} is offline.`;
    case "ERR_INVALID_AUTH_CREDENTIALS": return "This page asks for a name and a password.";
    case "ERR_FILE_NOT_FOUND": return "This file does not exist.";
    default: return appSentence(`The page did not open (${failure}).`);
  }
}

/** Android Chrome's user agent, with this browser's own version. */
function mobileUserAgent(desktop: string): string {
  const version = /Chrome\/(\d+)/.exec(desktop)?.[1] ?? "120";
  return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Mobile Safari/537.36`;
}

/** What makes a page a phone's, or shows it in a theme, but for its size. */
export function lookCommands({ viewport, colorScheme, userAgent }: {
  viewport?: BrowserViewport;
  colorScheme?: BrowserColorScheme;
  /** The browser's own. */
  userAgent: () => string;
}): Array<[method: string, params: Record<string, unknown>]> {
  const mobile = viewport?.mobile === true;
  return [
    ["Emulation.setTouchEmulationEnabled", { enabled: mobile, ...(mobile ? { maxTouchPoints: 5 } : {}) }],
    ["Emulation.setUserAgentOverride", { userAgent: mobile ? mobileUserAgent(userAgent()) : "" }],
    ["Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: colorScheme ?? "" }] }]
  ];
}
