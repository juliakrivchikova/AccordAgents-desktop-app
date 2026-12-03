import { XIcon } from "@phosphor-icons/react";
import { useContext, useState } from "react";
import type React from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { IconButton } from "../primitives";
import { SESSIONS_WORK_STATUS_LABELS } from "../../../shared/mainSessionView";
import type { ChatParticipant } from "../../../shared/types";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import { RosterStatusIndicator, type ChatParticipantRosterStatus } from "./chat-roster-status";
import { ChatMembersWaitingForUserContext } from "./use-chat-work-held";
import { Spinner } from "@/components/ui/spinner";

export interface ChatActiveRunParticipantRow {
  participant: ChatParticipant;
  runIds: string[];
  status: ChatParticipantRosterStatus;
  /** A member with no run waiting on its own requests: whom it waits for. */
  statusLabel?: string;
  /** Its waiting task's Stop is on its way: no Stop again. */
  stopping?: boolean;
}

export function ChatActiveRunRow(props: ChatActiveRunParticipantRow & {
  renderParticipantAvatar: (participant: ChatParticipant) => React.ReactNode;
  participantRoleLabel: (participant: ChatParticipant) => string;
  onSelectParticipant?: (participantId: string) => void;
  onStopParticipantRuns?: (runIds: string[]) => void;
  /** A member with no run, waiting on its own requests in a task. */
  onStopWaiting?: (participantId: string) => void;
}): JSX.Element {
  const participantName = chatParticipantDisplayName(props.participant);
  const waits = props.runIds.length === 0;
  // Its run waits for the User's answer on her card: waiting for her, not running.
  const membersHeld = useContext(ChatMembersWaitingForUserContext);
  const held = !waits && membersHeld.has(props.participant.id);
  const participantRunLabel = waits ? "waiting task" : `${props.runIds.length} active ${props.runIds.length === 1 ? "run" : "runs"}`;
  const stop = waits
    ? props.onStopWaiting && !props.stopping && (() => props.onStopWaiting?.(props.participant.id))
    : props.onStopParticipantRuns && (() => props.onStopParticipantRuns?.(props.runIds));
  const identity = (
    <>
      <span className="composer-active-run-row-name">{participantName}</span>
      <span className="composer-active-run-row-meta">
        <span className="composer-active-run-row-role">{props.participantRoleLabel(props.participant)}</span>
        <RosterStatusIndicator
          status={held ? "pending" : props.status}
          runningRemotely={props.participant.remoteExecution === "remote"}
          participantId={props.participant.id}
          statusLabel={held ? SESSIONS_WORK_STATUS_LABELS.waiting : props.statusLabel}
        />
      </span>
    </>
  );
  return (
    <div className="composer-active-run-row">
      {props.renderParticipantAvatar(props.participant)}
      {props.onSelectParticipant ? (
        <button
          type="button"
          className="composer-active-run-row-main"
          onClick={() => props.onSelectParticipant?.(props.participant.id)}
        >
          {identity}
        </button>
      ) : (
        <span className="composer-active-run-row-main">{identity}</span>
      )}
      {stop && (
        <IconButton
          size="xs"
          tone="danger"
          icon={XIcon}
          label={`Stop ${participantName} ${participantRunLabel}`}
          tooltip={`Stop ${participantName}`}
          data-testid="composer-active-run-row-stop"
          onClick={stop}
        />
      )}
    </div>
  );
}

export function ChatActiveRunPopover(props: {
  activeRunCount: number;
  /** Every member at work waits for the User's answer on her card: the pill
   *  says so with the chat list's mark, not the spinner (the User,
   *  2026-12-03); its Stop still names the runs. */
  waitingForUser?: boolean;
  /** Members with no run waiting on their own requests in a task. */
  waitingTaskCount?: number;
  activeRunParticipantRows: ChatActiveRunParticipantRow[];
  renderParticipantAvatar: (participant: ChatParticipant) => React.ReactNode;
  participantRoleLabel: (participant: ChatParticipant) => string;
  onStopAllRuns: () => void;
  onStopParticipantRuns?: (runIds: string[]) => void;
  onStopWaiting?: (participantId: string) => void;
  onJumpToParticipantLastMessage?: (participantId: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const runs = `${props.activeRunCount} active ${props.activeRunCount === 1 ? "run" : "runs"}`;
  const waiting = props.waitingTaskCount ? `${props.waitingTaskCount} waiting` : undefined;
  const activeRunLabel = props.activeRunCount > 0 && waiting ? `${runs}, ${waiting}` : waiting ?? runs;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="composer-active-run" data-testid="composer-active-run-pill">
        <PopoverTrigger asChild>
          <button
            type="button"
            className="composer-active-run-info"
            title="Show running members"
            aria-label={`${props.waitingForUser ? `${activeRunLabel}, ${SESSIONS_WORK_STATUS_LABELS.waiting.toLowerCase()}` : activeRunLabel}. Show running members.`}
            data-waiting={props.waitingForUser ? "true" : undefined}
          >
            {props.waitingForUser
              ? <span className="size-1.5 shrink-0 rounded-full bg-ui-warning" aria-hidden />
              : <Spinner size={13} />}
            <span>{props.waitingForUser ? [SESSIONS_WORK_STATUS_LABELS.waiting, waiting].filter(Boolean).join(", ") : activeRunLabel}</span>
          </button>
        </PopoverTrigger>
        <IconButton
          size="xs"
          tone="danger"
          icon={XIcon}
          label={`Stop ${activeRunLabel}`}
          tooltip="Stop running members"
          data-testid="composer-active-run-stop"
          onClick={props.onStopAllRuns}
        />
      </div>
      <PopoverContent
        align="start"
        sideOffset={8}
        data-testid="composer-active-run-popover"
        className="composer-active-run-popover w-[min(360px,calc(100vw-32px))] p-2"
      >
        <div className="composer-active-run-popover-head">
          {/* All of the work waits for her: so says its heading, unless a task waiting on another member is listed too. */}
          <span className="chat-popover-section-title">{props.waitingForUser && !props.waitingTaskCount ? SESSIONS_WORK_STATUS_LABELS.waiting : "Running members"}</span>
          <span className="composer-active-run-popover-count">{props.activeRunParticipantRows.length}</span>
        </div>
        <div className="composer-active-run-list">
          {props.activeRunParticipantRows.length > 0 ? (
            props.activeRunParticipantRows.map((row) => (
              <ChatActiveRunRow
                key={row.participant.id}
                {...row}
                renderParticipantAvatar={props.renderParticipantAvatar}
                participantRoleLabel={props.participantRoleLabel}
                onSelectParticipant={props.onJumpToParticipantLastMessage ? (participantId) => {
                  props.onJumpToParticipantLastMessage?.(participantId);
                  setOpen(false);
                } : undefined}
                onStopParticipantRuns={props.onStopParticipantRuns}
                onStopWaiting={props.onStopWaiting}
              />
            ))
          ) : (
            <div className="composer-active-run-empty">No running member details available.</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
