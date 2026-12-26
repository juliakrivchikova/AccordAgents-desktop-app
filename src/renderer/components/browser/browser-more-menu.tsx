import { useState } from "react";
import { ArrowSquareOutIcon, BroomIcon, CodeIcon, DotsThreeIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { browserSite, isLocalHost, type BrowserDevServers, type BrowserTabState } from "../../../shared/browser";
import { IconButton } from "../primitives";
import { browserCommand, clearBrowserData, devServerCommand, updateBrowserPreferences } from "./browser-commands";
import { useBrowserPreferences } from "./use-browser-data";

interface BrowserMoreMenuProps {
  conversationId: string;
  tab?: BrowserTabState;
  servers?: BrowserDevServers;
}

export const BrowserMoreMenu = ({ conversationId, tab, servers }: BrowserMoreMenuProps): JSX.Element => {
  const preferences = useBrowserPreferences();
  const [clearing, setClearing] = useState(false);
  const site = tab?.url ? browserSite(tab.url) : undefined;
  const askedSite = site && !isLocalHost(new URL(tab!.url).hostname) ? site : undefined;
  const machine = tab?.machine;
  /** A machine's local address is not this computer's. */
  const opensOutside = askedSite !== undefined || site !== undefined && !machine;
  const autoVerify = servers?.servers[0]?.autoVerify;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label="More browser actions" tooltip="More" tooltipSide="top" icon={DotsThreeIcon} data-testid="browser-more" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-60">
          <DropdownMenuItem disabled={!opensOutside} onSelect={() => void browserCommand(conversationId, { type: "open-outside" })}>
            <ArrowSquareOutIcon aria-hidden />
            <span>Open in default browser</span>
          </DropdownMenuItem>
          {!machine && (
            <DropdownMenuItem disabled={!tab?.url} onSelect={() => void browserCommand(conversationId, { type: "dev-tools" })}>
              <CodeIcon aria-hidden />
              <span>Open DevTools</span>
            </DropdownMenuItem>
          )}
          {preferences && (
            <>
              <DropdownMenuSeparator />
              {askedSite && (
                <DropdownMenuCheckboxItem
                  checked={preferences.allowedSites.includes(askedSite)}
                  onCheckedChange={(allowed) => void updateBrowserPreferences(allowed ? { allowSite: askedSite } : { forgetSite: askedSite })}
                >
                  <span className="truncate">Always allow members on {askedSite}</span>
                </DropdownMenuCheckboxItem>
              )}
              {autoVerify !== undefined && (
                <DropdownMenuCheckboxItem checked={autoVerify} onCheckedChange={(enabled) => void devServerCommand(conversationId, { type: "auto-verify", enabled }, machine?.id)}>
                  Members check their changes here
                </DropdownMenuCheckboxItem>
              )}
              <DropdownMenuCheckboxItem
                checked={preferences.linkTarget === "pane"}
                onCheckedChange={(here) => void updateBrowserPreferences({ linkTarget: here ? "pane" : "browser" })}
              >
                Open chat links here
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem checked={preferences.keepCookies} onCheckedChange={(keepCookies) => void updateBrowserPreferences({ keepCookies })}>
                <span>Keep cookies after quitting</span>
                <DropdownMenuShortcut className="tracking-normal">Reloads pages</DropdownMenuShortcut>
              </DropdownMenuCheckboxItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setClearing(true)}>
            <BroomIcon aria-hidden />
            <span>Clear browsing data</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={clearing} onOpenChange={setClearing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear browsing data?</DialogTitle>
            <DialogDescription>This removes the cookies, sign-ins, site data and cache of the built-in browser{machine ? ` on ${machine.name}` : ""}. Your default browser{machine ? " and the built-in browser on this computer are" : " is"} not touched.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClearing(false)}>Cancel</Button>
            <Button onClick={() => { setClearing(false); void clearBrowserData(machine?.id); }}>Clear data</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
