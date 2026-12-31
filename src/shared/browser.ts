/**
 * The browser in a chat's right panel: its tabs, the project's dev servers
 * and the addresses it opens. The pages live in the main process
 * (src/main/services/browser); the window draws the panel around them.
 */

export interface BrowserViewport {
  width: number;
  height: number;
  /** A phone: touch, the mobile user agent, the page's own mobile layout. */
  mobile: boolean;
}

export type BrowserColorScheme = "light" | "dark";

/** The machine whose Chrome has a tab's page. */
export interface BrowserTabMachine {
  id: string;
  name: string;
  /** `connecting`: lost a moment ago, or not reached yet; the last picture stays. */
  link: "connected" | "connecting" | "away";
}

export interface BrowserTabState {
  id: string;
  /** None: the page is on this computer. */
  machine?: BrowserTabMachine;
  /** Empty: the start page (dev servers and the address field). */
  url: string;
  title: string;
  /** The page's icon as a data URL. */
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Why the page did not open, or that it crashed. */
  problem?: string;
  viewport?: BrowserViewport;
  colorScheme?: BrowserColorScheme;
}

export interface BrowserChatState {
  conversationId: string;
  tabs: BrowserTabState[];
  activeTabId?: string;
}

export type BrowserDevServerStatus = "stopped" | "starting" | "running" | "failed";

export interface BrowserDevServer {
  name: string;
  url: string;
  /** The command as typed in a terminal; none for a server the app only opens. */
  command?: string;
  status: BrowserDevServerStatus;
  error?: string;
  /** After changing files it shows, a member checks the page by itself. */
  autoVerify: boolean;
}

export interface BrowserDevServers {
  /** `.claude/launch.json`, when the project has one. */
  configPath?: string;
  /** Why it could not be read. */
  problem?: string;
  servers: BrowserDevServer[];
}

/** Where a link of the chat opens; none chosen yet: the first click asks. */
export type BrowserLinkTarget = "pane" | "browser";

export interface BrowserPreferences {
  linkTarget?: BrowserLinkTarget;
  /** Sign-ins and site data outlive the app. */
  keepCookies: boolean;
  /** Members on this computer get the browser tools. */
  membersMayUse: boolean;
  /** Sites members open without asking (hosts, with a port when not the usual one). */
  allowedSites: string[];
}

export const DEFAULT_BROWSER_PREFERENCES: BrowserPreferences = { keepCookies: true, membersMayUse: true, allowedSites: [] };

/** An element the User picked on a page, for the message being written. */
export interface BrowserPickedElement {
  conversationId: string;
  url: string;
  selector: string;
  /** The element's own HTML, shortened. */
  html: string;
  /** A picture of it (JPEG data URL). */
  image?: string;
}

/** A picture of the page standing in for it, at its place in the slot. */
export interface BrowserStill {
  image: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the panel wants the page drawn, in the window's CSS pixels. */
export interface BrowserSlot {
  conversationId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Something of the app is drawn over the page: a still stands in for it. */
  covered: boolean;
}

/** Whether the page a panel was to come up for is there still. */
export const isShowOpen = ({ tabId }: BrowserShow, tabs: ReadonlyArray<{ id: string }>): boolean =>
  tabId ? tabs.some(({ id }) => id === tabId) : tabs.length > 0;

/** A chat whose panel comes up for the page a member opened, in this tab when
 *  that is known (a machine's program from before `openedAt` does not say). */
export interface BrowserShow {
  conversationId: string;
  tabId?: string;
}

export type BrowserEvent =
  | { type: "tabs"; state: BrowserChatState }
  /** `machineId`: of the project's copy on a machine. */
  | { type: "servers"; conversationId: string; machineId?: string; servers: BrowserDevServers }
  | { type: "preferences"; preferences: BrowserPreferences }
  /** The picture of a page a card shows is there now, or a newer one. */
  | { type: "picture"; conversationId: string; url: string }
  /** A member opened a page: the chat's panel comes up. Kept until the window says it did (browserShown). */
  | { type: "show" } & BrowserShow
  /** A shortcut pressed while the page has the keyboard. */
  | { type: "shortcut"; conversationId: string; shortcut: BrowserShortcut }
  /** A page on a machine saved a download there, or could not. */
  | { type: "saved"; conversationId: string; name: string; machine: string; failed?: true }
  | { type: "picking"; conversationId: string; active: boolean }
  | { type: "picked"; element: BrowserPickedElement };

export type BrowserShortcut = "focus-address" | "toggle-panel" | "pick-element";

/** One command a name, so each is told from the others by its type. */
type Named<Type extends string> = Type extends string ? { type: Type } : never;

export type BrowserCommand =
  | { type: "new-tab"; url?: string }
  | { type: "close-tab"; tabId: string }
  | { type: "select-tab"; tabId: string }
  /** What was typed in the address field, or a link: in the open tab, or in the tab that already shows it. */
  | { type: "open"; address: string; reuseTab?: boolean; /** Of a machine's member: a local address there is that machine's. */ machineId?: string }
  | Named<"back" | "forward" | "reload" | "reload-uncached" | "stop" | "open-outside" | "dev-tools" | "pick-element" | "cancel-pick">
  | { type: "viewport"; viewport?: BrowserViewport }
  | { type: "color-scheme"; colorScheme?: BrowserColorScheme };

export type BrowserServerCommand =
  /** `command`: what the list showed, which is all that may run. */
  | { type: "start"; name: string; command: string }
  | { type: "stop"; name: string }
  | { type: "stop-all" }
  | { type: "auto-verify"; enabled: boolean }
  /** Writes `.claude/launch.json` from what the project's package.json runs. */
  | { type: "create-config" };

export type BrowserPreferencesUpdate = Partial<Omit<BrowserPreferences, "allowedSites">> & {
  allowSite?: string;
  forgetSite?: string;
};

export const BROWSER_VIEWPORT_PRESETS: Record<"mobile" | "tablet", BrowserViewport> = {
  mobile: { width: 375, height: 812, mobile: true },
  tablet: { width: 768, height: 1024, mobile: false }
};

const LOCAL_HOST = /^(localhost|(?:[\w-]+\.)+localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])$/i;
const IPV4_HOST = /^\d{1,3}(\.\d{1,3}){3}$/;
/** `host`, `host:port`, then a path, a query or a hash. */
const BARE_ADDRESS = /^(\[[\da-f:]+\]|[^\s\\/?#:[\]]+)(:\d{1,5})?([/?#].*)?$/i;

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOST.test(hostname);
}

function parsedUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** Addresses a tab may show. Everything else (`javascript:`, `data:`, an
 *  app's own scheme) is not a page to open. */
export function isBrowserPageUrl(url: string): boolean {
  return /^(https?|file):$/.test(parsedUrl(url)?.protocol ?? "") || url === "about:blank";
}

/**
 * What was typed in the address field, as a browser reads it: an address
 * (https unless it is a local one, which dev servers serve over http), a
 * file's path, else words to search for. Undefined for nothing or for an
 * address no tab may show.
 */
export function browserAddress(input: string): string | undefined {
  const text = input.trim();
  const address = browserPageAddress(text);
  if (address) return address;
  // `mailto:`, `javascript:` and the like are not words to search for, nor is
  // an address or a file's path that cannot be read.
  if (!text || /^[a-z][a-z\d+.-]*:\S/i.test(text) || /^(~?[\\/]|~$)/.test(text)) return undefined;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

/** The same for what is an address already; words are none. */
export function browserPageAddress(input: string): string | undefined {
  const text = input.trim();
  if (text === "about:blank") return text;
  if (/^(https?|file):\/\//i.test(text)) {
    const url = parsedUrl(text);
    return url && isBrowserPageUrl(url.href) ? url.href : undefined;
  }
  const windowsPath = /^[a-z]:[\\/]/i.test(text);
  if (windowsPath || /^\/[^/\s]/.test(text)) {
    const file = windowsPath ? `/${text.replace(/\\/g, "/")}` : text;
    return parsedUrl(`file://${encodeURI(file).replace(/[?#]/g, encodeURIComponent)}`)?.href;
  }
  const bare = BARE_ADDRESS.exec(text);
  const host = bare?.[1];
  if (host && (isLocalHost(host) || IPV4_HOST.test(host) || bare[2] || /\.[a-z][a-z\d-]+$/i.test(host))) {
    const url = parsedUrl(`${isLocalHost(host) || IPV4_HOST.test(host) ? "http" : "https"}://${text}`);
    if (url) return url.href;
  }
  return undefined;
}

/** The address as it is kept or shown: a name and a password in it are only
 *  for the page's server. */
export function withoutSignIn(url: string): string {
  const parsed = parsedUrl(url);
  if (!parsed?.username && !parsed?.password) return url;
  parsed.username = "";
  parsed.password = "";
  return parsed.href;
}

/** The site of an address as permissions name it: its host without `www.`,
 *  with the port when it is not the usual one. None without a host. */
export function browserSite(url: string): string | undefined {
  const parsed = parsedUrl(url);
  return parsed && /^https?:$/.test(parsed.protocol) && parsed.host ? parsed.host.toLowerCase().replace(/^www\./, "") : undefined;
}

/** A site the User typed or a page's address, as the allowed list keeps it; none for a file. */
export function browserSiteFromInput(input: string): string | undefined {
  const text = input.trim();
  if (/^[~./\\]/.test(text)) return undefined;
  // `host:port` has no scheme; `file:` and `mailto:` are other ones.
  return browserSite(/^[a-z][a-z\d+.-]*:(?!\d+(?:$|[/?#]))/i.test(text) ? text : `https://${text}`);
}

function filePath(url: URL): string {
  const pathname = url.pathname.replace(/^\/(?=[a-z]:\/)/i, "");
  try {
    return decodeURIComponent(pathname);
  } catch {
    // A name with a lone "%" is written as it is in the address.
    return pathname;
  }
}

/** How the panel and the cards write an address: without `https://`, `www.`
 *  and a lone closing slash. */
export function browserAddressLabel(url: string): string {
  const parsed = parsedUrl(url);
  if (!parsed) return url;
  if (parsed.protocol === "file:") return filePath(parsed);
  if (!parsed.host) return url;
  const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return `${parsed.host.replace(/^www\./, "")}${rest === "/" ? "" : rest}`;
}
