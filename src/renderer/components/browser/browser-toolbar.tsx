import { useState, type RefObject } from "react";
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, CrosshairSimpleIcon, HardDrivesIcon, XIcon } from "@phosphor-icons/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { BrowserDevServers, BrowserTabState } from "../../../shared/browser";
import { t, useLocale } from "@/renderer/lib/i18n";
import { isMacPlatform } from "../../lib/platform";
import { IconButton } from "../primitives";
import { BrowserAddressField } from "./browser-address-field";
import { browserCommand } from "./browser-commands";
import { BrowserMoreMenu } from "./browser-more-menu";
import { ViewportMenu } from "./browser-viewport";
import { DevServerList } from "./dev-server-list";

interface BrowserToolbarProps {
  conversationId: string;
  tab?: BrowserTabState;
  servers?: BrowserDevServers;
  picking: boolean;
  addressRef: RefObject<HTMLInputElement>;
  pageSize: () => { width: number; height: number };
}

const DevServersMenu = ({ conversationId, machineId, servers }: { conversationId: string; machineId?: string; servers: BrowserDevServers }): JSX.Element => {
  useLocale();
  const [open, setOpen] = useState(false);
  const running = servers.servers.some((server) => server.status === "running");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton label={t("Dev servers")} tooltip={t("Dev servers")} tooltipSide="top" icon={HardDrivesIcon} iconWeight={running ? "fill" : "regular"} data-testid="browser-dev-servers" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1">
        <DevServerList conversationId={conversationId} machineId={machineId} servers={servers} onOpened={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
};

/** Its hints open upwards: below is the page, which gives way to a picture under anything HTML. */
export const BrowserToolbar = ({ conversationId, tab, servers, picking, addressRef, pageSize }: BrowserToolbarProps): JSX.Element => {
  useLocale();
  const act = (type: "back" | "forward" | "reload" | "stop" | "pick-element" | "cancel-pick") => (): void => void browserCommand(conversationId, { type });
  return (
    <div className="flex shrink-0 items-center gap-0.5 px-2 py-1.5">
      <IconButton label={t("Back")} tooltip={t("Back")} tooltipSide="top" icon={ArrowLeftIcon} disabled={!tab?.canGoBack} onClick={act("back")} />
      <IconButton label={t("Forward")} tooltip={t("Forward")} tooltipSide="top" icon={ArrowRightIcon} disabled={!tab?.canGoForward} onClick={act("forward")} />
      {tab?.loading
        ? <IconButton label={t("Stop loading")} icon={XIcon} onClick={act("stop")} />
        : <IconButton label={t("Reload")} tooltip={t("Reload")} tooltipSide="top" icon={ArrowClockwiseIcon} disabled={!tab?.url} onClick={act("reload")} />}
      <div className="mx-1 flex min-w-0 flex-1">
        {tab?.machine && <span className="mr-2 flex shrink-0 items-center text-ui-13 text-ui-text-2" data-testid="browser-machine">{tab.machine.name}</span>}
        <BrowserAddressField ref={addressRef} tabId={tab?.id} url={tab?.url ?? ""} onOpen={(address) => void browserCommand(conversationId, { type: "open", address })} />
      </div>
      {servers && <DevServersMenu conversationId={conversationId} machineId={tab?.machine?.id} servers={servers} />}
      <ViewportMenu conversationId={conversationId} tab={tab} pageSize={pageSize} />
      <IconButton
        label={t("Select an element for the message")}
        tooltip={t("Select an element for the message ({shortcut})", { shortcut: isMacPlatform() ? "⇧⌘S" : "Ctrl+Shift+S" })}
        tooltipSide="top"
        icon={CrosshairSimpleIcon}
        pressed={picking}
        disabled={!tab?.url || Boolean(tab.problem)}
        data-testid="browser-pick-element"
        onClick={act(picking ? "cancel-pick" : "pick-element")}
      />
      <BrowserMoreMenu conversationId={conversationId} tab={tab} servers={servers} />
    </div>
  );
};
