import { browserSite, isBrowserPageUrl } from "./browser";
import type { ChatMessage, ChatOpenedSite } from "./types";

/*
 * The sites a member opened in a browser during a turn, kept with its reply
 * (metadata.openedSites) and shown as cards at its end, as Claude's desktop
 * app does. The built-in browser says itself what it opened (BrowserTools);
 * Chrome and other browsers are read from the CLI's own calls
 * (openedSiteCalls.ts).
 */

const VIAS: ReadonlySet<unknown> = new Set<ChatOpenedSite["via"]>(["pane", "chrome", "browser"]);

function isOpenedSite(value: unknown): value is ChatOpenedSite {
  const { url, via } = (value ?? {}) as Partial<ChatOpenedSite>;
  return typeof url === "string" && isBrowserPageUrl(url) && VIAS.has(via);
}

const siteKey = ({ url, via }: ChatOpenedSite): string => `${via}\n${browserSite(url) ?? url}`;

/** The reply's sites with one more: a site has one card, for the page of it
 *  opened last. */
export function withOpenedSite(sites: readonly ChatOpenedSite[], opened: ChatOpenedSite): ChatOpenedSite[] {
  const key = siteKey(opened);
  return sites.some((site) => siteKey(site) === key)
    ? sites.map((site) => siteKey(site) === key ? opened : site)
    : [...sites, opened];
}

const NO_SITES: ChatOpenedSite[] = [];

export function chatOpenedSitesOf(message: Pick<ChatMessage, "metadata">): ChatOpenedSite[] {
  const sites: unknown = message.metadata?.openedSites;
  return Array.isArray(sites) ? sites.filter(isOpenedSite) : NO_SITES;
}
