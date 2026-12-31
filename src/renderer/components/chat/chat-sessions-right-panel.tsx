import { useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { t, useLocale } from "@/renderer/lib/i18n";
import { useMessagesLiveProgress } from "../../app/progress-store";
import { chatSubagentProvidersOf } from "../../../shared/subagentProviders";

import type { DockedAccord } from "../../../shared/accordProgress";
import { memberAccessModeLabel } from "../../../shared/chatAccessModes";
import { memberAsItRunsNow } from "../../../shared/forkToNewChat";
import { memberSessionMessages } from "../../../shared/mainSession";
import { MEMBER_DEFAULT_EFFORT_LABEL, memberInCodexPlan } from "../../../shared/memberEffectiveRuntime";
import { SESSIONS_REMOVED_MEMBER_DETAIL, sessionsMemberDetail, sessionsMemberStatus, sessionsOwnRequestWaitLabel, sessionsTaskDurationMs, type SessionsMemberRow } from "../../../shared/mainSessionView";
import { sessionsActivityRow } from "../../../shared/sessionsActivity";
import { memberLiveKey } from "../../../shared/taskLive";
import type { ArtifactSummary, ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation } from "../../../shared/types";
import { AccordLinesContext } from "./chat-accord-closed-line";
import { ChatAccordPanel } from "./chat-accord-panel";
import { chatAppToolApprovals } from "./chat-app-tool-data";
import { ChatAppToolApprovalList } from "./chat-app-tool-approvals";
import { ChatAwaitingDockSlot } from "./chat-awaiting-dock";
import { useMemberSessionCards } from "./chat-member-session-cards";
import type { ChatAgentDetail } from "./chat-agent-row";
import { ChatMembersPanel } from "./chat-members-panel";
import { ChatMemberSessionPanel, type ChatMemberSendRequest } from "./chat-member-session-panel";
import { chatRoleLabel, participantProviderLabel } from "./chat-mention-directory";
import { ChatBackgroundTasksContext, type ChatParticipantRosterStatus } from "./chat-roster-status";
import { isWaitingReply, waitingMessages, waitingRequests } from "../../../shared/waitingMessages";
import { orderTimelineBottom, withoutRemovedMessages } from "../../../shared/timelineBottom";
import { isChatMessageHiddenInSessions } from "./chat-thread-data";
import { chatWaitingLines, composerSendNow } from "./chat-waiting-message";
import { queuedRowsOf, useQueuedRows } from "./chat-queue";
import type { ChatRightPanelState } from "./use-chat-right-panel";
import type { ChatSessionsView } from "./use-chat-sessions-view";
import type { ChatSideFilesState } from "./use-chat-side-files";
import { useMachineList } from "./use-cli-start-defaults";
import { useMemberModelSummary, type MemberModelSummary } from "./use-member-model-summary";
import { effortText } from "./use-model-effort-choices";
import { WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import type { SidePullRequestsState } from "../side-panel/use-side-pull-requests";
import { ChatTaskPanel } from "../tasks/chat-task-panel";
import { useChatPanelTasks } from "../tasks/use-chat-panel-tasks";

import { panelMessageProps, type ChatPanelMessageContext } from "./chat-panel-message-props";

export { panelMessageProps, type ChatPanelMessageContext };

/** "Load older" in a member's session: a page of the chat may hold nothing
 *  of this member, so pages are loaded until one adds a message of it or the
 *  chat's start is reached, a few at most. */
const MEMBER_OLDER_PAGES_MAX = 6;
const NO_RUN_IDS: readonly string[] = [];
const NO_MESSAGES: readonly ChatMessage[] = [];
const NO_APPROVALS: readonly ChatAppToolApproval[] = [];

export function useLoadOlderUntilMember(count: number, hasOlder: boolean, loading: boolean, load: () => void): () => void {
  const run = useRef<{ from: number; pages: number } | undefined>();
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const current = run.current;
    if (!current || loading) return;
    if (count > current.from || !hasOlder || current.pages >= MEMBER_OLDER_PAGES_MAX) {
      run.current = undefined;
      return;
    }
    current.pages += 1;
    loadRef.current();
  }, [count, hasOlder, loading]);
  return useCallback(() => {
    run.current = { from: count, pages: 1 };
    loadRef.current();
  }, [count]);
}

/** The sessions view's right panel: the members list (the chat's tasks on
 *  top), one member's session, an Accord or one task. */
export function ChatSessionsRightPanel(props: {
  rightPanel: ChatRightPanelState;
  /** What the panel showed before; none where it has nowhere to go. */
  onBack?: () => void;
  sessions: ChatSessionsView;
  /** The Accords listed with the members (listedAccordsOf), the newest first. */
  listedAccords: DockedAccord[];
  onOpenAccord: (launchId: string) => void;
  /** The chat has too few for an Accord: the Agents list, opened from the
   *  Accord button, says so above its Add. */
  accordNeedsAgent?: boolean;
  conversation: Conversation;
  participants: ChatParticipant[];
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  runIdsByParticipantId: ReadonlyMap<string, readonly string[]>;
  messageContext: ChatPanelMessageContext;
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  onLoadOlderMessages: () => void;
  onSendToMember: (request: ChatMemberSendRequest) => Promise<boolean>;
  onStopRuns?: (runIds: readonly string[]) => void;
  /** The User's Stop of a member waiting on its own requests in a task: the
   *  task ends as she stopped it, on the device that wrote it. */
  onStopWaitingTask?: (participantId: string) => void;
  /** Members whose Stop of such a task is on its way. */
  stoppingWaits?: ReadonlySet<string>;
  /** A member's … actions (Restart, Fork to new chat, Remove from chat) in
   *  its session's header. */
  renderMemberSettings?: (participantId: string) => ReactNode;
  /** Its controls under its session's composer. */
  renderMemberChip?: (participantId: string) => ReactNode;
  /** Shared chat artifacts shown inside the unified side panel. */
  artifacts?: {
    items: readonly ArtifactSummary[];
    loading?: boolean;
    onOpenArtifact: (artifactId: string) => void;
    onCreateArtifact: () => void;
  };
  /** Whole-chat attached files & images kept on the conversation view. */
  files?: ChatSideFilesState;
  /** Latest reply with recorded file changes across the whole chat. */
  latestChangesMessage?: ChatMessage;
  /** Pull requests linked to this chat or its local branch. */
  pullRequests?: SidePullRequestsState;
  /** Scrolls the main timeline to a message (for main-session background tasks). */
  onFocusMainMessage?: (messageId: string) => void;
  /** Closes the side panel while invalidating any in-flight file preview open. */
  onCloseSidePanel?: () => void;
}): JSX.Element | null {
  const { rightPanel, sessions, conversation, messageContext } = props;
  const settings = messageContext.settings;
  const accordLines = useContext(AccordLinesContext);
  const backgroundTasks = useContext(ChatBackgroundTasksContext);
  const panel = rightPanel.panel;
  const memberId = panel?.kind === "member" ? panel.participantId : undefined;
  const participant = memberId ? props.participants.find((candidate) => candidate.id === memberId) : undefined;
  const former = memberId && !participant ? sessions.formerRows.find((row) => row.member.id === memberId) : undefined;
  const sessionMessages = useMemo(
    () => memberId
      ? memberSessionMessages(conversation.messages, memberId, sessions.index).filter((message) => !isChatMessageHiddenInSessions(conversation, message) && !isWaitingReply(message))
      : NO_MESSAGES,
    [conversation.messages, memberId, sessions.index]
  );
  const orderedMessages = useMemo(
    () => withoutRemovedMessages(orderTimelineBottom(sessionMessages, (message) => message, (message) => message.createdAt, conversation.messages, memberId),
      (message) => message, conversation.messages),
    [conversation.messages, memberId, sessionMessages]
  );
  // Its cards here as on the main timeline: waiting ones pinned above its
  // composer, answered ones in its replies (chat-member-session-cards.ts).
  const storedApprovals = memberId ? conversation.metadata.pendingAppToolApprovals : undefined;
  const approvals = useMemo(() => (storedApprovals ? chatAppToolApprovals(conversation) : NO_APPROVALS), [storedApprovals]);
  const cards = useMemberSessionCards({ memberId, messages: orderedMessages, approvals, hides: sessions.hidesApproval });
  const messages = useMemo(
    () => (cards.pinnedIds.size > 0 ? orderedMessages.filter((message) => !cards.pinnedIds.has(message.id)) : orderedMessages),
    [cards.pinnedIds, orderedMessages]
  );
  // What it has not taken yet of her messages: its queue at the bottom of its session.
  const queued = useQueuedRows(useMemo(() => queuedRowsOf(sessionMessages, conversation.messages, memberId), [conversation.messages, memberId, sessionMessages]));
  // Its own session: what can be done for it alone, naming nobody.
  const waiting = useMemo(() => memberId
    ? chatWaitingLines(new Map([...waitingMessages(conversation.messages, memberId), ...waitingRequests(conversation.messages, memberId)].map(([id, one]) => [id, [one]])),
      () => undefined, () => "")
    : undefined, [conversation.messages, memberId]);
  const ownCount = useMemo(() => orderedMessages.filter((message) => message.participantId === memberId).length, [orderedMessages, memberId]);
  const loadOlder = useLoadOlderUntilMember(ownCount, props.hasOlderMessages, props.olderMessagesLoading, props.onLoadOlderMessages);
  const messagePropsForPanel = useCallback(
    (message: ChatMessage) => {
      const item = panelMessageProps(messageContext, message);
      const replyCards = cards.byMessageId.get(message.id);
      return replyCards ? { ...item, replyCards } : item;
    },
    [cards.byMessageId, messageContext]
  );
  const renderCard = useCallback((approval: ChatAppToolApproval) => (
    <ChatAppToolApprovalList
      approvals={[approval]}
      participants={props.participants}
      savedParticipants={settings.chatParticipantConfigs}
      cliProviderHosts={settings.cliProviderHosts}
      roles={settings.chatRoleConfigs}
      submittingIds={messageContext.submittingApprovalIds}
      onRespond={messageContext.onRespondToAppToolApproval}
    />
  ), [messageContext.onRespondToAppToolApproval, messageContext.submittingApprovalIds, props.participants, settings]);
  const sendNow = useMemo(
    () => (memberId ? composerSendNow(conversation.messages, memberId, messageContext.onSendNow) : undefined),
    [conversation.messages, memberId, messageContext.onSendNow]
  );
  const sessionMember = useMemo(
    () => {
      if (!memberId) return undefined;
      if (participant) return { id: participant.id, kind: participant.kind, hostLabel: participant.hostLabel };
      return { id: memberId, ...(former?.member.kind ? { kind: former.member.kind } : {}) };
    },
    [former?.member.kind, memberId, participant]
  );
  const memberDetail = (member: ChatParticipant): ChatAgentDetail => (model: MemberModelSummary): string => {
    const mainSession = props.participants.find((candidate) => candidate.id === conversation.metadata.mainSessionParticipantId);
    const running = memberAsItRunsNow(member, mainSession);
    const effort = memberInCodexPlan(running) ? undefined : model.effort;
    const mode = memberAccessModeLabel(running.kind, running.agentMode, running.permissions);
    return sessionsMemberDetail({
      provider: participantProviderLabel(member.kind, member.hostLabel),
      model: model.model,
      // What its CLI runs at: Codex's Plan mode takes Codex's own effort.
      effort: effort ? effortText(effort) : memberInCodexPlan(running) || model.supportsEffort ? t(MEMBER_DEFAULT_EFFORT_LABEL) : undefined,
      mode: mode && t(mode),
      roleLabel: chatRoleLabel(settings.chatRoleConfigs, member),
      roleConfigId: member.roleConfigId
    }, ", ");
  };
  const runningReplyMessageIds = useMemo(() => {
    if ((panel?.kind !== "members" && panel?.kind !== "task") || !sessions.activity?.runningReply) return [];
    const ids: string[] = [];
    for (const msg of sessions.activity.runningReply.values()) ids.push(msg.id);
    return ids;
  }, [panel?.kind, sessions.activity?.runningReply]);
  const panelLiveProgressById = useMessagesLiveProgress(runningReplyMessageIds);
  // What a running member does now: the newest step of the reply it works
  // on (the first started, never one queued behind it).
  const currentStep = (participantId: string): string | undefined => {
    const message = sessions.activity.runningReply.get(participantId);
    if (!message) return undefined;
    const live = messageContext.liveProgressById.get(message.id) ?? panelLiveProgressById.get(message.id);
    const events = live?.activityEvents?.length ? live.activityEvents : message.metadata?.activityEvents;
    const newest = events?.[events.length - 1];
    return (newest ? sessionsActivityRow(newest).text : live?.activity)?.trim() || undefined;
  };
  const taskResult = (participantId: string): string | undefined => {
    const task = sessions.tasksByMember.get(participantId);
    return task ? sessions.taskEntriesByMessageId.get(task.messageId)?.find((entry) => entry.item.targetParticipantId === participantId)?.line : undefined;
  };
  const taskDurationMs = (row: { task?: SessionsMemberRow["task"] }): number | undefined =>
    row.task ? sessionsTaskDurationMs(row.task.item, sessions.messagesById) : undefined;
  const chatTasks = useChatPanelTasks({
    conversation, enabled: panel?.kind === "members" || panel?.kind === "task", participants: props.participants,
    statusById: props.participantStatusById, waitingSince: sessions.waitingSince, currentStep,
    liveRunIds: sessions.liveRunIds, activity: sessions.activity, backgroundTasks
  });
  if (panel?.kind === "task") {
    return (
      <ChatTaskPanel
        key={panel.taskId}
        taskId={panel.taskId}
        board={chatTasks.board}
        live={chatTasks.lives.get(panel.taskId)}
        memberLive={(participantId) => chatTasks.lives.get(memberLiveKey(panel.taskId, participantId))}
        conversation={conversation}
        participants={props.participants}
        messageContext={messageContext}
        onBack={props.onBack}
        onClose={rightPanel.close}
        onOpenMember={rightPanel.openMember}
        onOpenOnBoard={() => void window.consensus.openTasksBoard({ project: conversation.repoPath ?? "", taskId: panel.taskId })}
      />
    );
  }
  if (panel?.kind === "accord") {
    return (
      <ChatAccordPanel
        launchId={panel.launchId}
        accord={props.listedAccords.find(({ launchId }) => launchId === panel.launchId) ?? accordLines?.accordOf(panel.launchId)}
        participants={props.participants}
        onBack={props.onBack}
        onClose={rightPanel.close}
      />
    );
  }
  if (panel?.kind === "members") {
    return (
      <ChatMembersPanel
        key={conversation.id}
        conversationId={conversation.id}
        conversation={conversation}
        participants={props.participants}
        mainSessionId={sessions.mainSessionId}
        tasks={chatTasks.board && (chatTasks.tasks.length > 0 || chatTasks.closedTotal > 0)
          ? { tasks: chatTasks.tasks, board: chatTasks.board, closedTotal: chatTasks.closedTotal, lives: chatTasks.lives, onOpenTask: rightPanel.openTask,
            onOpenBoard: () => void window.consensus.openTasksBoard({ project: conversation.repoPath ?? "", chat: conversation.id }),
            memberKind: (participantId: string) => props.participants.find((member) => member.id === participantId)?.kind,
            onOpenMember: rightPanel.openMember }
          : undefined}
        accords={props.listedAccords}
        onOpenAccord={props.onOpenAccord}
        rows={sessions.memberRows}
        subagents={{
          defaults: settings.subagentDefaults,
          thread: chatSubagentProvidersOf(conversation.metadata),
          main: props.participants.find((member) => member.id === conversation.metadata.mainSessionParticipantId),
          ...(panel.addAgent !== undefined ? { add: { key: panel.addAgent, ...(props.accordNeedsAgent ? { forAccord: true } : {}) } } : {})
        }}
        formerRows={sessions.formerRows}
        activity={sessions.activity}
        runIdsByParticipantId={props.runIdsByParticipantId}
        memberTitle={sessions.memberTitle}
        memberDetail={memberDetail}
        taskDurationMs={taskDurationMs}
        waitingSince={sessions.waitingSince}
        currentStep={currentStep}
        taskResult={taskResult}
        onOpenMember={rightPanel.openMember}
        onFocusMainMessage={props.onFocusMainMessage}
        onStopRuns={props.onStopRuns}
        ownRequestWaits={sessions.ownRequestWaits}
        onStopWaitingTask={props.onStopWaitingTask}
        stoppingWaits={props.stoppingWaits}
        latestChangesMessage={props.latestChangesMessage}
        pullRequests={props.pullRequests}
        artifacts={props.artifacts}
        files={props.files ? { conversationId: conversation.id, items: props.files.items, listError: props.files.listError } : undefined}
        onBack={props.onBack}
        onClose={props.onCloseSidePanel ?? rightPanel.close}
      />
    );
  }
  if (!memberId || (!participant && !former && !props.hasOlderMessages)) {
    return null;
  }
  const task = sessions.tasksByMember.get(memberId)?.item;
  const status = former
    ? former.status
    : sessionsMemberStatus(props.participantStatusById.get(memberId), task, sessions.activity.finishedAt.get(memberId), sessions.waitingForUser.has(memberId),
      sessions.ownRequestWaits.has(memberId));
  const ownWait = participant && status === "waiting" ? sessions.ownRequestWaits.get(memberId) : undefined;
  // Whom its task waits for is said when that is why it waits: a card of its
  // for the User (or its roster's pending) says "Waiting for you" first.
  const waitsForUser = sessions.waitingForUser.has(memberId) || props.participantStatusById.get(memberId) === "pending";
  const sessionPanel = (detail: string): JSX.Element => (
    <ChatMemberSessionPanel
      key={memberId}
      member={sessionMember!}
      title={sessions.memberTitle(memberId)}
      detail={detail}
      readOnly={!participant}
      settings={participant ? props.renderMemberSettings?.(participant.id) : undefined}
      chip={participant ? props.renderMemberChip?.(participant.id) : undefined}
      focus={panel?.kind === "member" ? panel.focus : undefined}
      restoreAnchor={panel?.kind === "member" ? panel.restoreAnchor : undefined}
      mainSessionId={sessions.mainSessionId}
      status={status}
      runIds={props.runIdsByParticipantId.get(memberId) ?? NO_RUN_IDS}
      messages={messages}
      cards={cards.unplaced}
      renderCard={renderCard}
      dock={(
        <ChatAwaitingDockSlot
          items={cards.awaiting}
          messages={conversation.messages}
          conversationId={conversation.id}
          participants={props.participants}
          settings={settings}
          submittingApprovalIds={messageContext.submittingApprovalIds}
          submittingChoiceIds={messageContext.submittingChoiceIds}
          onRespondToAppToolApproval={messageContext.onRespondToAppToolApproval}
          onRespondToChoice={messageContext.onRespondToChoice}
        />
      )}
      messageProps={messagePropsForPanel}
      appSettings={settings}
      conversationId={conversation.id}
      repoPath={conversation.repoPath}
      busy={messageContext.busy}
      hasOlderMessages={props.hasOlderMessages}
      olderMessagesLoading={props.olderMessagesLoading}
      onLoadOlderMessages={loadOlder}
      onSend={props.onSendToMember}
      onStopRuns={props.onStopRuns}
      {...(ownWait && props.onStopWaitingTask && !props.stoppingWaits?.has(memberId)
        ? { onStopWaiting: () => props.onStopWaitingTask?.(memberId) } : {})}
      {...(ownWait && (props.stoppingWaits?.has(memberId) || !waitsForUser)
        ? { statusLabel: props.stoppingWaits?.has(memberId) ? WAITING_TASK_STOPPING_LABEL : sessionsOwnRequestWaitLabel(ownWait) } : {})}
      waiting={waiting}
      sendNow={sendNow}
      queued={queued}
      onBack={props.onBack}
      onClose={rightPanel.close}
    />
  );
  // One element for a member and for one just removed: its open session
  // stays mounted (where she reads, its unfolded tasks) as it leaves.
  return (
    <MemberSessionDetail key={memberId} member={participant} kind={participant?.kind ?? former?.member.kind ?? "claude-code"} detail={memberDetail}>
      {sessionPanel}
    </MemberSessionDetail>
  );
}

/** A member's CLI, model, effort (or "Default effort" when unset), effective
 *  access mode, and non-generic role, as its row's card says them, worked out
 *  once for its session's header (its title's hover card and hidden heading). */
function MemberSessionDetail(props: {
  member: ChatParticipant | undefined;
  /** Its CLI, read for a removed member too, as hooks are always called. */
  kind: ChatParticipant["kind"];
  detail: (member: ChatParticipant) => ChatAgentDetail;
  children: (detail: string) => JSX.Element;
}): JSX.Element {
  useLocale();
  const machines = useMachineList();
  const model = useMemberModelSummary(props.member ?? { kind: props.kind }, machines);
  return props.children(props.member ? props.detail(props.member)(model) : t(SESSIONS_REMOVED_MEMBER_DETAIL));
}
