import { useCallback, useMemo, useRef } from "react";
import { draftKey, isEmptyDraftText, threadDraftKey, useStoredDraft } from "../../app/composer-draft-store";
import type { ChatThreadSummary } from "./chat-thread-data";
import { activeRunSummaryForConversation } from "../../../shared/chatActiveRuns";
import { chatUserQuestionSet } from "../../../shared/userQuestions";
import { sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel } from "../../../shared/mainSessionView";
import { useTaskChatFocus } from "../tasks/use-task-chat-opens";
import { buildChatTimelineRows, chatAppToolApprovals, chatApprovalPlacement, chatContinuedMentionRequestIds, chatContextUsageByParticipant, chatInferredParticipantRequestBatchesByTrigger, chatMentionDirectory, chatParticipants, chatSessionsByParticipant, chatThinkingRows, chatThreadSummaryMap, chatTopLevelMessages, latestNonMessageProgress, liveMessageProgressById } from "./chat-conversation-data";
import { useChatCompactionRightOf } from "./chat-compaction-right";
import { artifactNoteProgressById } from "../../../shared/artifactNoteProgress";
import { useDockedAccord } from "./use-accord-progress";
import { ARTIFACT_NOTE_MESSAGE_SOURCE } from "../../../shared/artifacts";
import { useChatSidePanel } from "./chat-side-panel";

import { useChatConversationViewport } from "./use-chat-conversation-viewport";
import { useChatActivityDisclosure } from "./use-chat-activity-disclosure";
import { useChatLocalFileOpen } from "./use-chat-local-file-open";
import { useSubmittingIdSet } from "./use-submitting-id-set";
import { useWaitingTaskStops, WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import { useStableChatMessageActions } from "./use-stable-chat-message-actions";
import { useChatPromptSuggestions } from "./use-chat-prompt-suggestions";
import { useChatRightPanel } from "./use-chat-right-panel";
import { useChatSideFiles } from "./use-chat-side-files";
import { useChatSessionsChrome, useChatSessionsView } from "./use-chat-sessions-view";
import { useChatWorkHeld } from "./use-chat-work-held";
import { chatViewFor } from "../../../shared/mainSession";
import { hasReplyBeingWritten } from "../../../shared/waitingMessages";
import { useStableMap, useStableSessionsViewNames } from "./chat-sessions-links";
import { useRepoInfo } from "./composer-context";
import type { ChatConversationViewProps } from "./chat-conversation-types";

const NO_CLOSED_ACCORDS: readonly string[] = [];
const NO_THREADS = new Map<string, ChatThreadSummary>();

/** Everything the chat view works out from its props: the data its timeline,
 *  composer and right side read, and the hooks that keep their state. */
export function useChatViewModel(props: ChatConversationViewProps) {
  const participantStatusById = useStableMap(props.participantStatusById);
  const participants = useMemo(
    () => chatParticipants(props.conversation),
    [props.conversation.metadata.participants]
  );
  const promptSuggestions = useChatPromptSuggestions(props.conversation.id, participants);
  const pendingAppToolApprovals = chatAppToolApprovals(props.conversation).filter((approval) => approval.status === "pending");
  const resolvedTimelineApprovals = useMemo(
    () =>
      chatAppToolApprovals(props.conversation).filter(
        (approval) =>
          approval.status !== "pending" &&
          (
            approval.toolName === "app_roles_request_change" ||
            approval.toolName === "app_participants_request_change" ||
            approval.toolName === "app_scripts_request_change" ||
            approval.toolName === "app_connector_sign_in" ||
            approval.toolName === "app_chat_request_compaction" ||
            approval.toolName === "codex_auto_review_approval" ||
            approval.toolName === "app_chat_ask_user" ||
            // A Claude Code permission the main session answered: the User
            // sees what it decided for her member. A question card of any
            // CLI keeps its one line, whoever answered it.
            (approval.toolName === "app_tool_permission" && (Boolean(approval.answeredBy) || chatUserQuestionSet(approval.request) !== undefined))
          )
      ),
    [props.conversation.metadata]
  );
  const activeRunSummary = useMemo(() => activeRunSummaryForConversation(props.conversation), [
    props.conversation.metadata,
    props.conversation.messages
  ]);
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
  const ownRequestWaits = useMemo(() => sessionsMembersWaitingOnOwnRequests(props.conversation.messages), [props.conversation.messages]);
  const waitingStops = useWaitingTaskStops(props.conversation.id, ownRequestWaits, props.onChatViewError);
  const waitingTaskRows = useMemo(() => [...ownRequestWaits].flatMap(([participantId, wait]) => {
    const participant = participantsById.get(participantId);
    const stopping = waitingStops.stopping.has(participantId);
    return participant && !activeRunSummary.runIdsByParticipantId.get(participantId)?.length
      ? [{ participant, runIds: [] as string[], status: "pending" as const, statusLabel: stopping ? WAITING_TASK_STOPPING_LABEL : sessionsOwnRequestWaitLabel(wait), stopping }] : [];
  }), [activeRunSummary, participantsById, ownRequestWaits, waitingStops.stopping]);
  // Their state in words wherever it is said (its messages' and the roster's
  // status): the wait, not "Idle".
  const memberWaitLabels = useMemo(() => new Map(waitingTaskRows.map((row) => [row.participant.id, row.statusLabel] as const)), [waitingTaskRows]);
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
  const contextUsageByParticipant = useMemo(() => chatContextUsageByParticipant(props.conversation), [props.conversation.metadata]);
  const sessionsByParticipant = useMemo(() => chatSessionsByParticipant(props.conversation), [props.conversation.metadata]);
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
  const { docked: dockedAccord, latest: latestAccord, accordLines } = useDockedAccord(props.conversation.messages, artifactNotesKey, participants,
    props.conversation.metadata.accordClosedLaunchIds ?? NO_CLOSED_ACCORDS);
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
  const sidePanel = useChatSidePanel({ artifacts, root: chatRoot, selectThread: setSelectedThreadRootId });
  const localFileOpen = useChatLocalFileOpen({
    conversationId: props.conversation.id,
    repoFileOpenAction: props.settings.repoFileOpenAction,
    openInPanel: sidePanel.openInPanel,
    beginFileAttachmentOpen: sidePanel.attachmentContext.beginFileAttachmentOpen,
    openFileAttachmentInPanel: sidePanel.attachmentContext.openFileAttachment,
    openImageAttachmentInPanel: sidePanel.attachmentContext.openAttachment
  });
  const attachmentPanelContext = useMemo(() => ({
    ...sidePanel.attachmentContext,
    defaultFileOpenAction: props.settings.repoFileOpenAction ?? null,
    requestOpenAttachment: localFileOpen.requestOpenAttachment
  }), [localFileOpen.requestOpenAttachment, props.settings.repoFileOpenAction, sidePanel.attachmentContext]);
  const latestProgress = props.progress[props.progress.length - 1];
  // The latest step of work going on: of a live run, not one that waits for her card.
  const latestComposerProgress = useMemo(() => latestNonMessageProgress(props.progress, (item) => !held.liveRuns.has(item.runId) ||
    held.members.has(item.agentProgress?.participantId ?? held.liveRuns.get(item.runId) ?? "")), [held.liveRuns, held.members, props.progress]);
  // A reply being written shows its own progress (hasReplyBeingWritten).
  const hasPendingParticipantMessage = useMemo(() => hasReplyBeingWritten(props.conversation.messages), [props.conversation.messages]);
  const sessionsMainId = sessions?.mainSessionId;
  const thinkingRows = useMemo(
    () => chatThinkingRows(props.progress).filter((row) => !sessionsMainId || !row.participantId || row.participantId === sessionsMainId),
    [props.progress, sessionsMainId]
  );
  const liveProgressById = useMemo(() => liveMessageProgressById(props.progress), [props.progress]);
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
  const sideFiles = useChatSideFiles(
    props.conversation.id,
    props.conversation.messages,
    Boolean(sessions) && (sessionsPanelOpen || artifacts.panelOpen)
  );
  const hasThread = Boolean(selectedThreadRoot) || loadingRestoredThread || sessionsPanelOpen;
  const visibleApprovalMessages = useMemo(
    () => [...topLevelMessages, ...(selectedThreadSummary?.replies ?? [])],
    [selectedThreadSummary?.replies, topLevelMessages]
  );
  const approvalPlacement = useMemo(
    () => chatApprovalPlacement(pendingAppToolApprovals, visibleApprovalMessages),
    [pendingAppToolApprovals, visibleApprovalMessages]
  );
  const chatTimelineRows = useMemo(() => buildChatTimelineRows({
    hasOlderMessages: props.hasOlderMessages,
    olderMessagesLoading: props.olderMessagesLoading,
    isRunning: props.isRunning,
    loadedMessages: props.conversation.messages,
    topLevelMessages,
    resolvedApprovals: sessions ? resolvedTimelineApprovals.filter((approval) => !sessions.hidesApproval(approval)) : resolvedTimelineApprovals,
    thinkingRows
  }), [props.conversation.messages, props.hasOlderMessages, props.isRunning, props.olderMessagesLoading, resolvedTimelineApprovals, sessions, thinkingRows, topLevelMessages]);
  const sessionsChrome = useChatSessionsChrome({
    sessions,
    view,
    rightPanel,
    participantsById,
    artifactsOpen: artifacts.panelOpen,
    closeArtifacts: artifacts.closePanel,
    accordOpen: Boolean(dockedAccord),
    hasOlderMessages: props.hasOlderMessages
  });
  // Accord needs one more agent (accordLaunch): the side panel opens on its
  // Agents list with Add open, in the place of any file or artifact there.
  const openAgentsToAdd = (): void => {
    artifacts.closePanel();
    rightPanel.openAgentsToAdd();
  };
  // The names the app's own words use in the sessions view, the same object
  // while no name changes (rows that read them are not drawn again per token).
  const sessionsNames = useStableSessionsViewNames(sessionsChrome.links);
  // The main session's … actions go into the chat title's menu.
  const mainSessionActions = props.mainSessionActions;
  const headerState = useMemo(() => sessions && mainSessionActions
    ? { ...sessionsChrome.header, mainSession: { id: sessions.mainSessionId, actions: mainSessionActions } }
    : sessionsChrome.header, [mainSessionActions, sessions, sessionsChrome.header]);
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
    draft: props.draft,
    isRunning: props.isRunning,
    pendingApprovalCount: pendingAppToolApprovals.length,
    latestMessage,
    latestProgress,
    thinkingSignature,
    messageFocusRequest: props.messageFocusRequest,
    openOutsideTimeline: sessionsChrome.openOutsideTimeline,
    livesOutsideTimeline: sessionsChrome.livesOutsideTimeline,
    onLoadOlderMessages: props.onLoadOlderMessages,
    onLoadMessagePageForMessage: props.onLoadMessagePageForMessage
  });
  useTaskChatFocus(props.conversation, { approval: viewport.focusApproval, member: rightPanel.openMember });
  viewportRootRef.current = viewport.viewRef;

  return {
    participantStatusById, participants, promptSuggestions, activeRunSummary, activeRunParticipantRows, waitingStops,
    waitingTaskRows, memberWaitLabels, view, sessions, held, working,
    repo, setRepo, topLevelMessages, threadSummaries, inferredParticipantRequestsByTrigger, continuedMentionRequestIds,
    contextUsageByParticipant, sessionsByParticipant, compactionRight, mentionDirectory, artifacts, artifactNoteProgress,
    dockedAccord, latestAccord, accordLines, rightPanel, selectedThreadRootId, setSelectedThreadRootId,
    threadTextKey, selectedThreadDraft, setSelectedThreadDraft, approvalSubmission, choiceSubmission, activityDisclosure,
    chatMessageActions, chatRoot, sidePanel, localFileOpen, attachmentPanelContext, latestComposerProgress, hasPendingParticipantMessage,
    liveProgressById, selectedThreadRoot, loadingRestoredThread, selectedThreadSummary, panel, sessionsPanelOpen,
    sideFiles, hasThread, approvalPlacement, chatTimelineRows, sessionsChrome, openAgentsToAdd,
    sessionsNames, headerState, viewport
  };
}

export type ChatViewModel = ReturnType<typeof useChatViewModel>;
