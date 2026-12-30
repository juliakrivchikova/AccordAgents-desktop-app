import { memo } from "react";
import { BellRingingIcon, ChatCircleIcon } from "@phosphor-icons/react";

import { cn } from "@/lib/utils";
import type { ChatProviderKind } from "../../../shared/types";
import { Spinner } from "@/components/ui/spinner";
import { t, useLocale } from "../../lib/i18n";
import { ChatProviderMark } from "../chat/chat-member-mark";

export interface SidebarSessionRowProps {
  id: string;
  title: string;
  mainSessionKind?: ChatProviderKind;
  archived: boolean;
  pinned: boolean;
  waiting: boolean;
  /** An urgent alert's card in the chat stands open (`urgentAlertOpen`). */
  urgentAlert: boolean;
  relativeTime: string;
  selected: boolean;
  pending: boolean;
  /** Work is shown: a run here, or a member's reply not ended anywhere. */
  working: boolean;
  /** A member's background tasks run (Claude Code `run_in_background`). */
  backgroundWork: boolean;
  unread: boolean;
  /** Where the row is listed, for tests and styles (one chat can be listed
   *  under Pinned, Recents and its project at once). */
  section?: "pinned" | "recent" | "project" | "archived";
  onSelect: (id: string) => void;
}

/** The one mark a chat row shows (the User, 2026-11-15): an urgent alert
 *  standing open, in place of any other (the User, 2026-12-09, variant A of
 *  docs/design/sidebar-urgent-alert), else work in progress, else a
 *  member's question waiting for her, else something new, else none.
 *  Work that is all held up by her cards (a member's question, permission or
 *  plan approval; `waitsForUser`) is a question waiting for her, not work in
 *  progress (the User, 2026-12-03). A member's background tasks show as work
 *  too (the User, 2026-11-30), but after a question or something new: a dev
 *  server or a watcher runs for hours and must not hide them. */
export type SidebarSessionMark = "alert" | "working" | "waiting" | "unread" | "none";

export function sidebarSessionMark(state: { urgentAlert?: boolean; working: boolean; waitingChoice: boolean; unread: boolean; backgroundWork?: boolean }): SidebarSessionMark {
  if (state.urgentAlert) return "alert";
  if (state.working) return "working";
  if (state.waitingChoice) return "waiting";
  if (state.unread) return "unread";
  if (state.backgroundWork) return "working";
  return "none";
}

export const SidebarSessionRow = memo(function SidebarSessionRow({
  id,
  title,
  mainSessionKind,
  archived,
  pinned,
  waiting,
  urgentAlert,
  relativeTime,
  selected,
  pending,
  working,
  backgroundWork,
  unread,
  section,
  onSelect
}: SidebarSessionRowProps): JSX.Element {
  useLocale();
  // A chat being opened shows as selected at once and gets no spinner: one
  // for half a second pushed the title aside on every click (the User,
  // 2026-11-22). The spinner is for work only.
  const mark = sidebarSessionMark({ urgentAlert, working, waitingChoice: waiting, unread, backgroundWork });
  return (
    <button
      type="button"
      onClick={() => onSelect(id)}
      data-selected={selected ? "true" : undefined}
      data-running={mark === "working" ? "true" : undefined}
      data-unread={mark === "unread" ? "true" : undefined}
      data-waiting={mark === "waiting" ? "true" : undefined}
      data-urgent-alert={mark === "alert" ? "true" : undefined}
      data-archived={archived ? "true" : undefined}
      data-pinned={pinned ? "true" : undefined}
      data-section={section}
      data-conversation-id={id}
      data-testid="project-session"
      aria-busy={pending || mark === "working" ? "true" : undefined}
      aria-current={selected ? "page" : undefined}
      className={cn(
        "group flex h-7 w-full min-w-0 items-center gap-1.5 rounded-ui-8 px-2 text-left text-ui-13 text-ui-text",
        "transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-focus-ring",
        selected && "bg-ui-row-active text-ui-select-fg hover:bg-ui-row-active"
      )}
    >
      {/* Its main session's provider, in the icon column: under a project
          it stands below the folder's icon, so the title starts under the
          project's name (the User, 2026-11-26, variant A). One color, the
          open chat's in the provider's own (the User, 2026-11-26). A chat
          without one (a classic chat with its Assistant) has a plain mark.
          The row is named by its title, as before: the mark is decorative. */}
      {mainSessionKind
        ? (
          <span className="flex shrink-0" aria-hidden="true">
            <ChatProviderMark member={{ kind: mainSessionKind }} className={cn("is-mini", !selected && "is-mono")} />
          </span>
        )
        : <ChatCircleIcon className="size-3.5 shrink-0 text-ui-text-3" aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {/* Every mark sits after the title, so none moves it. The bell is the
          alert card's own, in its red. */}
      {mark === "alert" && (
        <span
          className="flex shrink-0 text-ui-danger"
          data-testid="session-urgent-alert-mark"
          role="img"
          aria-label={t("Urgent alert waiting for you")}
          title={t("Urgent alert waiting for you")}
        >
          <BellRingingIcon size={12} aria-hidden />
        </span>
      )}
      {mark === "working" && <Spinner size={12} className="shrink-0" />}
      {mark === "waiting" && (
        <span
          className="size-1.5 shrink-0 rounded-full bg-ui-warning"
          data-testid="session-waiting-mark"
          aria-label={t("Waiting for your answer")}
          title={t("Waiting for your answer")}
        />
      )}
      {mark === "unread" && <span className="size-1.5 shrink-0 rounded-full bg-ui-primary" aria-label={t("New activity")} title={t("New activity")} />}
      {/* The time of the chat's last message stands on every row no mark
          takes the place of (the User, 2026-12-13): before, it showed on
          hover only. A mark takes the place; hovering a marked row shows
          the time beside the mark, as before. */}
      {relativeTime && (
        <span
          className={cn(
            "shrink-0 text-ui-11 tabular-nums text-ui-text-3",
            mark !== "none" && "hidden group-hover:inline group-focus-visible:inline"
          )}
          data-testid="session-time"
        >
          {relativeTime}
        </span>
      )}
    </button>
  );
});
SidebarSessionRow.displayName = "SidebarSessionRow";
