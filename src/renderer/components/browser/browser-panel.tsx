import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { LoadingBar } from "@/components/ui/loading-bar";
import { cn } from "@/lib/utils";
import { isLocalHost, type BrowserDevServers, type BrowserTabState } from "../../../shared/browser";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { PanelFrame, type PanelBackAction } from "../files/file-panel";
import type { SharedSidePanelResize } from "../primitives";
import { browserCommand } from "./browser-commands";
import { BrowserTabStrip } from "./browser-tab-strip";
import { BrowserToolbar } from "./browser-toolbar";
import { ViewportBar } from "./browser-viewport";
import { DevServerList } from "./dev-server-list";
import { MachinePage } from "./machine-page";
import { panelActionOf } from "./panel-shortcut";
import { useBrowserTabs, useDevServers } from "./use-browser-data";
import { usePageSlot } from "./use-page-slot";

interface PageTextProps {
  conversationId: string;
  machineId?: string;
  servers?: BrowserDevServers;
}

const StartPage = ({ conversationId, machineId, servers }: PageTextProps): JSX.Element => {
  useLocale();
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-1.5 px-4 pt-12" data-testid="browser-start-page">
      <h4 className="px-2 text-ui-13 font-medium text-ui-text">{t("Dev servers")}</h4>
      {servers && <DevServerList conversationId={conversationId} machineId={machineId} servers={servers} />}
    </div>
  );
};

function isLocalPage(url: string): boolean {
  return URL.canParse(url) && isLocalHost(new URL(url).hostname);
}

const ProblemPage = ({ conversationId, machineId, servers, tab }: PageTextProps & { tab: BrowserTabState }): JSX.Element => {
  useLocale();
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-3 px-4 pt-12 text-center" role="alert">
      <p className="text-ui-13 text-ui-text-2">{tab.problem ? tMessage(tab.problem) : ""}</p>
      <Button size="sm" variant="outline" onClick={() => void browserCommand(conversationId, { type: "reload" })}>{t("Try again")}</Button>
      {servers && isLocalPage(tab.url) && <div className="w-full text-left"><DevServerList conversationId={conversationId} machineId={machineId} servers={servers} /></div>}
    </div>
  );
};

/** Said in place of a machine's page while the machine is away. */
const AwayPage = ({ machine }: { machine: string }): JSX.Element => {
  useLocale();
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-3 px-4 pt-12 text-center" role="alert">
      <p className="text-ui-13 text-balance text-ui-text-2">{t("{machine} is not connected. The page opens again once it is back.", { machine })}</p>
    </div>
  );
};

interface BrowserPanelProps {
  conversationId: string;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  onClose: () => void;
}

/** The chat's browser in the side panel. The page itself is a native view the
 *  main process draws over the slot, or the live picture of a machine's. */
export const BrowserPanel = ({ conversationId, back, sharedResize, onClose }: BrowserPanelProps): JSX.Element => {
  useLocale();
  const state = useBrowserTabs(conversationId);
  const [picking, setPicking] = useState(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const tab = state?.tabs.find((item) => item.id === state.activeTabId);
  const machine = tab?.machine;
  const servers = useDevServers(conversationId, machine);
  const shown = Boolean(tab?.url && !tab.problem) && !machine;
  const { slotRef, still } = usePageSlot(conversationId, shown ? tab?.id : undefined);

  useEffect(() => window.consensus.onBrowserEvent((event) => {
    if (event.type === "picking" && event.conversationId === conversationId) setPicking(event.active);
    if (event.type === "shortcut" && event.conversationId === conversationId && event.shortcut === "focus-address") addressRef.current?.focus();
    if (event.type === "shortcut" && event.conversationId === conversationId && event.shortcut === "pick-element") void browserCommand(conversationId, { type: "pick-element" });
  }), [conversationId]);

  const pageSize = (): { width: number; height: number } => {
    const box = slotRef.current?.getBoundingClientRect();
    return { width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0) };
  };

  const newTab = async (): Promise<void> => {
    // Focused once the tab is there: what is typed is that tab's address.
    await browserCommand(conversationId, { type: "new-tab" });
    addressRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const action = panelActionOf(event);
    if (!action) return;
    event.preventDefault();
    if (action === "address") addressRef.current?.focus();
    else if (action === "new-tab") void newTab();
    else if (action !== "close-tab") void browserCommand(conversationId, { type: action });
    else if (tab) void browserCommand(conversationId, { type: "close-tab", tabId: tab.id });
  };
  const problem = tab?.problem && <ProblemPage conversationId={conversationId} machineId={machine?.id} tab={tab} servers={servers} />;

  return (
    <PanelFrame
      title={t("Browser")}
      header={<BrowserTabStrip conversationId={conversationId} tabs={state?.tabs ?? []} activeTabId={state?.activeTabId} onNewTab={() => void newTab()} />}
      closeLabel={t("Close browser")}
      back={back}
      sharedResize={sharedResize}
      onClose={onClose}
      onKeyDown={onKeyDown}
    >
      <div className="flex min-h-0 flex-1 flex-col" data-testid="browser-panel">
        <BrowserToolbar conversationId={conversationId} tab={tab} servers={servers} picking={picking} addressRef={addressRef} pageSize={pageSize} />
        {tab?.viewport && <ViewportBar conversationId={conversationId} viewport={tab.viewport} />}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {tab?.loading && <LoadingBar label={t("Loading page")} className="z-1" />}
          {tab && machine && tab.url ? (
            <MachinePage conversationId={conversationId} tabId={tab.id} areaRef={slotRef} sized={Boolean(tab.viewport)} loading={tab.loading}>
              {machine.link === "away" ? <AwayPage machine={machine.name} /> : problem || undefined}
            </MachinePage>
          ) : shown ? (
            <div ref={slotRef} data-testid="browser-page" className={cn("relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-ui-8", tab?.viewport && "bg-ui-subtle")}>
              {still && (
                <img
                  src={still.image}
                  alt=""
                  className="absolute max-w-none rounded-ui-8"
                  style={{ left: still.x, top: still.y, width: still.width, height: still.height }}
                />
              )}
            </div>
          ) : problem || state && <StartPage conversationId={conversationId} machineId={machine?.id} servers={servers} />}
        </div>
      </div>
    </PanelFrame>
  );
};
