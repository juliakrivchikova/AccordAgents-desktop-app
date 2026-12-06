import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  chatDraftKey, draftKey, isEmptyDraftText, setStoredDraft, storedDraft, threadDraftKey, useStoredDraft
} from "../../app/composer-draft-store";
import type { CSSProperties } from "react";
import { ArrowDownIcon } from "@phosphor-icons/react";

import type {
  ChatAppToolApprovalRequest,
  ChatClaudePlanDecision,
  ChatUserQuestionAnswers,
  ChatAppToolApprovalScope,
  ChatFileInput,
  ChatImageInput,
  ChatSkillMention,
  Conversation,
  RepoFileMention
} from "../../../shared/types";
import type { ChatThreadSummary } from "./chat-thread-data";
import { ACCORD_NEEDS_AGENT_TOOLTIP } from "../../../shared/accordCandidates";
import { activeRunSummaryForConversation } from "../../../shared/chatActiveRuns";
import { chatUserQuestionSet } from "../../../shared/userQuestions";
import { sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel } from "../../../shared/mainSessionView";
import { LocalFileLinkContext, LocalFileOpenChooser } from "../content/local-file-link";
import { MessageLinkContext } from "../content/markdown-text";
import { ApprovalLinkContext } from "../tasks/task-card-links";
import { useTaskChatFocus } from "../tasks/use-task-chat-opens";
import { MentionDirectoryContext } from "../content/participant-hover-card";
import { RunStatusLine } from "../conversation/timeline-primitives";
import { IconButton, useSidePanelWidth } from "../primitives";
import { ChatBackgroundTasksLine } from "./chat-background-tasks-line";
import { ChatMemberWaitLabelsContext } from "./chat-roster-status";
import { ChatComposer } from "./chat-composer";
import { ChatSessionsPresentationContext, renderComposerMemberMark } from "./chat-member-mark";
import {
  buildChatTimelineRows,
  chatAppToolApprovals,
  chatApprovalPlacement,
  chatContinuedMentionRequestIds,
  chatContextUsageByParticipant,
  chatInferredParticipantRequestBatchesByTrigger,
  chatMentionDirectory,
  chatParticipants,
  chatRoleLabel,
  chatSessionsByParticipant,
  chatThinkingRows,
  chatThreadSummaryMap,
  chatTopLevelMessages,
  latestNonMessageProgress,
  liveMessageProgressById
} from "./chat-conversation-data";
import { ChatCompactionRightContext, useChatCompactionRightOf } from "./chat-compaction-right";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { ArtifactNoteProgressContext } from "./chat-artifact-note-card";
import { artifactNoteProgressById } from "../../../shared/artifactNoteProgress";
import { ChatAccordDockSlot } from "./chat-accord-dock";
import { useDockedAccord } from "./use-accord-progress";
import { AccordLinesContext } from "./chat-accord-closed-line";
import { ARTIFACT_NOTE_MESSAGE_SOURCE } from "../../../shared/artifacts";
import { AttachmentPanelContext, FileChangesPanelContext } from "../files/file-panel-context";
import { ChatSidePanel, useChatSidePanel } from "./chat-side-panel";
import { ChatConversationTimeline } from "./chat-conversation-timeline";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import { useChatConversationViewport } from "./use-chat-conversation-viewport";
import { useChatActivityDisclosure } from "./use-chat-activity-disclosure";
import { useChatLocalFileOpen } from "./use-chat-local-file-open";
import { useSubmittingIdSet } from "./use-submitting-id-set";
import { useWaitingTaskStops, WAITING_TASK_STOPPING_LABEL } from "./use-waiting-task-stops";
import { useStableChatMessageActions } from "./use-stable-chat-message-actions";
import { useChatPromptSuggestions } from "./use-chat-prompt-suggestions";
import { sessionsComposerSuggestions } from "./use-chat-composer-suggestions";
import { CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY } from "../../lib/chat-split-sizing";
import { useChatRightPanel } from "./use-chat-right-panel";
import { useChatSideFiles } from "./use-chat-side-files";
import { useSidePanelMotion } from "./use-side-panel-motion";
import { useChatSessionsChrome, useChatSessionsView } from "./use-chat-sessions-view";
import { ChatMembersWaitingForUserContext, useChatWorkHeld } from "./use-chat-work-held";
import { chatViewFor } from "../../../shared/mainSession";
import { ChatViewHeaderContext } from "./chat-view-switch";
import type { ChatPanelMessageContext } from "./chat-sessions-right-panel";
import { ChatSessionsLinksContext, ChatSessionsNamesContext, useStableMap, useStableSessionsViewNames } from "./chat-sessions-links";
import { mainComposerTargetIds, sessionsComposerProps } from "./chat-sessions-composer";
import { composerSendNow } from "./chat-waiting-message";
import { ChatViewRightPanels } from "./chat-view-right-panels";
import { ComposerRepoLead, useRepoInfo } from "./composer-context";
import { FOLDER_BUSY_REASON } from "../../../shared/newChat";
import { useWindowChatPanelReport } from "../../app/window-screen";

export type { ChatMessageFocusRequest } from "./chat-conversation-types";

const NO_CLOSED_ACCORDS: readonly string[] = [];
const NO_THREADS = new Map<string, ChatThreadSummary>();

export function ChatConversationView(props: ChatConversationViewProps): JSX.Element {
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
  const hasPendingParticipantMessage = useMemo(
    () => props.conversation.messages.some((message) => message.status === "pending" && message.role === "participant"),
    [props.conversation.messages]
  );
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

  async function sendDraft(
    repoFileMentions: RepoFileMention[] = [],
    imageAttachments: ChatImageInput[] = [],
    skillMentions: ChatSkillMention[] = [],
    content?: string,
    fileAttachments: ChatFileInput[] = []
  ): Promise<boolean> {
    promptSuggestions.dismiss();
    // The sessions view's composer writes to the main session, whatever it names.
    const sent = await props.onSend(repoFileMentions, imageAttachments, skillMentions, content, mainComposerTargetIds(sessions?.mainSessionId), fileAttachments);
    if (sent) {
      viewport.scrollToChatBottom();
    } else {
      promptSuggestions.reload();
    }
    return sent;
  }

  async function sendThreadDraft(
    rootMessage: Conversation["messages"][number],
    repoFileMentions: RepoFileMention[] = [],
    imageAttachments: ChatImageInput[] = [],
    skillMentions: ChatSkillMention[] = [],
    contentOverride?: string,
    fileAttachments: ChatFileInput[] = []
  ): Promise<boolean> {
    const key = threadTextKey(rootMessage.id);
    const typed = storedDraft(key, "") || (contentOverride ?? "");
    const content = (contentOverride ?? typed).trim();
    if (!content && imageAttachments.length === 0 && fileAttachments.length === 0 && skillMentions.length === 0) {
      return false;
    }
    // Cleared as it goes: what is typed while it is being sent stays, and a
    // failed send gives the text back.
    setStoredDraft(key, "", "", isEmptyDraftText);
    const sent = await props.onSendThread(rootMessage, content, repoFileMentions, imageAttachments, skillMentions, fileAttachments);
    if (!sent) setStoredDraft<string>(key, (current) => current || typed, "", isEmptyDraftText);
    return sent;
  }

  function handleAppToolApproval(
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers
  ): Promise<void> {
    return approvalSubmission.runWithSubmittingId(
      approvalId,
      () => props.onRespondToAppToolApproval(approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers)
    );
  }

  const panelWidth = useSidePanelWidth(chatRoot, hasThread || Boolean(sessions && artifacts.panelOpen), undefined, CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY);

  useLayoutEffect(() => {
    // Reset before descendant focus effects consume a target for the newly mounted conversation.
    rightPanel.reset();
    approvalSubmission.resetSubmittingIds();
    choiceSubmission.resetSubmittingIds();
    localFileOpen.resetLocalFileChooser();
  }, [
    props.conversation.id,
    rightPanel.reset,
    approvalSubmission.resetSubmittingIds,
    choiceSubmission.resetSubmittingIds,
    localFileOpen.resetLocalFileChooser
  ]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const selectedThreadRootIdRef = useRef(selectedThreadRootId);
  selectedThreadRootIdRef.current = selectedThreadRootId;
  const loadMessagePageForMessageRef = useRef(props.onLoadMessagePageForMessage);
  loadMessagePageForMessageRef.current = props.onLoadMessagePageForMessage;
  const missingThreadCheckedRef = useRef<string | undefined>();
  useEffect(() => {
    if (!selectedThreadRootId) {
      missingThreadCheckedRef.current = undefined;
      return;
    }
    if (selectedThreadRoot) {
      missingThreadCheckedRef.current = undefined;
      return;
    }
    if (!props.hasOlderMessages) {
      setSelectedThreadRootId(undefined);
      return;
    }
    if (missingThreadCheckedRef.current === selectedThreadRootId || props.olderMessagesLoading) {
      return;
    }
    // Restored thread (or Back to thread from a file) whose root lives on an
    // older page: load its page once before concluding it is gone.
    const targetId = selectedThreadRootId;
    missingThreadCheckedRef.current = targetId;
    void loadMessagePageForMessageRef.current(targetId, {
      onNotFound: () => {
        if (mountedRef.current && selectedThreadRootIdRef.current === targetId) {
          setSelectedThreadRootId(undefined);
        }
      }
    }).catch(() => undefined);
  }, [selectedThreadRootId, selectedThreadRoot, props.hasOlderMessages, props.olderMessagesLoading, setSelectedThreadRootId]);

  useEffect(() => {
    if (artifacts.panelOpen && panel) {
      rightPanel.close();
    }
  }, [artifacts.panelOpen, panel, rightPanel.close]);

  // Sessions view unifies Artifacts inside the Side Panel: an unselected persisted
  // artifacts slot with no live create request (after restart or upgrade) routes
  // back to the unified Side Panel instead of the legacy Active/Archived list.
  useEffect(() => {
    if (sessions && artifacts.panelOpen && !artifacts.fileTarget && !artifacts.selectedId && artifacts.createRequest === undefined) {
      artifacts.closePanel();
      rightPanel.openMembers();
    }
  }, [sessions, artifacts.panelOpen, artifacts.fileTarget, artifacts.selectedId, artifacts.createRequest, artifacts.closePanel, rightPanel.openMembers]);

  const hasInlineTopBar = Boolean(props.topBar);
  const showArtifactsPanel = artifacts.panelOpen && !hasThread;
  useWindowChatPanelReport(selectedThreadRoot ? "thread"
    : sessionsPanelOpen && panel ? panel.kind
    : showArtifactsPanel ? (artifacts.fileTarget?.kind ?? "documents") : undefined);

  function openThread(messageId: string): void {
    artifacts.closePanel();
    setSelectedThreadRootId(messageId);
  }

  function stopRuns(runIds: readonly string[]): void {
    for (const runId of runIds) {
      props.onStopRun?.(runId);
    }
  }

  // Stable across renders: the message rows are memoized, and a new handler on every
  // render re-rendered all of them on every scroll step, which made frames long.
  const rowHandlersRef = useRef({ openThread, handleAppToolApproval });
  rowHandlersRef.current = { openThread, handleAppToolApproval };
  const stableOpenThread = useCallback((messageId: string) => rowHandlersRef.current.openThread(messageId), []);
  const stableAppToolApproval = useCallback(
    (...args: Parameters<typeof handleAppToolApproval>) => rowHandlersRef.current.handleAppToolApproval(...args),
    []
  );

  const panelMessageContext: ChatPanelMessageContext = {
    activityDisclosure,
    conversationId: props.conversation.id,
    participants,
    participantStatusById: participantStatusById,
    busy: working,
    submittingChoiceIds: choiceSubmission.submittingIds,
    submittingApprovalIds: approvalSubmission.submittingIds,
    settings: props.settings,
    contextUsageByParticipant,
    sessionsByParticipant,
    continuedMentionRequestIds,
    inferredParticipantRequestsByTrigger,
    liveProgressById,
    ...chatMessageActions,
    onStopRun: props.onStopRun ? chatMessageActions.onStopRun : undefined,
    onSendNow: props.onSendNow ? chatMessageActions.onSendNow : undefined,
    onDismissTurnFinishedNote: props.onDismissTurnFinishedNote ? chatMessageActions.onDismissTurnFinishedNote : undefined,
    onRespondToAppToolApproval: stableAppToolApproval
  };

  // The right side's panels, kept on screen while they slide out (useSidePanelMotion).
  const rightSide = useSidePanelMotion(hasThread || showArtifactsPanel ? (
    <>
      <ChatViewRightPanels
        shown={hasThread}
        onStartResize={panelWidth.startResize}
        context={panelMessageContext}
        conversation={props.conversation}
        thread={selectedThreadRoot ? {
          root: selectedThreadRoot,
          summary: selectedThreadSummary,
          draft: selectedThreadDraft,
          approvalsByMessageId: approvalPlacement.byMessageId,
          onDraftChange: setSelectedThreadDraft,
          onSend: (repoFileMentions, imageAttachments, skillMentions, content, fileAttachments) =>
            sendThreadDraft(selectedThreadRoot, repoFileMentions, imageAttachments, skillMentions, content, fileAttachments),
          onClose: rightPanel.close
        } : undefined}
        loadingThread={loadingRestoredThread ? { onClose: rightPanel.close } : undefined}
        sessions={sessions && sessionsPanelOpen ? {
          view: sessions,
          rightPanel,
          runIdsByParticipantId: activeRunSummary.runIdsByParticipantId,
          hasOlderMessages: props.hasOlderMessages,
          olderMessagesLoading: props.olderMessagesLoading,
          onLoadOlderMessages: props.onLoadOlderMessages,
          onSendToMember: props.onSendToMember ?? (async () => false),
          renderMemberSettings: props.renderMemberSettings,
          renderMemberChip: props.renderMemberChip,
          onStopRuns: props.onStopRun ? stopRuns : undefined,
          onStopWaitingTask: props.onStopRun ? (participantId) => waitingStops.stop({ participantId }) : undefined,
          stoppingWaits: waitingStops.stopping,
          latestAccord,
          onOpenAccord: sessionsChrome.openAccord ?? rightPanel.openAccord,
          accordNeedsAgent: props.accordNeedsAgent,
          artifacts: {
            items: artifacts.artifacts,
            loading: artifacts.loading,
            onOpenArtifact: artifacts.openArtifact,
            onCreateArtifact: artifacts.openCreateArtifact
          },
          files: sideFiles,
          onCloseSidePanel: () => {
            artifacts.closePanel();
            rightPanel.close();
          }
        } : undefined}
      />
      {showArtifactsPanel && (
        <ChatSidePanel
          conversation={props.conversation}
          settings={props.settings}
          artifacts={artifacts}
          backToThread={sidePanel.backToThread}
          backToSidePanel={sessions ? () => {
            artifacts.closePanel();
            rightPanel.openMembers();
          } : undefined}
          sharedResize={sessions ? panelWidth : undefined}
          openFileOutside={(ref, action) => void localFileOpen.openFileOutside(ref, action)}
          openAttachmentOutside={(item, action) => void localFileOpen.requestOpenAttachment(item, action)}
        />
      )}
    </>
  ) : null);

  return (
    <ChatSessionsPresentationContext.Provider value={Boolean(sessions)}><ChatSessionsLinksContext.Provider value={sessionsChrome.links}><ChatSessionsNamesContext.Provider value={sessionsNames}>
    <ChatMemberWaitLabelsContext.Provider value={memberWaitLabels}>
    <ChatMembersWaitingForUserContext.Provider value={held.members}>
    <MentionDirectoryContext.Provider value={mentionDirectory}><ChatCompactionRightContext.Provider value={compactionRight}>
    <MessageLinkContext.Provider value={viewport.focusChatMessage}><ApprovalLinkContext.Provider value={viewport.focusApproval}>
      <ArtifactsContext.Provider value={artifacts.context}>
      <ArtifactNoteProgressContext.Provider value={artifactNoteProgress}>
      <AccordLinesContext.Provider value={accordLines}>
      <LocalFileLinkContext.Provider value={localFileOpen.localFileLinkContext}>
      <AttachmentPanelContext.Provider value={attachmentPanelContext}><FileChangesPanelContext.Provider value={sidePanel.changesContext}>
        <div
          className={`chat-view ${hasInlineTopBar ? "with-inline-topbar" : ""} ${hasThread ? "thread-open" : ""} ${showArtifactsPanel ? "artifacts-open" : ""} ${panelWidth.isResizing ? "resizing-thread" : ""} ${sessions ? "is-sessions-view" : ""}`}
          data-testid="chat-view"
          data-chat-view={view}
          data-right-panel={panel?.kind}
          data-side-panel-motion={rightSide.motion}
          ref={viewport.viewRef}
          style={{ "--chat-thread-width": `${panelWidth.width}px` } as CSSProperties}
          onClick={(event) => {
            // Message links (event.preventDefault) move the highlight; everything else
            // clicked outside the highlighted message dismisses it.
            if (event.defaultPrevented) {
              return;
            }
            viewport.dismissMessageFocus(event.target);
          }}
        >
          <ChatViewHeaderContext.Provider value={headerState}>{props.topBar}</ChatViewHeaderContext.Provider>
          <div className="chat-main">
            <ChatConversationTimeline
              activityDisclosure={activityDisclosure}
              conversationId={props.conversation.id}
              contextUsageByParticipant={contextUsageByParticipant}
              continuedMentionRequestIds={continuedMentionRequestIds}
              hasOlderMessages={props.hasOlderMessages}
              inferredParticipantRequestsByTrigger={inferredParticipantRequestsByTrigger}
              isRunning={props.isRunning}
              liveProgressById={liveProgressById}
              olderMessagesLoading={props.olderMessagesLoading}
              onApproveMentions={chatMessageActions.onApproveMentions}
              onCompactParticipant={chatMessageActions.onCompactParticipant}
              onLoadOlderMessages={props.onLoadOlderMessages}
              onOpenThread={stableOpenThread}
              onRejectMentions={chatMessageActions.onRejectMentions}
              onRespondToAppToolApproval={stableAppToolApproval}
              onRespondToChoice={chatMessageActions.onRespondToChoice}
              onScroll={viewport.updateStickToBottom}
              onScrollIntent={viewport.markUserScrollIntent}
              onStopRun={props.onStopRun ? chatMessageActions.onStopRun : undefined}
              onSendNow={props.onSendNow ? chatMessageActions.onSendNow : undefined}
              onToggleReaction={chatMessageActions.onToggleReaction}
              onDismissTurnFinishedNote={props.onDismissTurnFinishedNote ? chatMessageActions.onDismissTurnFinishedNote : undefined}
              participantStatusById={participantStatusById}
              participants={participants}
              approvalsByMessageId={approvalPlacement.byMessageId}
              pendingApprovalRows={approvalPlacement.unanchored}
              rows={chatTimelineRows}
              sessions={sessionsChrome.timeline}
              selectedThreadRootId={selectedThreadRoot?.id}
              sessionsByParticipant={sessionsByParticipant}
              settings={props.settings}
              submittingApprovalIds={approvalSubmission.submittingIds}
              submittingChoiceIds={choiceSubmission.submittingIds}
              threadSummaries={threadSummaries}
              timelineRef={viewport.timelineRef}
              virtualItems={viewport.chatVirtualItems}
              virtualizer={viewport.chatVirtualizer}
            />
            <ChatAccordDockSlot
              docked={dockedAccord}
              conversationId={props.conversation.id}
              participants={participants}
              keepAtLatest={() => { if (viewport.isStuckToBottom) viewport.scrollToChatBottom(); }}
              onOpenInPanel={sessionsChrome.openAccord}
              panelLaunchId={panel?.kind === "accord" ? panel.launchId : undefined}
            >
              {!viewport.isStuckToBottom && topLevelMessages.length > 0 && (
                <IconButton className="chat-jump-to-latest" floating label="Jump to latest" icon={ArrowDownIcon} onClick={viewport.scrollToChatBottom} />
              )}
            </ChatAccordDockSlot>
            <ChatComposer
              participants={participants}
              savedPrompts={props.settings.chatSavedPrompts}
              conversationId={props.conversation.id}
              repoPath={props.conversation.repoPath}
              draftKey={chatDraftKey(props.conversation.id)}
              draft={props.draft}
              picks={props.composerPicks}
              suggestions={sessionsComposerSuggestions(promptSuggestions.suggestions, sessions?.mainSessionId)}
              onDraftChange={props.onDraftChange}
              onSend={sendDraft}
              accordDisabledReason={props.accordDisabledReason}
              {...(props.accordNeedsAgent && sessions ? { accordHint: ACCORD_NEEDS_AGENT_TOOLTIP, onOpenAccord: openAgentsToAdd } : { onOpenAccord: props.onOpenAccord })}
              isRunning={working}
              runsWaitForUser={held.all}
              activeRunCount={activeRunSummary.runIds.length}
              activeRunParticipantRows={[...activeRunParticipantRows, ...waitingTaskRows]}
              waitingTaskCount={waitingTaskRows.length}
              onStopWaiting={(participantId) => waitingStops.stop({ participantId })}
              onStopAllRuns={props.onStopRun ? () => {
                for (const runId of activeRunSummary.runIds) {
                  props.onStopRun?.(runId);
                }
                // And the tasks whose members wait on their own requests (no run).
                waitingStops.stop({});
              } : undefined}
              onStopParticipantRuns={props.onStopRun ? (runIds) => {
                for (const runId of runIds) {
                  props.onStopRun?.(runId);
                }
              } : undefined}
              onJumpToParticipantLastMessage={props.onJumpToParticipantLastMessage}
              placeholder="Message @name, /name, or #path..."
              {...sessionsComposerProps(sessions?.mainSessionId, props.renderMemberChip,
                { runIds: activeRunSummary.runIdsByParticipantId.get(sessions?.mainSessionId ?? "") ?? [], onStopRun: props.onStopRun })}
              status={working && !hasPendingParticipantMessage && latestComposerProgress ? <RunStatusLine progress={latestComposerProgress} /> : undefined}
              contextLead={sessions ? <ComposerRepoLead repoPath={props.conversation.repoPath} repo={repo} onRepoChange={setRepo}
                lockedReason={props.isRunning ? FOLDER_BUSY_REASON : undefined} /> : undefined}
              testId="chat-main-composer"
              below={sessions ? <ChatBackgroundTasksLine participantId={sessions.mainSessionId} /> : undefined}
              sendNow={sessions && composerSendNow(props.conversation.messages, sessions.mainSessionId, props.onSendNow)}
              takesFocusRequests
              renderParticipantAvatar={renderComposerMemberMark}
              participantRoleLabel={(participant) => chatRoleLabel(props.settings.chatRoleConfigs, participant)}
            />
          </div>
          {rightSide.content}
          <LocalFileOpenChooser
            fileRef={localFileOpen.chooserFileRef}
            open={localFileOpen.chooserOpen}
            onChoose={(action) => void localFileOpen.chooseLocalFileOpenAction(action)}
            onOpenChange={localFileOpen.handleLocalFileChooserOpenChange}
          />
        </div>
      </FileChangesPanelContext.Provider></AttachmentPanelContext.Provider>
      </LocalFileLinkContext.Provider>
      </AccordLinesContext.Provider>
      </ArtifactNoteProgressContext.Provider>
      </ArtifactsContext.Provider>
    </ApprovalLinkContext.Provider></MessageLinkContext.Provider>
    </ChatCompactionRightContext.Provider></MentionDirectoryContext.Provider>
    </ChatMembersWaitingForUserContext.Provider>
    </ChatMemberWaitLabelsContext.Provider>
    </ChatSessionsNamesContext.Provider></ChatSessionsLinksContext.Provider></ChatSessionsPresentationContext.Provider>
  );
}
