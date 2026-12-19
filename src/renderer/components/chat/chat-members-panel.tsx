import { useState, type ReactNode } from "react";
import { ClockCounterClockwiseIcon, CaretDownIcon, XIcon } from "@phosphor-icons/react";

import type { DockedAccord } from "../../../shared/accordProgress";
import {
  SESSIONS_REMOVED_MEMBER_DETAIL, sessionsOwnRequestWaitLabel, type SessionsMemberActivity, type SessionsMemberRow, type SessionsMemberTask, type SessionsOwnRequestWait
} from "../../../shared/mainSessionView";
import { addableSubagentProviders } from "../../../shared/subagentProviders";
import type { ArtifactSummary, ChatParticipant, ChatSubagentProviders, SubagentProviderEntry } from "../../../shared/types";
import { IconButton } from "../primitives";
import { ChatAccordRow } from "./chat-accord-dock";
import { ChatAgentRow, type ChatAgentDetail } from "./chat-agent-row";
import { ChatProviderMark, ChatProviderMarkSlot } from "./chat-member-mark";
import { ChatSideArtifactsSection } from "./chat-side-artifacts-section";
import { ChatSideFilesSection } from "./chat-side-files-section";
import type { ChatSideFileItem } from "./use-chat-side-files";
import { ChatSubagentsSection, type SubagentAddRequest, type SubagentMainSession } from "./chat-subagents-section";
import { subagentPanelProviders, subagentReadiness } from "./subagent-panel";
import { useSubagentProvidersActions } from "./subagent-providers-context";
import { useMachineList } from "./use-cli-start-defaults";
import { WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import { useAgentsFold, useArtifactsArchivedFold, useArtifactsFold, useFilesFold, useTasksFold } from "../tasks/side-panel-folds";
import { ChatTasksSection, type ChatTasksSectionProps } from "../tasks/chat-tasks-section";
import type { SessionsFormerRow } from "./use-chat-sessions-view";

export interface ChatMembersPanelProps {
  conversationId?: string;
  /** The chat's tasks, on top; its Agents fold under them. Absent when the
   *  chat has none: the panel is as it was. */
  tasks?: ChatTasksSectionProps;
  /** The chat's latest Accord, listed first: a row that opens it. */
  accord?: DockedAccord;
  onOpenAccord?: (launchId: string) => void;
  rows: { current: readonly SessionsMemberRow[]; previous: readonly SessionsMemberRow[] };
  /** The CLIs the main session gives tasks to: every one ready here on
   *  Settings' model and effort (defaults), with the chat's own changes
   *  (thread); add when opened from the Accord button. */
  subagents?: { defaults?: readonly SubagentProviderEntry[]; thread?: ChatSubagentProviders; main?: SubagentMainSession; add?: SubagentAddRequest };
  /** Members no longer in the chat, whose sessions stay readable. */
  formerRows?: readonly SessionsFormerRow[];
  activity: SessionsMemberActivity;
  runIdsByParticipantId: ReadonlyMap<string, readonly string[]>;
  /** A member's title: the task it is named by. */
  memberTitle: (participantId: string) => string;
  /** The line under a member's title in its hover card, from the model and
   *  effort it runs on (its CLI, model, effort, a non-generic role). */
  memberDetail?: (participant: ChatParticipant) => ChatAgentDetail;
  /** How long a member's latest task took, once it ended. */
  taskDurationMs?: (row: { task?: SessionsMemberTask }) => number | undefined;
  /** When each member held up by the User began to wait. */
  waitingSince?: ReadonlyMap<string, string>;
  /** What a running member does now: its newest step. */
  currentStep?: (participantId: string) => string | undefined;
  /** How a member's latest task ended, in one line. */
  taskResult?: (participantId: string) => string | undefined;
  onOpenMember: (participantId: string) => void;
  onStopRuns?: (runIds: readonly string[]) => void;
  /** Members whose task waits on requests they made, and its Stop. */
  ownRequestWaits?: ReadonlyMap<string, SessionsOwnRequestWait>;
  onStopWaitingTask?: (participantId: string) => void;
  /** Members whose Stop of such a task is on its way: "Stopping…", no Stop. */
  stoppingWaits?: ReadonlySet<string>;
  /** Shared chat artifacts listed directly in the unified side panel. */
  artifacts?: {
    items: readonly ArtifactSummary[];
    loading?: boolean;
    onOpenArtifact: (artifactId: string) => void;
    onCreateArtifact: () => void;
  };
  /** Attached files and images for this chat (hidden when empty and no load error). */
  files?: {
    conversationId: string;
    items: readonly ChatSideFileItem[];
    listError?: boolean;
  };
  onClose: () => void;
}

/** The sessions view's right panel, as T3 Code's side panel (the User,
 *  2026-11-22): no title, only its close button; the chat's latest Accord;
 *  then "Agents · N running", the sessions the main session delegated (never
 *  the main session itself, whose settings are its composer's controls), one
 *  line each, Stop on a row's hover and no Stop all; those that worked and
 *  ended folded under "Previous agents", those no longer in the chat under
 *  "Removed", read-only. Nothing is said when there are none. */
export function ChatMembersPanel(props: ChatMembersPanelProps): JSX.Element {
  const machines = useMachineList();
  const former = props.formerRows ?? [];
  const actions = useSubagentProvidersActions();
  const { ready, checking } = subagentReadiness({
    agents: actions?.agents ?? [], providers: actions?.providers ?? [], hosts: actions?.hosts ?? [], main: props.subagents?.main, machines
  });
  const list = { ready, defaults: props.subagents?.defaults, thread: props.subagents?.thread, cloudRun: Boolean(props.subagents?.main?.cloudRun) };
  const providers = subagentPanelProviders(list, props.rows.current);
  const agentsFold = useAgentsFold(props.conversationId ?? "");
  const tasksFold = useTasksFold(props.conversationId ?? "");
  const artifactsFold = useArtifactsFold(props.conversationId ?? "");
  const artifactsArchivedFold = useArtifactsArchivedFold(props.conversationId ?? "");
  const filesFold = useFilesFold(props.conversationId ?? "");
  const renderRow = (row: SessionsMemberRow): JSX.Element => {
    const { participant, status } = row;
    const runIds = props.runIdsByParticipantId.get(participant.id) ?? [];
    const running = props.activity.runningSince.get(participant.id);
    const since = status === "running" ? running ?? row.task?.item.createdAt : undefined;
    // Every row says how long it works or worked (the User, 2026-11-22):
    // waiting, from its turn's start to when it began to wait; ended, its task.
    const waitedAt = status === "waiting" ? props.waitingSince?.get(participant.id) : undefined;
    const workedBeforeWaiting = running && waitedAt ? Date.parse(waitedAt) - Date.parse(running) : NaN;
    const durationMs = status === "running" || status === "idle" ? undefined
      : Number.isFinite(workedBeforeWaiting) && workedBeforeWaiting >= 0 ? workedBeforeWaiting
        : props.taskDurationMs?.(row);
    const step = status === "running" ? props.currentStep?.(participant.id) : undefined;
    const result = status === "done" || status === "failed" ? props.taskResult?.(participant.id) : undefined;
    // Its turn is over, its task waits on requests it made (the User,
    // 2026-11-28): its line says whom for, and Stop ends the task.
    const ownWait = status === "waiting" && runIds.length === 0 ? props.ownRequestWaits?.get(participant.id) : undefined;
    const stoppingWait = Boolean(ownWait) && props.stoppingWaits?.has(participant.id) === true;
    return (
      <ChatAgentRow
        key={participant.id}
        participant={participant}
        machines={machines}
        detail={props.memberDetail?.(participant)}
        row={{
          id: participant.id,
          status,
          mark: <ChatProviderMark member={participant} />,
          title: props.memberTitle(participant.id),
          ...(since ? { since } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(step ? { step } : {}),
          ...(result ? { result } : {}),
          ...(ownWait ? { statusLabel: stoppingWait ? WAITING_TASK_STOPPING_LABEL : sessionsOwnRequestWaitLabel(ownWait) } : row.statusLabel ? { statusLabel: row.statusLabel } : {}),
          // Stop only while it runs (the User, 2026-11-22): one waiting for
          // her answer is stopped from its session, or by her answer.
          ...(props.onStopRuns && status === "running" && runIds.length > 0 ? { stop: () => props.onStopRuns?.(runIds) } : {}),
          ...(ownWait && props.onStopWaitingTask && !stoppingWait ? { stop: () => props.onStopWaitingTask?.(participant.id) } : {}),
          onOpen: () => props.onOpenMember(participant.id)
        }}
      />
    );
  };
  return (
    <section className="chat-thread-panel chat-members-panel" aria-label="Side panel" data-testid="chat-members-panel">
      <header className="thread-panel-head chat-thread-head chat-members-head" data-titlebar>
        <div />
        <div className="thread-panel-actions">
          <IconButton icon={XIcon} label="Close" tooltip="Close" onClick={props.onClose} />
        </div>
      </header>
      <div className="chat-thread-body chat-members-body" data-testid="chat-members-body">
        {props.accord && props.onOpenAccord && (
          <div className="chat-side-section">
            <ChatAccordRow launch={props.accord} testId="chat-members-accord" onOpen={() => props.onOpenAccord?.(props.accord!.launchId)} />
          </div>
        )}
        {props.tasks && <ChatTasksSection {...props.tasks} fold={tasksFold} />}
        <ChatSubagentsSection machines={machines} providers={providers} addable={addableSubagentProviders(list)} checking={checking}
          main={props.subagents?.main} add={props.subagents?.add} renderRow={renderRow}
          {...(props.tasks && props.subagents?.add === undefined ? { fold: agentsFold } : {})} />
        {/* Sessions that ended and members no longer in the chat, in one quiet group. */}
        <ChatAgentsGroup label="History" testId="chat-members-history" count={props.rows.previous.length + former.length}>
          {props.rows.previous.length > 0 && (
            <div data-testid="chat-members-previous">
              <div className="chat-subagents-glabel">Earlier</div>
              <ul className="chat-agent-list">{props.rows.previous.map(renderRow)}</ul>
            </div>
          )}
          {former.length > 0 && (
            <div data-testid="chat-members-removed">
              <div className="chat-subagents-glabel">Removed from this thread</div>
              <ul className="chat-agent-list">
                {former.map((row) => (
                  <ChatAgentRow
                    key={row.member.id}
                    machines={machines}
                    fixedDetail={SESSIONS_REMOVED_MEMBER_DETAIL}
                    row={{
                      id: row.member.id,
                      status: row.status,
                      mark: row.member.kind ? <ChatProviderMark member={{ kind: row.member.kind }} /> : <ChatProviderMarkSlot />,
                      title: row.title,
                      ...(row.status !== "idle" && props.taskDurationMs?.(row) !== undefined ? { durationMs: props.taskDurationMs(row)! } : {}),
                      onOpen: () => props.onOpenMember(row.member.id)
                    }}
                  />
                ))}
              </ul>
            </div>
          )}
        </ChatAgentsGroup>
        {props.artifacts && (
          <ChatSideArtifactsSection
            artifacts={props.artifacts.items}
            loading={props.artifacts.loading}
            fold={artifactsFold}
            archivedFold={artifactsArchivedFold}
            onOpenArtifact={props.artifacts.onOpenArtifact}
            onCreateArtifact={props.artifacts.onCreateArtifact}
          />
        )}
        {props.files && (
          <ChatSideFilesSection
            conversationId={props.files.conversationId}
            items={props.files.items}
            listError={props.files.listError}
            fold={filesFold}
          />
        )}
      </div>
    </section>
  );
}

/** A folded group of the panel (T3 Code's "Previous agents"): a row with its
 *  name, its count while folded and a chevron. */
function ChatAgentsGroup(props: { label: string; testId: string; count: number; children: ReactNode }): JSX.Element | null {
  const [open, setOpen] = useState(false);
  if (props.count === 0) {
    return null;
  }
  return (
    <div className="chat-side-section" data-testid={props.testId}>
      <button type="button" className="chat-agents-group-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <ClockCounterClockwiseIcon className="chat-agents-group-icon" size={16} aria-hidden="true" />
        <span className="chat-agents-group-label">{props.label}</span>
        {!open && <span className="chat-agents-group-count">{props.count}</span>}
        <CaretDownIcon className={open ? "chat-agents-group-chevron" : "chat-agents-group-chevron is-folded"} size={16} aria-hidden="true" />
      </button>
      {open && props.children}
    </div>
  );
}
