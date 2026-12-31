import { useCallback, useEffect, useRef, useState } from "react";
import { GlobeSimpleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isLocalHost, isShowOpen, type BrowserLinkTarget, type BrowserShow } from "../../shared/browser";
import type { Conversation } from "../../shared/types";
import type { ArtifactsState } from "../components/artifacts/use-artifacts";
import { browserCommand, updateBrowserPreferences } from "../components/browser/browser-commands";
import { openInDefaultBrowser, type OpenExternalLink } from "../components/browser/external-link-context";
import { isBrowserChord } from "../components/browser/panel-shortcut";
import { addPickedElementToChat } from "../components/browser/picked-element-draft";
import { getChatSlotPanel, setChatSlotPanel } from "../components/chat/chat-right-panel-store";
import { IconButton } from "../components/primitives";
import { isMacPlatform } from "../lib/platform";
import { sidePanelInUse } from "../lib/unsaved-text";
import { t } from "../lib/i18n";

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
        <DialogTitle>{t("Where should links open?")}</DialogTitle>
        <DialogDescription>
          {url}
          <br />
          {t("Your answer is kept for every link in a chat. {key}-click always opens the default browser.", { key: isMacPlatform() ? "⌘" : "Ctrl" })}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={() => onAnswer("browser")}>{t("Default browser")}</Button>
        <Button onClick={() => onAnswer("pane")}>{t("Built-in browser")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

const NONE: ReadonlyMap<string, BrowserShow> = new Map();

const toFront = ({ conversationId, tabId }: BrowserShow): void => {
  if (tabId) void browserCommand(conversationId, { type: "select-tab", tabId });
};

/** Puts the browser in the chat's side panel with the page a member opened;
 *  Back returns the panel it takes the place of. False when the User is in the
 *  middle of something in that panel: it stays (the User, 2026-12-30). */
const showMembersPage = (page: BrowserShow, onScreen: boolean): boolean => {
  const shown = getChatSlotPanel(page.conversationId);
  // Up already, it keeps the page the User reads in front.
  if (shown?.kind === "browser") return true;
  if (onScreen && shown && sidePanelInUse()) return false;
  setChatSlotPanel(page.conversationId, { kind: "browser" });
  toFront(page);
  return true;
};

/** Brings the browser up in the chats members open pages in, also those of the
 *  time the app had no window or their machine was out of reach. Returns the
 *  page of the chat on screen the User was not shown, while there is one. */
const useMembersPages = (activeId: string | undefined, open: boolean): BrowserShow | undefined => {
  const [waiting, setWaiting] = useState(NONE);
  const now = useRef({ activeId, waiting });
  now.current = { activeId, waiting };

  const settle = useCallback((conversationId: string): void => {
    void window.consensus.browserShown(conversationId);
    setWaiting((pages) => pages.has(conversationId) ? new Map([...pages].filter(([id]) => id !== conversationId)) : pages);
  }, []);

  useEffect(() => {
    const show = (page: BrowserShow): void => {
      if (showMembersPage(page, page.conversationId === now.current.activeId)) settle(page.conversationId);
      else setWaiting((pages) => new Map([...pages, [page.conversationId, page]]));
    };
    const stop = window.consensus.onBrowserEvent((event) => {
      if (event.type === "show") show(event);
      if (event.type !== "tabs") return;
      const page = now.current.waiting.get(event.state.conversationId);
      // Closed before the User saw it.
      if (page && !isShowOpen(page, event.state.tabs)) settle(page.conversationId);
    });
    void window.consensus.browserShows().then((pages) => pages.forEach(show));
    return stop;
  }, [settle]);

  const page = activeId ? waiting.get(activeId) : undefined;
  useEffect(() => {
    if (open && page) settle(page.conversationId);
  }, [open, page, settle]);
  return open ? undefined : page;
};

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
  const unseen = useMembersPages(activeChat?.id, open);
  const [asked, setAsked] = useState<{ conversationId: string; url: string }>();

  const toggle = (): void => {
    if (!activeChat) return;
    if (open) {
      artifacts.closePanel();
      return;
    }
    artifacts.openBrowser();
    if (unseen) toFront(unseen);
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
      if (event.failed) toast.error(t("{file} was not saved on {machine}: the download failed", { file: event.name, machine: event.machine }));
      else toast(t("{file} was saved in Downloads on {machine}", { file: event.name, machine: event.machine }));
    }
    if (event.type === "shortcut" && event.shortcut === "toggle-panel" && event.conversationId === latest.current.conversationId) latest.current.toggle();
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
      <span className="chat-side-panel-toggle">
        <IconButton
          label={t("Browser")}
          icon={GlobeSimpleIcon}
          data-testid="browser-toggle"
          pressed={open}
          onClick={toggle}
          tooltip={`${t("Browser")} (${isMacPlatform() ? "⇧⌘B" : "Ctrl+Shift+B"})`}
        />
        {unseen && <span className="chat-side-panel-dot" data-testid="browser-dot" aria-hidden />}
      </span>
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
