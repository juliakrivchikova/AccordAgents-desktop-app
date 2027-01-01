import { useCallback, useMemo, useRef } from "react";
import { draftKey, isEmptyDraftText, threadDraftKey, useStoredDraft } from "../../app/composer-draft-store";
import type { ChatThreadSummary } from "./chat-thread-data";
import { activeRunSummaryForConversation } from "../../../shared/chatActiveRuns";
import { usedApprovalInTimeline } from "../../../shared/usedCardView";
import { sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel } from "../../../shared/mainSessionView";
import { openPaper } from "../artifacts/open-paper";
import { useTaskChatFocus } from "../tasks/use-task-chat-opens";
import { buildChatTimelineRows, chatAppToolApprovals, chatContinuedMentionRequestIds, chatContextUsageByParticipant, chatInferredParticipantRequestBatchesByTrigger, chatMentionDirectory, chatParticipants, chatSessionsByParticipant, chatThinkingRows, chatThreadSummaryMap, chatTopLevelMessages, latestNonMessageProgress, liveMessageProgressById } from "./chat-conversation-data";
import { chatAwaitingItems, chatPinnedRowIds } from "../../../shared/awaitingItems";
import { mainTimelineCardHolders } from "../../../shared/memberSessionCards";
import { useChatCompactionRightOf } from "./chat-compaction-right";
import { newestDraftNotes } from "../../../shared/artifactNoteCard";
import { artifactNoteProgressById } from "../../../shared/artifactNoteProgress";
import { useDockedAccord } from "./use-accord-progress";
import { ARTIFACT_NOTE_MESSAGE_SOURCE } from "../../../shared/artifacts";
import { useChatSidePanel } from "./chat-side-panel";
import { useChatPanelBack } from "./use-chat-panel-back";

import { useChatConversationViewport } from "./use-chat-conversation-viewport";
import { useChatActivityDisclosure } from "./use-chat-activity-disclosure";
import { useChatLocalFileOpen } from "./use-chat-local-file-open";
import { useSubmittingIdSet } from "./use-submitting-id-set";
import { useWaitingTaskStops, WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import { useStableChatMessageActions } from "./use-stable-chat-message-actions";
import { useChatPromptSuggestions } from "./use-chat-prompt-suggestions";
import { useChatRightPanel } from "./use-chat-right-panel";
import { useChatSideFiles } from "./use-chat-side-files";
import { useSideLatestChanges } from "../side-panel/use-side-latest-changes";
import { useSidePullRequests } from "../side-panel/use-side-pull-requests";
import { useChatSessionsChrome, useChatSessionsView } from "./use-chat-sessions-view";
import { useChatWorkHeld } from "./use-chat-work-held";
import { chatViewFor } from "../../../shared/mainSession";
import { hasReplyBeingWritten } from "../../../shared/waitingMessages";
import { useStableJsonValue, useStableMap, useStableSessionsViewNames } from "./chat-sessions-links";
import { composerSendNow } from "./chat-waiting-message";
import { queuedRowsOf, queueEditStates, useQueuedRows } from "./chat-queue";
import { useRepoInfo } from "./composer-context";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import type { AgentRunProgress } from "../../../shared/types";
import { conversationRelevantRunIds } from "../../app/conversation-helpers";
import { useChatThinkingRows } from "../../app/progress-store";
import { useReplyCardPlacement } from "./chat-reply-cards";
import { usePictureViewer } from "../files/use-picture-viewer";

const NO_CLOSED_ACCORDS: readonly string[] = [];
const NO_THREADS = new Map<string, ChatThreadSummary>();
const NO_RUN_IDS: ReadonlySet<string> = new Set();
const NO_LIVE_PROGRESS = new Map<string, AgentRunProgress>();

/** Everything the chat view works out from its props: the data its timeline,
 *  composer and right side read, and the hooks that keep their state. */
export function useChatViewModel(props: ChatConversationViewProps) {
  const participantStatusById = useStableMap(props.participantStatusById);
  const rawParticipants = useMemo(
    () => chatParticipants(props.conversation),
    [props.conversation.metadata.participants]
  );
  const participants = useStableJsonValue(rawParticipants, JSON.stringify(rawParticipants));
  const promptSuggestions = useChatPromptSuggestions(props.conversation.id, participants);
  const rawPendingApprovals = useMemo(
    () => chatAppToolApprovals(props.conversation).filter((approval) => approval.status === "pending"),
    [props.conversation.metadata.pendingAppToolApprovals]
  );
  const pendingAppToolApprovals = useStableJsonValue(rawPendingApprovals, JSON.stringify(rawPendingApprovals));
  const rawResolvedTimelineApprovals = useMemo(
    () => chatAppToolApprovals(props.conversation).filter(usedApprovalInTimeline),
    [props.conversation.metadata.pendingAppToolApprovals]
  );
  const resolvedTimelineApprovals = useStableJsonValue(
    rawResolvedTimelineApprovals,
    JSON.stringify(rawResolvedTimelineApprovals)
  );
  const rawActiveRunSummary = useMemo(() => activeRunSummaryForConversation(props.conversation), [
    props.conversation.metadata,
    props.conversation.messages
  ]);
  const activeRunSummary = useStableJsonValue(
    rawActiveRunSummary,
    JSON.stringify([
      rawActiveRunSummary.runIds,
      rawActiveRunSummary.participantIds,
      [...rawActiveRunSummary.runIdsByParticipantId]
    ])
  );
  const participantsById = useMemo(() => new Map(participants.map((participant) => [participant.id, participant])), [participants]);
  const activeRunParticipantRows = useMemo(() => activeRunSummary.participantIds.flatMap((participantId) => {
    const participant = participantsById.get(participantId);
    const status = participantStatusById.get(participantId);
    const runIds = activeRunSummary.runIdsByParticipantId.get(participantId) ?? [];
    return participant && status && status !== "idle" && runIds.length > 0 ? [{ participant, runIds, status }] : [];
  }), [
    activeRunSummary,
    participantsById,
    participantStatusById
  ]);
  // Members whose turn is over, waiting on their own requests in a task: no
  // run, yet Stop all ends their tasks and each has its own Stop.
  const rawOwnRequestWaits = useMemo(() => sessionsMembersWaitingOnOwnRequests(props.conversation.messages), [props.conversation.messages]);
  const ownRequestWaits = useStableJsonValue(rawOwnRequestWaits, JSON.stringify([...rawOwnRequestWaits]));
  const waitingStops = useWaitingTaskStops(props.conversation.id, ownRequestWaits, props.onChatViewError);
  const waitingTaskRows = useMemo(() => [...ownRequestWaits].flatMap(([participantId, wait]) => {
    const participant = participantsById.get(participantId);
    const stopping = waitingStops.stopping.has(participantId);
    return participant && !activeRunSummary.runIdsByParticipantId.get(participantId)?.length
      ? [{ participant, runIds: [] as string[], status: "pending" as const, statusLabel: stopping ? WAITING_TASK_STOPPING_LABEL : sessionsOwnRequestWaitLabel(wait), stopping }] : [];
  }), [activeRunSummary, participantsById, ownRequestWaits, waitingStops.stopping]);
  // Their state in words wherever it is said (its messages' and the roster's
  // status): the wait, not "Idle".
  const rawMemberWaitLabels = useMemo(
    () => new Map(waitingTaskRows.map((row) => [row.participant.id, row.statusLabel] as const)),
    [waitingTaskRows]
  );
  const memberWaitLabels = useStableMap(rawMemberWaitLabels);
  const view = chatViewFor(props.conversation.metadata);
  // The sessions view (docs/main-session.md): the main timeline holds the User
  // and the main session; each other member's session is in the right panel.
  const sessions = useChatSessionsView({
    conversation: props.conversation,
    view,
    participants,
    participantStatusById: participantStatusById,
    liveRunIds: activeRunSummary.runIds
  });
  // Work all held by her cards waits for her, not works (the User,
  // 2026-12-03): Send keeps its arrow and the running pill says so; a held
  // member's reply, its thinking row and its row in the pill say it waits,
  // still (ChatMembersWaitingForUserContext).
  const held = useChatWorkHeld(props.conversation, sessions?.waitingSince, activeRunSummary);
  const working = props.isRunning && !held.all;
  const sessionsMainMessages = sessions?.mainMessages;
  // The branch is this computer's checkout: not shown for a main session that
  // runs on a machine, whose copy it is not.
  const mainSession = sessions ? participants.find((participant) => participant.id === sessions.mainSessionId) : undefined;
  const mainSessionLocal = Boolean(sessions) && !mainSession?.homeMachineId && !mainSession?.cloudRun;
  const [repo, setRepo] = useRepoInfo(mainSessionLocal ? props.conversation.repoPath : undefined);
  const topLevelMessages = useMemo(
    () => sessionsMainMessages ?? chatTopLevelMessages(props.conversation),
    [props.conversation.messages, sessionsMainMessages]
  );
  const threadSummaries = useMemo(
    () => (sessionsMainMessages ? NO_THREADS : chatThreadSummaryMap(props.conversation)),
    [props.conversation.messages, sessionsMainMessages !== undefined]
  );
  const inferredParticipantRequestsByTrigger = useMemo(() => chatInferredParticipantRequestBatchesByTrigger(props.conversation), [props.conversation.messages]);
  const continuedMentionRequestIds = useMemo(() => chatContinuedMentionRequestIds(props.conversation), [props.conversation.messages]);
  const rawContextUsage = useMemo(
    () => chatContextUsageByParticipant(props.conversation),
    [props.conversation.metadata.agentContextUsageByParticipant]
  );
  const contextUsageByParticipant = useStableJsonValue(rawContextUsage, JSON.stringify([...rawContextUsage]));
  const rawSessionsByParticipant = useMemo(
    () => chatSessionsByParticipant(props.conversation),
    [props.conversation.metadata.participantSessions]
  );
  const sessionsByParticipant = useStableJsonValue(rawSessionsByParticipant, JSON.stringify([...rawSessionsByParticipant]));
  const compactionRight = useChatCompactionRightOf(props.settings.newChatDefaults, props.conversation.metadata.pendingAppToolApprovals, participants);
  const mentionDirectory = useMemo(
    () => chatMentionDirectory(participants, props.settings.chatRoleConfigs, sessionsByParticipant, contextUsageByParticipant, compactionRight),
    [participants, props.settings.chatRoleConfigs, sessionsByParticipant, contextUsageByParticipant, compactionRight]
  );
  const artifacts = props.artifacts;
  // Each artifact note's drafts and signatures as they stood when it was
  // written, read from the notes loaded for this chat. Worked out again only
  // when the notes themselves change, not on every update of a running turn.
  const artifactNotes = props.conversation.messages.filter(
    (message) => message.role === "system" && message.metadata?.appMessageSource === ARTIFACT_NOTE_MESSAGE_SOURCE
  );
  const artifactNotesKey = artifactNotes.map((note) => `${note.id}:${note.content.length}`).join("\n");
  const artifactNotesRef = useRef(artifactNotes);
  artifactNotesRef.current = artifactNotes;
  const artifactNoteProgress = useMemo(() => {
    const byId = artifacts.context.byId;
    return artifactNoteProgressById(artifactNotesRef.current, (artifactId) => {
      const summary = byId.get(artifactId);
      return summary ? { signers: summary.approval.requiredSigners.length, drafters: summary.requiredDraftCount || undefined } : undefined;
    });
  }, [artifactNotesKey, artifacts.context.byId]);
  const newestDrafts = useMemo(() => newestDraftNotes(artifactNotesRef.current), [artifactNotesKey]);
  const { docked: dockedAccord, listed: listedAccords, accordLines } = useDockedAccord(props.conversation.messages, artifactNotesKey, participants, artifacts.loading ? undefined : artifacts.artifacts,
    props.conversation.metadata.accordClosedLaunchIds ?? NO_CLOSED_ACCORDS, sessions?.waitingSince);
  const rightPanel = useChatRightPanel(props.conversation.id);
  const { selectedThreadRootId, selectThread: setSelectedThreadRootId } = rightPanel;
  // A thread's unsent draft, kept across chat switches and app restarts.
  const threadTextKey = (rootId: string): string => draftKey("text", threadDraftKey(props.conversation.id, rootId));
  const [selectedThreadDraft, setSelectedThreadDraft] = useStoredDraft<string>(
    selectedThreadRootId ? threadTextKey(selectedThreadRootId) : undefined, "", isEmptyDraftText
  );
  const approvalSubmission = useSubmittingIdSet();
  const choiceSubmission = useSubmittingIdSet();
  const activityDisclosure = useChatActivityDisclosure(props.conversation.id);
  const chatMessageActions = useStableChatMessageActions({
    onApproveMentions: props.onApproveMentions,
    onRejectMentions: props.onRejectMentions,
    onRespondToChoice: props.onRespondToChoice,
    onToggleReaction: props.onToggleReaction,
    onCompactParticipant: props.onCompactParticipant,
    onStopRun: props.onStopRun,
    onSendNow: props.onSendNow,
    onDismissTurnFinishedNote: props.onDismissTurnFinishedNote,
    runChoiceWithSubmittingId: choiceSubmission.runWithSubmittingId
  });
  // Read when used, after the viewport below exists.
  const viewportRootRef = useRef<React.RefObject<HTMLDivElement> | undefined>(undefined);
  const chatRoot = useCallback((): HTMLElement | null => viewportRootRef.current?.current ?? null, []);
  const panelBack = useChatPanelBack({ conversationId: props.conversation.id, inSessions: Boolean(sessions), root: chatRoot, rightPanel, artifacts });
  const sidePanel = useChatSidePanel({ artifacts });
  const pictureViewer = usePictureViewer(props.conversation.id);
  const localFileOpen = useChatLocalFileOpen({
    conversationId: props.conversation.id,
    repoFileOpenAction: props.settings.repoFileOpenAction,
    openInPanel: sidePanel.openInPanel,
    beginFileAttachmentOpen: sidePanel.attachmentContext.beginFileAttachmentOpen,
    openFileAttachmentInPanel: sidePanel.attachmentContext.openFileAttachment,
    pictures: pictureViewer
  });
  const attachmentPanelContext = useMemo(() => ({
    ...sidePanel.attachmentContext,
    defaultFileOpenAction: props.settings.repoFileOpenAction ?? null,
    requestOpenAttachment: localFileOpen.requestOpenAttachment
  }), [localFileOpen.requestOpenAttachment, props.settings.repoFileOpenAction, sidePanel.attachmentContext]);
  const rawRelevantRunIds = useMemo(
    () => conversationRelevantRunIds(props.conversation),
    [props.conversation.metadata, props.conversation.messages]
  );
  const relevantRunIds = useStableJsonValue(rawRelevantRunIds, [...rawRelevantRunIds].sort().join("\0"));
  const explicitProgress = props.progress && props.progress.length > 0 ? props.progress : undefined;
  const latestProgress = explicitProgress ? explicitProgress[explicitProgress.length - 1] : undefined;
  // The latest step of work going on: of a live run, not one that waits for her card.
  const latestComposerProgress = useMemo(
    () => explicitProgress
      ? latestNonMessageProgress(explicitProgress, (item) => !held.liveRuns.has(item.runId) ||
        held.members.has(item.agentProgress?.participantId ?? held.liveRuns.get(item.runId) ?? ""))
      : undefined,
    [held.liveRuns, held.members, explicitProgress]
  );
  // A reply being written shows its own progress (hasReplyBeingWritten).
  const hasPendingParticipantMessage = useMemo(() => hasReplyBeingWritten(props.conversation.messages), [props.conversation.messages]);
  const sessionsMainId = sessions?.mainSessionId;
  const storeThinkingRows = useChatThinkingRows(explicitProgress ? NO_RUN_IDS : relevantRunIds, sessionsMainId);
  const thinkingRows = useMemo(
    () => explicitProgress
      ? chatThinkingRows(explicitProgress).filter((row) => !sessionsMainId || !row.participantId || row.participantId === sessionsMainId)
      : storeThinkingRows,
    [explicitProgress, sessionsMainId, storeThinkingRows]
  );
  const liveProgressById = useMemo(
    () => (explicitProgress ? liveMessageProgressById(explicitProgress) : NO_LIVE_PROGRESS),
    [explicitProgress]
  );
  const thinkingSignature = useMemo(
    () => thinkingRows.map((row) => `${row.key}:${row.activity ?? ""}:${row.activityEvents?.length ?? 0}:${row.updatedAt}`).join("|"),
    [thinkingRows]
  );
  const latestMessage = topLevelMessages[topLevelMessages.length - 1];
  const selectedThreadRoot = selectedThreadRootId
    ? topLevelMessages.find((message) => message.id === selectedThreadRootId)
    : undefined;
  const loadingRestoredThread = Boolean(!sessions && selectedThreadRootId && !selectedThreadRoot && props.hasOlderMessages);
  const selectedThreadSummary = selectedThreadRoot ? threadSummaries.get(selectedThreadRoot.id) : undefined;
  const panel = rightPanel.panel;
  const sessionsPanelOpen = Boolean(sessions) && (
    panel?.kind === "members" || panel?.kind === "accord" || panel?.kind === "task" ||
    (panel?.kind === "member" && (participantsById.has(panel.participantId) || sessions?.isFormerMember(panel.participantId) === true || props.hasOlderMessages))
  );
  const sidePanelActive = Boolean(sessions) && (sessionsPanelOpen || artifacts.panelOpen);
  const sideFiles = useChatSideFiles(props.conversation.id, props.conversation.messages, sidePanelActive);
  const sideLatestChanges = useSideLatestChanges(props.conversation.id, props.conversation.messages, sidePanelActive);
  const sidePullRequests = useSidePullRequests({
    conversationId: props.conversation.id,
    enabled: Boolean(sessions && panel?.kind === "members"),
    activeRunIds: activeRunSummary.runIds,
    messages: props.conversation.messages,
    repoPath: props.conversation.repoPath,
    mainSessionLocal,
    currentBranch: repo ? (repo.currentBranch ?? "") : undefined
  });
  const hasThread = Boolean(selectedThreadRoot) || loadingRestoredThread || sessionsPanelOpen;
  // Every pending card is pinned above the composer (chatAwaitingItems):
  // none stands in the timeline, under its message or at its end.
  const awaitingItems = useMemo(
    () => chatAwaitingItems(props.conversation.messages, pendingAppToolApprovals, artifacts.artifacts),
    [pendingAppToolApprovals, props.conversation.messages, artifacts.artifacts]
  );
  const pinnedRowIds = useMemo(() => chatPinnedRowIds(awaitingItems, sessions?.cardMessageIds), [awaitingItems, sessions?.cardMessageIds]);
  const timelineMessages = useMemo(
    () => (pinnedRowIds.size > 0 ? topLevelMessages.filter((message) => !pinnedRowIds.has(message.id)) : topLevelMessages),
    [pinnedRowIds, topLevelMessages]
  );
  // Her messages no member has taken yet: her queue at the bottom of the timeline.
  const queuedRows = useQueuedRows(useMemo(() => queuedRowsOf(timelineMessages, props.conversation.messages), [props.conversation.messages, timelineMessages]));
  const rawQueueEdits = useMemo(() => queueEditStates(props.conversation.messages), [props.conversation.messages]);
  const queueEdits = useStableJsonValue(rawQueueEdits, JSON.stringify(rawQueueEdits));
  const timelineApprovals = useMemo(
    () => (sessions ? resolvedTimelineApprovals.filter((approval) => !sessions.hidesApproval(approval)) : resolvedTimelineApprovals),
    [resolvedTimelineApprovals, sessions]
  );
  // An answered card stands inside the reply whose turn asked it
  // (shared/replyCards.ts); a member's, in the sessions view, inside its reply
  // in its session and as a row of its own here (mainTimelineCardHolders).
  const placementMessages = useMemo(() => mainTimelineCardHolders(timelineMessages, sessionsMainId), [sessionsMainId, timelineMessages]);
  const replyCards = useReplyCardPlacement(placementMessages, timelineApprovals);
  const chatTimelineRows = useMemo(() => buildChatTimelineRows({
    hasOlderMessages: props.hasOlderMessages,
    olderMessagesLoading: props.olderMessagesLoading,
    isRunning: props.isRunning,
    loadedMessages: props.conversation.messages,
    topLevelMessages: timelineMessages,
    resolvedApprovals: replyCards.unplaced,
    thinkingRows
  }), [props.conversation.messages, props.hasOlderMessages, props.isRunning, props.olderMessagesLoading, replyCards.unplaced, thinkingRows, timelineMessages]);
  const sessionsChrome = useChatSessionsChrome({
    sessions,
    view,
    rightPanel,
    participantsById,
    artifactsOpen: artifacts.panelOpen,
    closeArtifacts: artifacts.closePanel,
    leaveArtifacts: artifacts.leavePanel,
    accordOpen: Boolean(dockedAccord),
    hasOlderMessages: props.hasOlderMessages
  });
  // Accord needs one more agent (accordLaunch): the side panel opens on its
  // Agents list with Add open, in the place of any file or artifact there.
  const openAgentsToAdd = useCallback((): void => {
    artifacts.leavePanel();
    rightPanel.openAgentsToAdd();
  }, [artifacts.leavePanel, rightPanel.openAgentsToAdd]);
  // The names the app's own words use in the sessions view, the same object
  // while no name changes (rows that read them are not drawn again per token).
  const sessionsNames = useStableSessionsViewNames(sessionsChrome.links);
  // The main session's … actions go into the chat title's menu.
  const mainSessionActions = props.mainSessionActions;
  const headerState = useMemo(() => sessions && mainSessionActions
    ? { ...sessionsChrome.header, mainSession: { id: sessions.mainSessionId, actions: mainSessionActions } }
    : sessionsChrome.header, [mainSessionActions, sessions, sessionsChrome.header]);
  const rawMainSendNow = useMemo(
    () => (sessions ? composerSendNow(props.conversation.messages, sessions.mainSessionId, props.onSendNow) : undefined),
    [sessions, props.conversation.messages, props.onSendNow]
  );
  const mainSendNowRunId = rawMainSendNow?.runId;
  const mainSendNowWaiting = rawMainSendNow?.waiting ?? false;
  const mainSendNow = useMemo(
    () =>
      mainSendNowRunId && props.onSendNow
        ? {
            runId: mainSendNowRunId,
            waiting: mainSendNowWaiting,
            onSendNow: () => props.onSendNow?.(mainSendNowRunId)
          }
        : undefined,
    [mainSendNowRunId, mainSendNowWaiting, props.onSendNow]
  );
  const viewport = useChatConversationViewport({
    conversationId: props.conversation.id,
    messages: props.conversation.messages,
    topLevelMessages,
    threadSummaries,
    selectedThreadRootId,
    setSelectedThreadRootId,
    chatTimelineRows,
    hasOlderMessages: props.hasOlderMessages,
    olderMessagesLoading: props.olderMessagesLoading,
    isRunning: props.isRunning,
    pendingApprovalCount: pendingAppToolApprovals.length,
    latestMessage,
    latestProgress,
    relevantRunIds: explicitProgress ? undefined : relevantRunIds,
    thinkingSignature,
    messageFocusRequest: props.messageFocusRequest,
    openOutsideTimeline: sessionsChrome.openOutsideTimeline,
    livesOutsideTimeline: sessionsChrome.livesOutsideTimeline,
    onLoadOlderMessages: props.onLoadOlderMessages,
    onLoadMessagePageForMessage: props.onLoadMessagePageForMessage
  });
  const openChatCard = useTaskChatFocus(props.conversation, { approval: viewport.focusApproval, member: rightPanel.openMember, paper: artifacts.openArtifact, askedPaper: (paper) => void openPaper(artifacts.context, paper) });
  viewportRootRef.current = viewport.viewRef;

  return {
    participantStatusById, participants, promptSuggestions, activeRunSummary, activeRunParticipantRows, waitingStops,
    waitingTaskRows, memberWaitLabels, view, sessions, held, working,
    repo, setRepo, topLevelMessages, threadSummaries, inferredParticipantRequestsByTrigger, continuedMentionRequestIds,
    contextUsageByParticipant, sessionsByParticipant, compactionRight, mentionDirectory, artifacts, artifactNoteProgress, newestDrafts,
    dockedAccord, listedAccords, accordLines, rightPanel, selectedThreadRootId, setSelectedThreadRootId,
    threadTextKey, selectedThreadDraft, setSelectedThreadDraft, approvalSubmission, choiceSubmission, activityDisclosure,
    chatMessageActions, chatRoot, panelBack, sidePanel, pictureViewer, localFileOpen, attachmentPanelContext, latestComposerProgress, hasPendingParticipantMessage,
    relevantRunIds, liveProgressById, selectedThreadRoot, loadingRestoredThread, selectedThreadSummary, panel, sessionsPanelOpen,
    sideFiles, sideLatestChanges, sidePullRequests, hasThread, awaitingItems, chatTimelineRows, replyCardsByMessageId: replyCards.byMessageId, sessionsChrome, openAgentsToAdd,
    sessionsNames, headerState, mainSendNow, queuedRows, queueEdits, viewport, openChatCard
  };
}

export type ChatViewModel = ReturnType<typeof useChatViewModel>;
