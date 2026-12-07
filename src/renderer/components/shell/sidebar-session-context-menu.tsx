import type { MouseEvent, ReactNode } from "react";
import { ArchiveIcon, BoxArrowUpIcon, PushPinIcon, PushPinSlashIcon, TrashIcon } from "@phosphor-icons/react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from "@/components/ui/context-menu";
import type { ConversationSummary } from "../../../shared/types";

export type SidebarRowSection = "pinned" | "recent" | "project" | "archived";

export interface SidebarContextTarget {
  id: string;
  section?: SidebarRowSection;
}

interface SidebarSessionContextMenuProps {
  targetSummary?: ConversationSummary;
  targetSection?: SidebarRowSection;
  onTargetChange: (target: SidebarContextTarget | undefined) => void;
  onSetPinned?: (id: string, pinned: boolean) => void;
  onArchive?: (id: string) => void;
  onUnarchive?: (id: string) => void;
  onRequestDelete: (summary: ConversationSummary) => void;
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
  children
}: SidebarSessionContextMenuProps): JSX.Element => {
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
              {pinned ? "Unpin" : "Pin"}
            </ContextMenuItem>
          )}
          {archived ? (
            <>
              <ContextMenuItem onSelect={() => onUnarchive?.(targetSummary.id)}>
                <BoxArrowUpIcon aria-hidden />
                Unarchive
              </ContextMenuItem>
              <ContextMenuItem variant="destructive" disabled={running} onSelect={() => onRequestDelete(targetSummary)}>
                <TrashIcon aria-hidden />
                Delete permanently
              </ContextMenuItem>
            </>
          ) : (
            <ContextMenuItem onSelect={() => onArchive?.(targetSummary.id)}>
              <ArchiveIcon aria-hidden />
              Archive
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
};
