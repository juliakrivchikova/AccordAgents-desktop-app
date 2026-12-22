import { useEffect, useRef } from "react";
import { GlobeSimpleIcon, PlusIcon, XIcon } from "@phosphor-icons/react";

import { useDelayedFlag } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { browserAddressLabel, type BrowserTabState } from "../../../shared/browser";
import { IconButton } from "../primitives";
import { browserCommand } from "./browser-commands";

export function browserTabTitle(tab: Pick<BrowserTabState, "title" | "url">): string {
  return tab.title || (tab.url ? browserAddressLabel(tab.url) : "New tab");
}

const TabMark = ({ tab }: { tab: BrowserTabState }): JSX.Element => {
  const loading = useDelayedFlag(tab.loading);
  if (loading) return <Spinner size={14} />;
  if (tab.favicon) return <img src={tab.favicon} alt="" className="size-3.5 shrink-0 rounded-[3px]" />;
  return <GlobeSimpleIcon size={14} className="shrink-0" aria-hidden />;
};

interface BrowserTabStripProps {
  conversationId: string;
  tabs: BrowserTabState[];
  activeTabId?: string;
}

export const BrowserTabStrip = ({ conversationId, tabs, activeTabId }: BrowserTabStripProps): JSX.Element => {
  const activeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-1">
      <div role="tablist" aria-label="Browser tabs" className="flex min-w-0 items-center gap-0.5 overflow-x-auto [&::-webkit-scrollbar]:hidden">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const title = browserTabTitle(tab);
          return (
            <div
              key={tab.id}
              ref={active ? activeRef : undefined}
              data-testid="browser-tab"
              className={cn(
                "group flex h-7 max-w-44 min-w-20 shrink-0 items-center rounded-ui-8 pr-1 text-ui-13 transition-colors duration-120 ease-ui-out",
                active ? "bg-ui-row-active text-ui-select-fg" : "text-ui-text-2 hover:bg-ui-row-hover"
              )}
              onAuxClick={(event) => {
                if (event.button === 1) void browserCommand(conversationId, { type: "close-tab", tabId: tab.id });
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-ui-8 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-ui-focus-ring"
                onClick={() => void browserCommand(conversationId, { type: "select-tab", tabId: tab.id })}
              >
                <TabMark tab={tab} />
                <span className="min-w-0 truncate">{title}</span>
              </button>
              <IconButton
                size="xs"
                label={`Close ${title}`}
                icon={XIcon}
                iconClassName="size-3"
                className={cn("shrink-0 transition-opacity duration-120 ease-ui-out focus-visible:opacity-100", !active && "opacity-0 group-hover:opacity-100")}
                onClick={() => void browserCommand(conversationId, { type: "close-tab", tabId: tab.id })}
              />
            </div>
          );
        })}
        {tabs.length === 0 && <span className="truncate text-ui-14 font-semibold text-ui-text">Browser</span>}
      </div>
      {tabs.length > 0 && (
        <IconButton label="New tab" tooltip="New tab" icon={PlusIcon} onClick={() => void browserCommand(conversationId, { type: "new-tab" })} />
      )}
    </div>
  );
};
