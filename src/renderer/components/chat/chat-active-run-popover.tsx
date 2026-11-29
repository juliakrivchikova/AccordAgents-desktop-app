import { XIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type React from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { IconButton } from "../primitives";
import type { ChatParticipant } from "../../../shared/types";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import { RosterStatusIndicator, type ChatParticipantRosterStatus } from "./chat-roster-status";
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
          status={props.status}
          runningRemotely={props.participant.remoteExecution === "remote"}
          participantId={props.participant.id}
          statusLabel={props.statusLabel}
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
            aria-label={`${activeRunLabel}. Show running members.`}
          >
            <Spinner size={13} />
            <span>{activeRunLabel}</span>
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
          <span className="chat-popover-section-title">Running members</span>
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
