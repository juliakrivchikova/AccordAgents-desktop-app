import type {
  BrowserColorScheme, BrowserCommand, BrowserDevServers, BrowserPickedElement, BrowserServerCommand, BrowserTabState, BrowserViewport
} from "./browser";

/**
 * The browser of a machine's members (src/main/services/machineBrowser): its
 * Chrome runs on the machine, its tabs are among the others in the chat's
 * panel. What is here goes between the computer and the machine in the
 * machine's room on the User's server, sealed and never stored: `news` from
 * the machine, `asks` of the computer. The page's picture and the User's
 * input have a room of their own (pageView.ts).
 */

/** The User's browser settings as a machine gets them, with its other settings. */
export interface MachineBrowserSettings {
  membersMayUse: boolean;
  keepCookies: boolean;
  allowedSites: string[];
  /** Her computer's own: a page shows her times, her language and her theme wherever its Chrome runs. */
  timeZone: string;
  languages: string[];
  colorScheme?: BrowserColorScheme;
}

export interface MachineBrowserTab extends BrowserTabState {
  /** A member opened it, not the User. */
  byMember?: boolean;
  /** A member led it to the page it shows, not the User. */
  membersPage?: boolean;
  /** When a member last opened a page in it for the User to see. One the
   *  computer has not seen yet brings the chat's panel up, also of a page
   *  opened while the two were apart. */
  openedAt?: number;
  /** A window the page of that tab opened, a sign-in for example: it is in front again once this one closes. */
  windowOf?: string;
}

export interface MachineBrowserChat {
  conversationId: string;
  tabs: MachineBrowserTab[];
}

export type MachineBrowserNews =
  /** Every chat that has tabs there: as the two meet. */
  | { type: "chats"; chats: MachineBrowserChat[] }
  /** One chat's, as they are now. */
  | { type: "chat"; chat: MachineBrowserChat }
  /** A member or a page brought this tab to the front. */
  | { type: "front"; conversationId: string; tabId: string }
  /** The same as a tab's new `openedAt`, between two of which one is from before it: only a program that keeps it names the tab. */
  | { type: "show"; conversationId: string; tabId?: string }
  | { type: "servers"; conversationId: string; servers: BrowserDevServers }
  /** The picture of a page for its card in the chat, which the machine does not keep. */
  | { type: "picture"; conversationId: string; url: string; jpeg: string }
  /** A page's download, which stays on the machine; `failed`: it did not get there whole. */
  | { type: "saved"; conversationId: string; name: string; failed?: true }
  | { type: "answer"; requestId: string; result?: unknown; error?: string };

/** What the User does with a tab of a machine beside using its page.
 *  `pick-element` is answered with a MachinePickedElement once she clicked
 *  one, or with nothing. */
export type MachineTabCommand =
  | { type: "open"; address: string }
  | Exclude<BrowserCommand, { type: "new-tab" | "close-tab" | "select-tab" | "open" | "open-outside" | "dev-tools" | "viewport" | "color-scheme" }>
  | { type: "select" }
  | { type: "close" }
  | { type: "viewport"; viewport?: BrowserViewport }
  | { type: "color-scheme"; colorScheme?: BrowserColorScheme };

export type MachinePickedElement = Omit<BrowserPickedElement, "conversationId">;

export type MachineBrowserAsk =
  | { type: "new-tab"; conversationId: string; tabId: string; url: string; background?: boolean }
  | { type: "tab"; conversationId: string; tabId: string; command: MachineTabCommand }
  | { type: "servers"; conversationId: string }
  | { type: "server-command"; conversationId: string; command: BrowserServerCommand }
  | { type: "clear-data" }
  /** The machine comes to the room of the live picture (pageView.ts). */
  | { type: "view" };

export type MachineBrowserMessage =
  | { from: "machine"; news: MachineBrowserNews }
  | { from: "computer"; requestId: string; ask: MachineBrowserAsk };

/** Both ways in the machine's room. */
export interface MachineBrowserBody {
  type: "machine.browser";
  message: MachineBrowserMessage;
}
