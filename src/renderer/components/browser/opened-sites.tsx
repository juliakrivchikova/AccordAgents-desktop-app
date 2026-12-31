import { useContext, useEffect, useState } from "react";
import { ArrowSquareOutIcon, CopyIcon, DotsThreeIcon, GlobeSimpleIcon, GoogleChromeLogoIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { browserAddressLabel, browserSite, isLocalHost } from "../../../shared/browser";
import type { ChatOpenedSite } from "../../../shared/types";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import { FileLinkAuthorContext } from "../files/file-panel-context";
import { IconButton } from "../primitives";
import { ExternalLinkContext, openInDefaultBrowser } from "./external-link-context";

/** The cards shown before "Show N more". */
const SHOWN_AT_ONCE = 3;

const OPENED_WITH: Record<Exclude<ChatOpenedSite["via"], "pane">, AppText> = {
  chrome: "Chrome on your computer",
  browser: "The member’s own browser"
};

// A card scrolled back into the timeline has its picture at once, so its row
// keeps its height. Those of the chat on screen only: they are large.
let kept: { conversationId?: string; pictures: Map<string, string> } = { pictures: new Map() };

/** The page as it looked when it was opened; none on another device. */
function usePagePicture(conversationId: string, url: string): string | undefined {
  const [, redraw] = useState<string>();
  useEffect(() => {
    if (kept.conversationId !== conversationId) kept = { conversationId, pictures: new Map() };
    let current = true;
    const read = (): void => {
      window.consensus.browserPicture(conversationId, url).then((picture) => {
        if (!current || !picture) return;
        kept.pictures.set(url, picture);
        redraw(picture);
      }, () => undefined);
    };
    read();
    // It is taken a moment after the page opens, when a short reply may be on screen already.
    const stop = window.consensus.onBrowserEvent((event) => {
      if (event.type === "picture" && event.conversationId === conversationId && event.url === url) read();
    });
    return () => {
      current = false;
      stop();
    };
  }, [conversationId, url]);
  return kept.conversationId === conversationId ? kept.pictures.get(url) : undefined;
}

const SiteText = ({ url, where }: { url: string; where: string }): JSX.Element => (
  <span className="grid min-w-0 flex-1 text-left">
    <span className="truncate text-ui-13 font-medium text-ui-text">{browserAddressLabel(url)}</span>
    <span className="truncate text-ui-12 text-ui-text-3">{where}</span>
  </span>
);

const CARD = "w-full max-w-md overflow-hidden rounded-ui-8 border border-ui-border bg-ui-panel";

/** A page a member opened in the app's own browser. */
const PaneSiteCard = ({ conversationId, url }: { conversationId: string; url: string }): JSX.Element => {
  useLocale();
  const picture = usePagePicture(conversationId, url);
  const openLink = useContext(ExternalLinkContext);
  const { machineId } = useContext(FileLinkAuthorContext);
  const open = (): void => openLink(url, "panel", machineId);
  const outside = browserSite(url) !== undefined && !(machineId && isLocalHost(new URL(url).hostname));
  return (
    <div className={CARD} data-testid="opened-site-pane">
      {picture && (
        <button type="button" className="block w-full border-b border-ui-border" aria-label={t("Open {name}", { name: browserAddressLabel(url) })} onClick={open}>
          <img src={picture} alt="" className="h-36 w-full object-cover object-top" />
        </button>
      )}
      <div className="flex items-center gap-2.5 py-2 pr-2 pl-3">
        <GlobeSimpleIcon aria-hidden size={16} className="shrink-0 text-ui-text-3" />
        <SiteText url={url} where={t("Opened in the browser pane")} />
        <Button variant="outline" size="sm" onClick={open}>{t("Open")}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label={t("More for {site}", { site: browserAddressLabel(url) })} tooltip={t("More")} icon={DotsThreeIcon} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {outside && (
              <DropdownMenuItem onSelect={() => openInDefaultBrowser(url)}>
                <ArrowSquareOutIcon aria-hidden />
                <span>{t("Open in default browser")}</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(url)}>
              <CopyIcon aria-hidden />
              <span>{t("Copy link")}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

/** A small drawing of a page, with the browser it is open in. */
const PageSketch = ({ chrome }: { chrome: boolean }): JSX.Element => (
  <span aria-hidden className="relative grid h-9 w-12 shrink-0 content-start gap-1 rounded-ui-6 border border-ui-border bg-ui-muted p-1.5">
    <GlobeSimpleIcon size={12} className="text-ui-text-3" />
    <span className="h-0.5 w-7 rounded-full bg-ui-border-strong" />
    <span className="h-0.5 w-5 rounded-full bg-ui-border-strong" />
    {chrome && <GoogleChromeLogoIcon size={16} weight="fill" className="absolute -right-1.5 -bottom-1.5 rounded-full bg-ui-panel p-px text-ui-text-2" />}
  </span>
);

/** A page a member opened in a browser outside the app. */
const OutsideSiteCard = ({ url, via }: { url: string; via: keyof typeof OPENED_WITH }): JSX.Element => {
  useLocale();
  const openLink = useContext(ExternalLinkContext);
  const { machineId } = useContext(FileLinkAuthorContext);
  return (
    <button
      type="button"
      className={`${CARD} flex items-center gap-3 py-2 pr-3 pl-2.5 transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover`}
      data-testid="opened-site-outside"
      onClick={() => openLink(url, "outside", machineId)}
    >
      <PageSketch chrome={via === "chrome"} />
      <SiteText url={url} where={t(OPENED_WITH[via])} />
      <ArrowSquareOutIcon aria-hidden size={14} className="shrink-0 text-ui-text-3" />
    </button>
  );
};

/** The sites a member's turn opened, under its reply (shared/openedSites.ts). */
export const OpenedSites = ({ conversationId, sites }: { conversationId: string; sites: ChatOpenedSite[] }): JSX.Element => {
  useLocale();
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, sites.length - SHOWN_AT_ONCE);
  return (
    <div className="mt-2.5 grid gap-2" data-testid="opened-sites">
      {sites.slice(0, sites.length - hidden).map(({ url, via }) => via === "pane"
        ? <PaneSiteCard key={`${via} ${url}`} conversationId={conversationId} url={url} />
        : <OutsideSiteCard key={`${via} ${url}`} url={url} via={via} />)}
      {hidden > 0 && <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setAll(true)}>{t("Show {count} more", { count: hidden })}</Button>}
    </div>
  );
};
