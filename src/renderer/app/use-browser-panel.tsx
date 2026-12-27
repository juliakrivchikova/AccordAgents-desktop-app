import { useCallback, useEffect, useRef, useState } from "react";
import { GlobeSimpleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isLocalHost, type BrowserLinkTarget } from "../../shared/browser";
import type { Conversation } from "../../shared/types";
import type { ArtifactsState } from "../components/artifacts/use-artifacts";
import { browserCommand, updateBrowserPreferences } from "../components/browser/browser-commands";
import { openInDefaultBrowser, type OpenExternalLink } from "../components/browser/external-link-context";
import { isBrowserChord } from "../components/browser/panel-shortcut";
import { addPickedElementToChat } from "../components/browser/picked-element-draft";
import { getChatSlotPanel, setChatSlotPanel } from "../components/chat/chat-right-panel-store";
import { IconButton } from "../components/primitives";
import { isMacPlatform } from "../lib/platform";

/** The machine whose browser has the link of a member there: its local
 *  address is that machine's own, and a page opened there is there still.
 *  None for one whose program has no browser: its links open as they did. */
async function machineOfLink(url: string, where: "outside" | "panel" | undefined, machineId: string | undefined): Promise<string | undefined> {
  if (!machineId || where !== "panel" && !(URL.canParse(url) && isLocalHost(new URL(url).hostname))) return undefined;
  return (await window.consensus.browserMachines()).includes(machineId) ? machineId : undefined;
}

const LinkQuestion = ({ url, onAnswer, onClose }: { url: string; onAnswer: (target: BrowserLinkTarget) => void; onClose: () => void }): JSX.Element => (
  <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-md" data-testid="browser-link-question">
      <DialogHeader>
        <DialogTitle>Where should links open?</DialogTitle>
        <DialogDescription className="break-words">
          {url}
          <br />
          Your answer is kept for every link in a chat. {isMacPlatform() ? "⌘" : "Ctrl"}-click always opens the default browser.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={() => onAnswer("browser")}>Default browser</Button>
        <Button onClick={() => onAnswer("pane")}>Built-in browser</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

/**
 * The built-in browser in the app: the top bar's button and its shortcut,
 * the chat's web links, and what the browser itself asks for (a member
 * opened a page, the User picked an element of one).
 */
export function useBrowserPanel(args: {
  activeChat?: Conversation;
  artifacts: ArtifactsState;
  /** False while Settings or another screen covers the chat: its shortcut and its links are not the chat's. */
  enabled: boolean;
}): { toggle: JSX.Element | null; openLink: OpenExternalLink; linkQuestion: JSX.Element | null } {
  const { activeChat, artifacts, enabled } = args;
  const open = artifacts.fileTarget?.kind === "browser";
  const [asked, setAsked] = useState<{ conversationId: string; url: string }>();

  const toggle = (): void => {
    if (!activeChat) return;
    if (open) artifacts.closePanel();
    else artifacts.openBrowser();
  };
  /** In the tab that has the page, else in a new one. */
  const openInPanel = (conversationId: string, url: string, machineId?: string): void => {
    // Of the open chat it goes through its panel's own way in, so a file still being read does not take its place.
    if (conversationId === activeChat?.id) artifacts.openBrowser();
    else setChatSlotPanel(conversationId, { kind: "browser" });
    void browserCommand(conversationId, { type: "open", address: url, reuseTab: true, machineId });
  };
  const now = { toggle, openInPanel, conversationId: enabled ? activeChat?.id : undefined };
  const latest = useRef(now);
  latest.current = now;

  useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isBrowserChord(event)) return;
      event.preventDefault();
      latest.current.toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  useEffect(() => window.consensus.onBrowserEvent((event) => {
    if (event.type === "picked") addPickedElementToChat(event.element);
    if (event.type === "saved") {
      if (event.failed) toast.error(`${event.name} was not saved on ${event.machine}: the download failed`);
      else toast(`${event.name} was saved in Downloads on ${event.machine}`);
    }
    if (event.type === "shortcut" && event.shortcut === "toggle-panel" && event.conversationId === latest.current.conversationId) latest.current.toggle();
    if (event.type === "show") {
      // Never over something the User has open: a document, a file, a thread.
      const shown = getChatSlotPanel(event.conversationId);
      if (!shown || shown.kind === "members") setChatSlotPanel(event.conversationId, { kind: "browser" });
    }
  }), []);

  const openLink = useCallback<OpenExternalLink>(async (url, where, author) => {
    const { conversationId } = latest.current;
    const machineId = conversationId && await machineOfLink(url, where, author).catch(() => undefined);
    // This computer's own browser cannot reach it, wherever links go.
    if (conversationId && machineId) {
      latest.current.openInPanel(conversationId, url, machineId);
      return;
    }
    if (!conversationId || where === "outside" || (!where && !/^https?:/i.test(url))) {
      openInDefaultBrowser(url);
      return;
    }
    if (where === "panel") {
      latest.current.openInPanel(conversationId, url);
      return;
    }
    void window.consensus.browserPreferences().then(({ linkTarget }) => {
      if (linkTarget === "pane") latest.current.openInPanel(conversationId, url);
      else if (linkTarget === "browser") openInDefaultBrowser(url);
      else setAsked({ conversationId, url });
    }, () => openInDefaultBrowser(url));
  }, []);

  return {
    toggle: activeChat ? (
      <IconButton
        label="Browser"
        icon={GlobeSimpleIcon}
        data-testid="browser-toggle"
        pressed={open}
        onClick={toggle}
        tooltip={`Browser (${isMacPlatform() ? "⇧⌘B" : "Ctrl+Shift+B"})`}
      />
    ) : null,
    openLink,
    linkQuestion: asked ? (
      <LinkQuestion
        url={asked.url}
        onClose={() => setAsked(undefined)}
        onAnswer={(linkTarget) => {
          setAsked(undefined);
          void updateBrowserPreferences({ linkTarget });
          if (linkTarget === "pane") openInPanel(asked.conversationId, asked.url);
          else openInDefaultBrowser(asked.url);
        }}
      />
    ) : null
  };
}
