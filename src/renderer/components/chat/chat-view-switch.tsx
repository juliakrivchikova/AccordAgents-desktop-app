import { createContext, useContext, useState, type ReactNode } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton, SidePanelIcon } from "../primitives";
import type { ChatViewMode } from "../../../shared/types";
import type { ChatModelAccessAction } from "./chat-model-access-picker";
import { ChatMemberActionItems } from "./chat-member-model-access";
import { ChatBackgroundTasksContext } from "./chat-roster-status";
import { useRestartingMembers } from "../../app/progress-store";

export function chatMembersButtonLabel(runningCount: number): string {
  return runningCount > 0 ? t("Side panel ({count} running)", { count: runningCount }) : t("Side panel");
}

/** The main session's … actions (Restart, Fork to new chat), made for the
 *  title's menu: `close` closes it, `backgroundTaskCount` is the main
 *  session's background work (a restart stops it). */
export type MainSessionActions = (participantId: string, close: () => void, backgroundTaskCount: number) => ChatModelAccessAction[];

/** What the open chat puts into the header: its view and, in the sessions
 *  view, the toggle of its side panel. */
export interface ChatViewHeaderState {
  view: ChatViewMode;
  /** The sessions view: the main session and its … actions, which the
   *  title's menu lists. */
  mainSession?: { id: string; actions: MainSessionActions };
  members?: {
    runningCount: number;
    /** An Accord is open: a dot on the toggle. */
    accordOpen?: boolean;
    open: boolean;
    onToggle: () => void;
  };
}

export const ChatViewHeaderContext = createContext<ChatViewHeaderState | undefined>(undefined);

/** Header controls only the classic view has (the roster's popover): the
 *  sessions view keeps its members in its one side panel. */
export function ChatClassicOnly(props: { children: ReactNode }): JSX.Element | null {
  const state = useContext(ChatViewHeaderContext);
  return state?.view === "sessions" ? null : <>{props.children}</>;
}

/** Rendered among the header's actions; the chat view the header sits in
 *  provides its state, so outside a chat it shows nothing. The sessions view
 *  (like Claude's desktop app) has an icon that opens and closes its side
 *  panel; the classic view, kept for chats made before the main session, has
 *  nothing here (the User, 2026-11-29: no view switch). */
export function ChatViewHeaderControls(): JSX.Element | null {
  useLocale();
  const state = useContext(ChatViewHeaderContext);
  if (!state) {
    return null;
  }
  if (state.view === "sessions" && state.members) {
    const { members } = state;
    const label = chatMembersButtonLabel(members.runningCount);
    return (
      <div className="chat-view-header-controls is-sessions">
        <span className="chat-side-panel-toggle">
          <IconButton
            icon={SidePanelIcon}
            iconWeight={members.open ? "fill" : "regular"}
            label={label}
            tooltip={label}
            pressed={members.open}
            data-testid="chat-members-button"
            data-running-count={members.runningCount}
            onClick={members.onToggle}
          />
          {members.runningCount > 0 && <span className="chat-side-panel-badge" data-testid="chat-side-panel-badge" aria-hidden>{members.runningCount}</span>}
          {members.runningCount === 0 && members.accordOpen && <span className="chat-side-panel-dot" data-testid="chat-side-panel-dot" aria-hidden />}
        </span>
      </div>
    );
  }
  return null;
}

/** The chevron beside the chat's title in the sessions view: its menu holds
 *  the main session's … actions (Restart, Fork to new chat). */
export function ChatViewTitleMenu(): JSX.Element | null {
  useLocale();
  const state = useContext(ChatViewHeaderContext);
  const [open, setOpen] = useState(false);
  const backgroundTasks = useContext(ChatBackgroundTasksContext);
  if (!state || state.view !== "sessions" || !state.mainSession) {
    return null;
  }
  const mainTasks = state.mainSession ? (backgroundTasks.get(state.mainSession.id) ?? []).length : 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton size="xs" icon={CaretDownIcon} label={t("Chat menu")} tooltip={t("Chat menu")} data-testid="chat-title-menu" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="chat-title-menu" data-testid="chat-title-menu-content">
        <ChatTitleMenuContent state={state} onPicked={() => setOpen(false)} mainSessionBackgroundTasks={mainTasks} />
      </PopoverContent>
    </Popover>
  );
}

/** What the title's menu holds: the main session's … actions (Restart, Fork
 *  to new chat), with no label: the sessions view names no main session
 *  (docs/main-session.md). */
export function ChatTitleMenuContent(props: { state: ChatViewHeaderState; onPicked: () => void; mainSessionBackgroundTasks: number }): JSX.Element | null {
  useLocale();
  useRestartingMembers();
  const main = props.state.mainSession;
  const mainActions = main ? main.actions(main.id, props.onPicked, props.mainSessionBackgroundTasks) : [];
  if (mainActions.length === 0) {
    return null;
  }
  return (
    <div data-testid="chat-title-menu-main-session">
      <ChatMemberActionItems actions={mainActions} />
    </div>
  );
}
