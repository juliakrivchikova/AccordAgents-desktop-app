import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ArchiveIcon, BoxArrowUpIcon, GitForkIcon, PushPinIcon, PushPinSlashIcon, TrashIcon } from "@phosphor-icons/react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from "@/components/ui/context-menu";
import { FORK_TO_NEW_CHAT_DETAIL } from "../../../shared/forkToNewChat";
import type { ConversationSummary } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import type { ChatForkCheck } from "../chat/use-fork-to-new-chat";

export type SidebarRowSection = "pinned" | "recent" | "project" | "archived";

export interface SidebarContextTarget {
  id: string;
  section?: SidebarRowSection;
}

/** Fork of a chat from its row: a new chat whose main session is a copy of
 *  this chat's (the members' Fork to new chat, applied to it). */
export interface SidebarChatFork {
  /** The open chat's check, as it is shown; undefined for any other. */
  known: (conversationId: string) => ChatForkCheck | undefined;
  /** Any other chat's, as saved. */
  read: (conversationId: string) => Promise<ChatForkCheck>;
  fork: (conversationId: string, participantId: string) => void;
}

interface SidebarSessionContextMenuProps {
  targetSummary?: ConversationSummary;
  targetSection?: SidebarRowSection;
  onTargetChange: (target: SidebarContextTarget | undefined) => void;
  onSetPinned?: (id: string, pinned: boolean) => void;
  onArchive?: (id: string) => void;
  onUnarchive?: (id: string) => void;
  onRequestDelete: (summary: ConversationSummary) => void;
  chatFork?: SidebarChatFork;
  children: ReactNode;
}

/** One shared context menu for every chat row in the sidebar. */
export const SidebarSessionContextMenu = ({
  targetSummary,
  targetSection,
  onTargetChange,
  onSetPinned,
  onArchive,
  onUnarchive,
  onRequestDelete,
  chatFork,
  children
}: SidebarSessionContextMenuProps): JSX.Element => {
  useLocale();
  const archived = targetSection === "archived" || targetSummary?.archived === true;
  const pinned = targetSummary?.pinned === true;
  const running = targetSummary?.running === true;

  function handleListContextMenu(event: MouseEvent<HTMLDivElement>): void {
    const rowButton = event.target instanceof Element
      ? event.target.closest<HTMLElement>("button[data-conversation-id]")
      : null;
    const id = rowButton?.dataset.conversationId;
    if (!id) {
      event.stopPropagation();
      return;
    }
    onTargetChange({ id, section: rowButton.dataset.section as SidebarRowSection | undefined });
  }

  return (
    <ContextMenu onOpenChange={(open) => { if (!open) onTargetChange(undefined); }}>
      <ContextMenuTrigger asChild>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-col gap-1 pt-1" onContextMenu={handleListContextMenu}>
            {children}
          </div>
        </div>
      </ContextMenuTrigger>
      {targetSummary && (
        <ContextMenuContent>
          {!archived && onSetPinned && (
            <ContextMenuItem onSelect={() => onSetPinned(targetSummary.id, !pinned)} data-testid="session-pin-toggle">
              {pinned ? <PushPinSlashIcon aria-hidden /> : <PushPinIcon aria-hidden />}
              {pinned ? t("Unpin") : t("Pin")}
            </ContextMenuItem>
          )}
          {!archived && chatFork && targetSummary.kind === "chat" && <SidebarForkItem conversationId={targetSummary.id} chatFork={chatFork} />}
          {archived ? (
            <>
              <ContextMenuItem onSelect={() => onUnarchive?.(targetSummary.id)}>
                <BoxArrowUpIcon aria-hidden />
                {t("Unarchive")}
              </ContextMenuItem>
              <ContextMenuItem variant="destructive" disabled={running} onSelect={() => onRequestDelete(targetSummary)}>
                <TrashIcon aria-hidden />
                {t("Delete permanently")}
              </ContextMenuItem>
            </>
          ) : (
            <ContextMenuItem onSelect={() => onArchive?.(targetSummary.id)}>
              <ArchiveIcon aria-hidden />
              {t("Archive")}
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
};

/** The chat's check, read when its menu opens: at once for the open chat. */
function useChatForkCheck(conversationId: string, chatFork: SidebarChatFork): ChatForkCheck | undefined {
  const known = chatFork.known(conversationId);
  const isOpenChat = known !== undefined;
  const [read, setRead] = useState<{ conversationId: string; check: ChatForkCheck }>();
  useEffect(() => {
    if (isOpenChat) return;
    let alive = true;
    void chatFork.read(conversationId).then((check) => { if (alive) setRead({ conversationId, check }); });
    return () => { alive = false; };
  }, [chatFork, conversationId, isOpenChat]);
  return known ?? (read?.conversationId === conversationId ? read.check : undefined);
}

/** Disabled with the reason its members' Fork gives while it cannot be
 *  made, and while it is being checked. */
const SidebarForkItem = ({ conversationId, chatFork }: { conversationId: string; chatFork: SidebarChatFork }): JSX.Element => {
  const check = useChatForkCheck(conversationId, chatFork);
  const participantId = check && !check.reason ? check.participantId : undefined;
  return (
    <ContextMenuItem disabled={!participantId} onSelect={() => { if (participantId) chatFork.fork(conversationId, participantId); }} data-testid="session-fork">
      <GitForkIcon aria-hidden />
      <span className="flex min-w-0 max-w-60 flex-col">
        <span>{t("Fork")}</span>
        <span className="whitespace-normal text-ui-12 leading-snug text-ui-text-3">{t(check?.reason ?? FORK_TO_NEW_CHAT_DETAIL)}</span>
      </span>
    </ContextMenuItem>
  );
};
