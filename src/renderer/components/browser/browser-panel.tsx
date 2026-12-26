import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { LoadingBar } from "@/components/ui/loading-bar";
import { cn } from "@/lib/utils";
import { isLocalHost, type BrowserDevServers, type BrowserTabState } from "../../../shared/browser";
import type { NavigationStep } from "../../app/navigation-history";
import { navigationShortcutStep } from "../../app/navigation-shortcut";
import { isMacPlatform } from "../../lib/platform";
import { PanelFrame, type PanelBackAction } from "../files/file-panel";
import type { SharedSidePanelResize } from "../primitives";
import { browserCommand } from "./browser-commands";
import { BrowserTabStrip } from "./browser-tab-strip";
import { BrowserToolbar } from "./browser-toolbar";
import { ViewportBar } from "./browser-viewport";
import { DevServerList } from "./dev-server-list";
import { useBrowserTabs, useDevServers } from "./use-browser-data";
import { usePageSlot } from "./use-page-slot";

const StartPage = ({ conversationId, servers }: { conversationId: string; servers?: BrowserDevServers }): JSX.Element => (
  <div className="mx-auto flex w-full max-w-sm flex-col gap-1.5 px-4 pt-12" data-testid="browser-start-page">
    <h4 className="px-2 text-ui-13 font-medium text-ui-text">Dev servers</h4>
    {servers && <DevServerList conversationId={conversationId} servers={servers} />}
  </div>
);

function isLocalPage(url: string): boolean {
  return URL.canParse(url) && isLocalHost(new URL(url).hostname);
}

const ProblemPage = ({ conversationId, tab, servers }: { conversationId: string; tab: BrowserTabState; servers?: BrowserDevServers }): JSX.Element => (
  <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-3 px-4 pt-12 text-center" role="alert">
    <p className="text-ui-13 text-ui-text-2">{tab.problem}</p>
    <Button size="sm" variant="outline" onClick={() => void browserCommand(conversationId, { type: "reload" })}>Try again</Button>
    {servers && isLocalPage(tab.url) && <div className="w-full text-left"><DevServerList conversationId={conversationId} servers={servers} /></div>}
  </div>
);

/** The browser's own shortcuts while the keyboard is in the panel around the page. */
function panelShortcut(event: ReactKeyboardEvent, act: { address: () => void; newTab: () => void; closeTab: () => void; reload: () => void; pick: () => void; history: (step: NavigationStep) => void }): void {
  // Back and Forward are the page's here, as they are with the keyboard in the page.
  const step = navigationShortcutStep(event);
  if (step) {
    event.preventDefault();
    act.history(step);
    return;
  }
  const command = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!command || event.altKey) return;
  const action = event.shiftKey
    ? event.code === "KeyS" ? act.pick : undefined
    : ({ KeyL: act.address, KeyT: act.newTab, KeyW: act.closeTab, KeyR: act.reload } as Record<string, (() => void) | undefined>)[event.code];
  if (!action) return;
  event.preventDefault();
  action();
}

interface BrowserPanelProps {
  conversationId: string;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  onClose: () => void;
}

/** The chat's browser in the side panel. The page itself is a native view the main process draws over the slot. */
export const BrowserPanel = ({ conversationId, back, sharedResize, onClose }: BrowserPanelProps): JSX.Element => {
  const state = useBrowserTabs(conversationId);
  const servers = useDevServers(conversationId);
  const [picking, setPicking] = useState(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const tab = state?.tabs.find((item) => item.id === state.activeTabId);
  const shown = Boolean(tab?.url && !tab.problem);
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

  return (
    <PanelFrame
      title="Browser"
      header={<BrowserTabStrip conversationId={conversationId} tabs={state?.tabs ?? []} activeTabId={state?.activeTabId} onNewTab={() => void newTab()} />}
      closeLabel="Close browser"
      back={back}
      sharedResize={sharedResize}
      onClose={onClose}
      onKeyDown={(event) => panelShortcut(event, {
        address: () => addressRef.current?.focus(),
        newTab: () => void newTab(),
        closeTab: () => { if (tab) void browserCommand(conversationId, { type: "close-tab", tabId: tab.id }); },
        reload: () => void browserCommand(conversationId, { type: "reload" }),
        pick: () => void browserCommand(conversationId, { type: "pick-element" }),
        history: (step) => void browserCommand(conversationId, { type: step < 0 ? "back" : "forward" })
      })}
    >
      <div className="flex min-h-0 flex-1 flex-col" data-testid="browser-panel">
        <BrowserToolbar conversationId={conversationId} tab={tab} servers={servers} picking={picking} addressRef={addressRef} pageSize={pageSize} />
        {tab?.viewport && <ViewportBar conversationId={conversationId} viewport={tab.viewport} />}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {tab?.loading && <LoadingBar label="Loading page" className="z-1" />}
          {shown ? (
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
          ) : tab?.problem
            ? <ProblemPage conversationId={conversationId} tab={tab} servers={servers} />
            : state && <StartPage conversationId={conversationId} servers={servers} />}
        </div>
      </div>
    </PanelFrame>
  );
};
