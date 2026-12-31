import { XIcon } from "@phosphor-icons/react";

import type { DockedAccord } from "../../../shared/accordProgress";
import {
  SESSIONS_REMOVED_MEMBER_DETAIL, sessionsOwnRequestWaitLabel, type SessionsMemberActivity, type SessionsMemberRow, type SessionsMemberTask, type SessionsOwnRequestWait
} from "../../../shared/mainSessionView";
import { addableSubagentProviders } from "../../../shared/subagentProviders";
import type { ArtifactSummary, ChatMessage, ChatParticipant, ChatSubagentProviders, Conversation, SubagentProviderEntry } from "../../../shared/types";
import { IconButton, PanelBackButton } from "../primitives";
import { t, useLocale } from "@/renderer/lib/i18n";
import { SideBackgroundTasksSection } from "../side-panel/side-background-tasks-section";
import { SideChangesSection } from "../side-panel/side-changes-section";
import { SideMcpSection } from "../side-panel/side-mcp-section";
import { SidePullRequestsSection } from "../side-panel/side-pull-requests-section";
import type { SidePullRequestsState } from "../side-panel/use-side-pull-requests";
import { ChatTasksSection, type ChatTasksSectionProps } from "../tasks/chat-tasks-section";
import {
  useAgentsFold, useArtifactsArchivedFold, useArtifactsFold, useBackgroundFold, useChangesFold,
  useFilesFold, useHistoryFold, useMcpFold, usePullRequestsFold, useTasksFold
} from "../tasks/side-panel-folds";
import { ChatAccordRow } from "./chat-accord-dock";
import { ChatAgentRow, type ChatAgentDetail } from "./chat-agent-row";
import { ChatProviderMark, ChatProviderMarkSlot } from "./chat-member-mark";
import { ChatSideArtifactsSection } from "../side-panel/chat-side-artifacts-section";
import { ChatSideFilesSection } from "../side-panel/chat-side-files-section";
import { ChatSubagentsSection, type SubagentAddRequest, type SubagentMainSession } from "./chat-subagents-section";
import { subagentPanelProviders, subagentReadiness } from "./subagent-panel";
import { useSubagentProvidersActions } from "./subagent-providers-context";
import type { ChatSideFileItem } from "./use-chat-side-files";
import type { SessionsFormerRow } from "./use-chat-sessions-view";
import { useMachineList } from "./use-cli-start-defaults";
import { WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";

export interface ChatMembersPanelProps {
  conversationId?: string;
  conversation?: Pick<Conversation, "metadata">;
  participants?: readonly ChatParticipant[];
  mainSessionId?: string;
  /** The chat's tasks, on top; its Agents fold under them. */
  tasks?: ChatTasksSectionProps;
  /** The chat's Accords listed with its members (listedAccordsOf), first: a row each, which opens it. */
  accords?: readonly DockedAccord[];
  onOpenAccord?: (launchId: string) => void;
  rows: { current: readonly SessionsMemberRow[]; previous: readonly SessionsMemberRow[] };
  /** The CLIs the main session gives tasks to: every one ready here on Settings'
   *  model and effort (defaults), with the chat's own changes (thread). */
  subagents?: { defaults?: readonly SubagentProviderEntry[]; thread?: ChatSubagentProviders; main?: SubagentMainSession; add?: SubagentAddRequest };
  /** Members no longer in the chat, whose sessions stay readable. */
  formerRows?: readonly SessionsFormerRow[];
  activity: SessionsMemberActivity;
  runIdsByParticipantId: ReadonlyMap<string, readonly string[]>;
  /** A member's title: the task it is named by. */
  memberTitle: (participantId: string) => string;
  /** The line under a member's title in its hover card (CLI, model, effort, role). */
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
  onFocusMainMessage?: (messageId: string) => void;
  onStopRuns?: (runIds: readonly string[]) => void;
  /** Members whose task waits on requests they made, and its Stop. */
  ownRequestWaits?: ReadonlyMap<string, SessionsOwnRequestWait>;
  onStopWaitingTask?: (participantId: string) => void;
  /** Members whose Stop of such a task is on its way: "Stopping…", no Stop. */
  stoppingWaits?: ReadonlySet<string>;
  /** Latest reply with recorded file changes across the whole chat. */
  latestChangesMessage?: ChatMessage;
  /** Pull requests linked in this chat, its tasks, or its unambiguous local branch. */
  pullRequests?: SidePullRequestsState;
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
  /** What the panel showed before the list; none when the list came first. */
  onBack?: () => void;
  onClose: () => void;
}

/** The sessions view's right panel (the User, 2026-11-22; Accord v2, Variant A):
 *  no title, only Back and Close; then Accord, Tasks, Agents (delegated sessions, never
 *  the main session itself, Stop on hover, History folded inside), Changes,
 *  Pull requests, Background tasks, Artifacts, Attachments, and MCP servers. */
export function ChatMembersPanel(props: ChatMembersPanelProps): JSX.Element {
  useLocale();
  const machines = useMachineList();
  const former = props.formerRows ?? [];
  const participants = props.participants ?? [];
  const actions = useSubagentProvidersActions();
  const layers = { defaults: props.subagents?.defaults, thread: props.subagents?.thread };
  const { ready, needsSignIn, checking } = subagentReadiness({
    agents: actions?.agents ?? [], providers: actions?.providers ?? [], hosts: actions?.hosts ?? [], main: props.subagents?.main, ...layers, machines
  });
  const list = { ready, ...layers, cloudRun: Boolean(props.subagents?.main?.cloudRun) };
  const providers = subagentPanelProviders({ ...list, needsSignIn }, props.rows.current);
  const chatId = props.conversationId ?? "";
  const hasTasks = Boolean(props.tasks);
  const tasksFold = useTasksFold(chatId);
  const agentsFold = useAgentsFold(chatId, hasTasks);
  const historyFold = useHistoryFold(chatId);
  const changesFold = useChangesFold(chatId);
  const prsFold = usePullRequestsFold(chatId);
  const backgroundFold = useBackgroundFold(chatId);
  const artifactsFold = useArtifactsFold(chatId);
  const artifactsArchivedFold = useArtifactsArchivedFold(chatId);
  const filesFold = useFilesFold(chatId);
  const mcpFold = useMcpFold(chatId);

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
          ...(props.onStopRuns && status === "running" && runIds.length > 0 ? { stop: () => props.onStopRuns?.(runIds) } : {}),
          ...(ownWait && props.onStopWaitingTask && !stoppingWait ? { stop: () => props.onStopWaitingTask?.(participant.id) } : {}),
          onOpen: () => props.onOpenMember(participant.id)
        }}
      />
    );
  };

  const historyCount = props.rows.previous.length + former.length;
  const historyContent = historyCount > 0 ? (
    <>
      {props.rows.previous.length > 0 && (
        <div data-testid="chat-members-previous">
          <div className="chat-subagents-glabel">{t("Earlier")}</div>
          <ul className="chat-agent-list">{props.rows.previous.map(renderRow)}</ul>
        </div>
      )}
      {former.length > 0 && (
        <div data-testid="chat-members-removed">
          <div className="chat-subagents-glabel">{t("Removed from this thread")}</div>
          <ul className="chat-agent-list">
            {former.map((row) => (
              <ChatAgentRow
                key={row.member.id}
                machines={machines}
                fixedDetail={t(SESSIONS_REMOVED_MEMBER_DETAIL)}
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
    </>
  ) : null;

  return (
    <section className="chat-thread-panel chat-members-panel" aria-label={t("Side panel")} data-testid="chat-members-panel">
      <header className="thread-panel-head chat-thread-head chat-members-head" data-titlebar>
        <div><PanelBackButton onBack={props.onBack} /></div>
        <div className="thread-panel-actions">
          <IconButton icon={XIcon} label={t("Close")} tooltip={t("Close")} onClick={props.onClose} />
        </div>
      </header>
      <div className="chat-thread-body chat-members-body" data-testid="chat-members-body">
        {props.accords && props.accords.length > 0 && (
          <div className="chat-side-section">
            {props.accords.map((accord) => (
              <ChatAccordRow key={accord.launchId} launch={accord} plain testId="chat-members-accord" onOpen={() => props.onOpenAccord?.(accord.launchId)} />
            ))}
          </div>
        )}
        {props.tasks && <ChatTasksSection {...props.tasks} fold={tasksFold} />}
        <ChatSubagentsSection
          machines={machines}
          providers={providers}
          addable={addableSubagentProviders(list)}
          checking={checking}
          main={props.subagents?.main}
          add={props.subagents?.add}
          renderRow={renderRow}
          fold={agentsFold}
          {...(historyCount > 0 ? {
            history: { count: historyCount, open: historyFold.open, onToggle: historyFold.toggle, content: historyContent }
          } : {})}
        />
        {props.latestChangesMessage && (
          <SideChangesSection message={props.latestChangesMessage} participants={participants} fold={changesFold} />
        )}
        {props.pullRequests && (
          <SidePullRequestsSection
            result={props.pullRequests.result}
            refreshing={props.pullRequests.refreshing}
            onRefresh={props.pullRequests.refresh}
            fold={prsFold}
          />
        )}
        {participants.length > 0 && (
          <SideBackgroundTasksSection
            participants={participants}
            mainSessionId={props.mainSessionId}
            memberTitle={props.memberTitle}
            onOpenMember={props.onOpenMember}
            onFocusMainMessage={props.onFocusMainMessage}
            fold={backgroundFold}
          />
        )}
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
        {props.conversation && (
          <SideMcpSection conversation={props.conversation} participants={participants} memberTitle={props.memberTitle} fold={mcpFold} />
        )}
      </div>
    </section>
  );
}
