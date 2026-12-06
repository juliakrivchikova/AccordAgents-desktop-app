import { CloudProviderAuth } from "../cloud-provider-auth";
import { memo, useContext, useState, type ReactNode } from "react";
import { messageDelivery } from "../../../shared/messageDelivery";
import { isEmptyFinishedReply } from "../../../shared/turnContinues";
import { ChatMessageRefusal } from "./chat-message-refusal";
import { WarningIcon, CheckCircleIcon, CaretDownIcon, CaretUpIcon, CopyIcon, FileTextIcon, ListChecksIcon, ArrowsClockwiseIcon, ArrowBendUpLeftIcon, SmileyIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { canCompactParticipant } from "../../../shared/chatParticipantStatus";
import { machineAnswerPendingText, machineStopPendingText, machineWaitingText } from "../../../shared/machineWaitingText";
import type {
  AgentContextUsage,
  AgentRunProgress,
  ChatAppToolApproval,
  ChatAppToolApprovalRequest,
  ChatClaudePlanDecision,
  ChatUserQuestionAnswers,
  ChatAppToolApprovalScope,
  ChatParticipant,
  ChatParticipantConfig,
  CliProviderHost,
  ChatParticipantRequestBatch,
  ChatRoleConfig,
  Conversation
} from "../../../shared/types";
import { CHAT_REACTION_EMOJIS } from "../../../shared/chatReactions";
import { chatProcessingTranscriptView, chatProcessingTranscriptViewHasHidden } from "../../../shared/processingTranscript";
import {
  remoteRunStreamingActivityEvents,
  remoteRunStreamingContent,
  remoteRunStreamingStartedAt
} from "../../../shared/remoteRunStreaming";
import {
  chatDisplayContent,
  chatMessageRepoFileMentions,
  chatMessageSkillMentions,
  formatChatReplyDate,
  participantRequestStatusLabel,
  providerLabel
} from "./chat-conversation-data";
import { ChatArtifactNoteCard, artifactNoteCardForMessage } from "./chat-artifact-note-card";
import { ChatTurnFinishedNote } from "./chat-turn-finished-note";
import { ChatUrgentAlertCard } from "./chat-urgent-alert-card";
import { urgentAlertOfMessage } from "../../../shared/urgentAlerts";
import { taskNoticeOfMessage } from "../../../shared/tasks";
import { ChatTaskNoticeCard } from "./chat-task-notice-card";
import { ChatAccordLaunchCard, accordLaunchCardForMessage } from "./chat-accord-launch-card";
import { ChatAccordClosedLine } from "./chat-accord-closed-line";
import { accordClosedLaunchId } from "../../../shared/accordProgress";
import { turnFinishedNoteOf } from "../../../shared/turnFinishedNoteSource";
import { ChatMemberStopLine } from "./chat-member-stop-line";
import { ChatCompactionLine } from "./chat-compaction-line";
import { ChatChoiceCard } from "./chat-choice-card";
import { chatMessageCards } from "./chat-server-card";
import { ChatImageAttachmentStrip } from "./chat-image-attachments";
import { ChatFileAttachmentStrip } from "./chat-file-attachments";
import { chatMessageFileAttachments } from "./chat-message-metadata";
import { ChatExpandedProcessingTranscript, ChatInlineTranscript } from "./chat-streaming";
import { ChatInterimPostList, StreamingContentWithInterimPosts, chatReplyPictures } from "./chat-interim-posts";
import { ChatMessageHoverWhen, ChatMessageMeta } from "./chat-message-meta";
import { ChatMembersWaitingForUserContext } from "./use-chat-work-held";
import { ChatMessageReactionList } from "./chat-message-reactions";
import { chatReplyPreviewAvatars } from "./chat-reply-preview";
import { Avatar, avatarForMessage } from "../avatar/avatar";
import { MarkdownText } from "../content/markdown-text";
import { FileLinkAuthorContext } from "../files/file-panel-context";
import { FileChangesCard } from "../files/file-changes-card";
import { AgentAvatarWithDetails, type ParticipantCompactContext, type ParticipantCompactHandler } from "../content/participant-hover-card";
import { CHAT_ASSISTANT_ROLE_ID, authorForMessage, chatParticipantReference } from "../conversation/conversation-display";
import { IconButton, StatusBadge } from "../primitives";
import type { ChatParticipantRosterStatus } from "./chat-participant-menu";
import { WorkedRow } from "./chat-worked-row";
import { ChatWaitingMessageActions } from "./chat-waiting-message";
import { ChatDelegationRows, ChatRepliedRows, ChatWorkedFold } from "./chat-delegation-fold";
import { ChatSessionsFinishedActivity, ChatSessionsRunningReply, sessionsReplyHasActivity } from "./chat-sessions-activity";
import { ChatPlanCard } from "./chat-plan-card";
import { ChatStepsFold } from "./chat-live-steps";
import { mainSessionMemberOf, sessionsCompactionLineOf, withoutLeadingMention } from "../../../shared/mainSession";
import { firstTextLine, type SessionsReplyEntry, type SessionsTaskEntry } from "../../../shared/mainSessionView";
import { ChatAppToolApprovalList } from "./chat-app-tool-approvals";
import { useSessionsViewLabel, useSessionsViewNames, useSessionsViewText } from "./chat-sessions-links";
import { sessionsMentionText, sessionsViewReplyText } from "../../../shared/sessionsViewText";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";

declare global {
  interface Window {
    __accordAgentsChatMessageRenderProbe?: (messageId: string, role: string, status?: string) => void;
  }
}

export type ChatChoiceResponse = {
  cancel?: boolean;
  selectedOptionId?: string;
  customAnswer?: string;
  note?: string;
};

// A cloud member's file links name files on its machine (see FileLinkAuthorContext).
const CLOUD_AUTHOR = { cloud: true };
const LOCAL_AUTHOR = { cloud: false };
const NO_SESSIONS_WORK: readonly SessionsTaskEntry[] = [];

export const ChatMessageItem = memo(function ChatMessageItem(props: {
  activityDisclosure: ChatActivityDisclosureState;
  message: Conversation["messages"][number];
  conversationId: string;
  participants?: ChatParticipant[];
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  contextUsage?: AgentContextUsage;
  sessionId?: string;
  busy: boolean;
  submittingChoiceIds?: ReadonlySet<string>;
  selected?: boolean;
  inThread?: boolean;
  /** The sessions view (docs/main-session.md): no avatar, no author or
   *  provider, the User's message a bubble on the right. `authorLabel` names
   *  an author there when one must be told apart (the main session in a
   *  member's session). */
  presentation?: "sessions";
  authorLabel?: string;
  /** The sessions view: the author's mark where it has no name (the main
   *  session in a member's session: its provider's logo). */
  authorMark?: ReactNode;
  /** The sessions view: the main session's tasks of this turn, shown in its
   *  "Worked for …" fold (under the reply while it is being written). */
  sessionsWork?: readonly SessionsTaskEntry[];
  /** The sessions view's main timeline: the main session's answer to a
   *  member, shown as a "Replied" row in place of its text (the text is in
   *  the member's session), live from its first token. */
  sessionsReplied?: SessionsReplyEntry;
  onOpenReply?: (entry: SessionsReplyEntry) => void;
  /** The sessions view: the User's message its member has not taken yet (the
   *  run it waits as), and the reply being written meanwhile. */
  waitingRunId?: string;
  waitingBehindRunId?: string;
  onOpenTask?: (entry: SessionsTaskEntry) => void;
  replyCount?: number;
  replyPreviewMessages?: Conversation["messages"];
  latestReplyAt?: string;
  hasContinuationReply?: boolean;
  inferredParticipantRequests?: ChatParticipantRequestBatch[];
  liveProgress?: AgentRunProgress;
  appToolApprovals?: ChatAppToolApproval[];
  savedParticipants?: ChatParticipantConfig[];
  cliProviderHosts?: CliProviderHost[];
  roles?: ChatRoleConfig[];
  submittingApprovalIds?: ReadonlySet<string>;
  onOpenThread?: (messageId: string) => void;
  onApproveMentions: (sourceMessageId: string, targetParticipantIds: string[], continueRequester: boolean) => void;
  onRejectMentions: (sourceMessageId: string, targetParticipantIds: string[]) => void;
  onRespondToChoice: (sourceMessageId: string, choiceId: string, response: ChatChoiceResponse) => void | Promise<void>;
  onToggleReaction: (messageId: string, emoji: string) => void;
  /** Takes a turn-finished note away (its cross). */
  onDismissTurnFinishedNote?: (messageId: string) => void;
  onCompactParticipant?: ParticipantCompactHandler;
  onStopRun?: (runId: string) => void;
  /** Send now on a message waiting behind the running reply `runId` (the
   *  CLI's send-now), the one waiting as `waitingRunId`, or every one. */
  onSendNow?: (runId: string, waitingRunId?: string) => void;
  onRespondToAppToolApproval?: (
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers
  ) => Promise<void>;
}): JSX.Element | null {
  const { message } = props;
  if (typeof window !== "undefined" && typeof window.__accordAgentsChatMessageRenderProbe === "function") {
    window.__accordAgentsChatMessageRenderProbe(message.id, message.role, message.status);
  }
  const [copied, setCopied] = useState(false);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  // In the sessions view what the app wrote names nobody by handle.
  const sessionsNames = useSessionsViewNames();
  const appText = useSessionsViewText();
  const nameOf = useSessionsViewLabel();
  const membersHeld = useContext(ChatMembersWaitingForUserContext);
  const urgentAlert = urgentAlertOfMessage(message);
  if (urgentAlert) {
    return <ChatUrgentAlertCard conversationId={props.conversationId} message={message} alert={urgentAlert} participant={props.participants?.find((item) => item.id === message.participantId)} />;
  }
  const taskNotice = taskNoticeOfMessage(message);
  if (taskNotice) {
    return (
      <ChatTaskNoticeCard message={message} notice={taskNotice} waitingRunId={props.waitingRunId} waitingBehindRunId={props.waitingBehindRunId}
        onStopRun={props.onStopRun} onSendNow={props.onSendNow} />
    );
  }
  if (accordClosedLaunchId(message)) {
    return <ChatAccordClosedLine message={message} />;
  }
  if (props.presentation === "sessions" && sessionsCompactionLineOf(message)) {
    return <ChatCompactionLine message={message} participants={props.participants} />;
  }
  if (message.role === "system" && message.metadata?.memberStop) {
    return <ChatMemberStopLine message={message} />;
  }
  const artifactNote = artifactNoteCardForMessage(message);
  if (artifactNote) {
    return <ChatArtifactNoteCard message={message} card={artifactNote} onToggleReaction={props.onToggleReaction} />;
  }
  const accordLaunch = accordLaunchCardForMessage(message);
  const turnFinishedNote = turnFinishedNoteOf(message);
  if (turnFinishedNote) {
    return (
      <ChatTurnFinishedNote
        message={message}
        note={turnFinishedNote}
        participant={props.participants?.find((item) => item.id === turnFinishedNote.participantId)}
        onDismiss={props.onDismissTurnFinishedNote}
      />
    );
  }
  const processingTranscriptOpen = props.activityDisclosure.expandedProcessingTranscriptMessageIds.has(message.id);
  const author = authorForMessage(message, "chat");
  const isStreaming = message.status === "pending" && message.role === "participant";
  // Its member's turn waits for her answer on her card: its step stays still.
  const heldForUser = isStreaming && membersHeld.has(message.participantId ?? "");
  const mainSessionHandle = props.presentation === "sessions" ? mainSessionMemberOf(props.participants ?? [])?.handle : undefined;
  const rawDisplayContent = chatDisplayContent(message, author, mainSessionHandle);
  // The sessions view writes to the main session by default: its leading
  // mention in the User's message is left out. A failed or stopped reply's
  // own paragraphs of the app (its failure, its stop) name nobody by handle;
  // what the member wrote before stays its own words.
  const displayContent = props.presentation === "sessions" && message.role === "user"
    ? withoutLeadingMention(rawDisplayContent, mainSessionHandle)
    : message.role === "participant" && message.status === "error"
      ? sessionsViewReplyText(rawDisplayContent, message.participantLabel ?? props.participants?.find((item) => item.id === message.participantId)?.handle, sessionsNames)
      : rawDisplayContent;
  const streamedRemoteRunStatus = props.liveProgress?.remoteRunStatus ?? message.metadata?.remoteRunStatus;
  const streamedContent = remoteRunStreamingContent({
    isStreaming,
    appMessageSource: message.metadata?.appMessageSource,
    remoteRunStatus: streamedRemoteRunStatus,
    livePartialContent: props.liveProgress?.partialContent,
    displayContent
  });
  // An answer to a member while it is written: its row's line is the first
  // line of what has streamed so far.
  const replied = props.sessionsReplied && isStreaming
    ? withLiveReplyLine(props.sessionsReplied, streamedContent ?? "", (text) => sessionsNames ? sessionsMentionText(text, sessionsNames) : text)
    : props.sessionsReplied;
  const repliedRows = replied && props.presentation === "sessions"
    ? <ChatRepliedRows entries={[replied]} participants={props.participants} onOpen={props.onOpenReply} />
    : undefined;
  // A reply that waited in the queue works from when its own turn began.
  const streamingStartedAt = remoteRunStreamingStartedAt(message.metadata?.turnStartedAt ?? message.createdAt, streamedRemoteRunStatus);
  const streamedActivity = props.liveProgress?.activity;
  const streamedActivityEvents = remoteRunStreamingActivityEvents({
    isStreaming,
    appMessageSource: message.metadata?.appMessageSource,
    remoteRunStatus: streamedRemoteRunStatus,
    liveActivityEvents: props.liveProgress?.activityEvents,
    persistedActivityEvents: message.metadata?.activityEvents
  });
  const livePlan = isStreaming ? (props.liveProgress?.plan ?? message.metadata?.plan) : undefined;
  const finishedPlan = !isStreaming ? message.metadata?.plan : undefined;
  const participant = message.participantId
    ? props.participants?.find((item) => item.id === message.participantId)
    : message.role === "system"
      ? props.participants?.find((item) => item.roleConfigId === CHAT_ASSISTANT_ROLE_ID)
      : undefined;
  const participantStatus: ChatParticipantRosterStatus = isStreaming
    ? "running"
    : props.participantStatusById.get(message.participantId ?? "") ?? "idle";
  const { choice, choiceAnswered, mentionAnswered } = chatMessageCards(message);
  const pending = mentionAnswered ? [] : (message.metadata?.pendingMentions ?? []).filter((mention) => mention.status === "pending");
  const approved = (message.metadata?.pendingMentions ?? []).filter((mention) => mention.status === "approved");
  const participantRequest = message.metadata?.participantRequest;
  const participantRequests = [
    ...(participantRequest ? [participantRequest] : []),
    ...(props.inferredParticipantRequests ?? [])
  ];
  const skillMentions = chatMessageSkillMentions(message);
  const repoFileMentions = chatMessageRepoFileMentions(message);
  const { posts: interimPosts, all: allImageAttachments, own: imageAttachments } = chatReplyPictures(message);
  const fileAttachments = chatMessageFileAttachments(message);
  const allPendingIds = pending.map((mention) => mention.targetParticipantId);
  const processingTranscript = message.metadata?.processingTranscript;
  const activityEvents = message.metadata?.activityEvents ?? [];
  const processingTranscriptView = !isStreaming && processingTranscript ? chatProcessingTranscriptView(processingTranscript.content, displayContent, {
    retainedStart: processingTranscript.retainedStart,
    truncated: processingTranscript.truncated,
    omittedActivityEventCount: processingTranscript.omittedActivityEventCount
  }) : undefined;
  // Queued here (queuedBehind) or, for a member on a machine, by its own word (turnQueued), as on the phone.
  const queuedBehind = isStreaming ? message.metadata?.queuedBehind ?? (message.metadata?.turnQueued ? { handle: participant?.handle ?? "" } : undefined) : undefined;
  const stopPending = isStreaming ? message.metadata?.stopPending : undefined;
  const workedMs = typeof message.metadata?.workedMs === "number" && Number.isFinite(message.metadata.workedMs) && message.metadata.workedMs >= 0
    ? message.metadata.workedMs
    : undefined;
  const showWorkedRow = message.role === "participant" && message.status === "done" && workedMs != null && !isStreaming;
  const showThreadActions = !props.inThread && message.role !== "system" && Boolean(props.onOpenThread);
  const continuationRequested = Boolean(message.metadata?.requesterContinuationRequested);
  const canContinueRequester =
    message.role === "participant" &&
    continuationRequested &&
    approved.length > 0 &&
    pending.length === 0 &&
    !props.hasContinuationReply;
  const pendingMentionTargetLabel = pending.length === 1 ? chatParticipantReference(pending[0].targetHandle) : `${pending.length} members`;
  const approvePendingLabel = appText(continuationRequested
    ? `Ask ${pendingMentionTargetLabel}, then return to ${author}`
    : pending.length === 1
      ? `Ask ${pendingMentionTargetLabel}`
      : "Ask all mentioned members");
  const pendingMentionList = pending.map((mention) => chatParticipantReference(mention.targetHandle)).join(", ");
  const mentionApprovalTitle = appText(pending.length === 1
    ? `Do you want to ask ${pendingMentionTargetLabel}?`
    : `Do you want to ask ${pending.length} mentioned members?`);
  const mentionApprovalDescription = appText(continuationRequested
    ? `${author} will continue after ${pendingMentionTargetLabel} replies.`
    : `This message mentions ${pendingMentionList}.`);
  const authorName = nameOf(author);
  const avatar = avatarForMessage(message, author, participant);
  const replyCount = props.replyCount ?? 0;
  const replyPreviewAvatars = chatReplyPreviewAvatars(props.replyPreviewMessages, props.participants);
  const canCopy = Boolean(displayContent.trim());
  const canReact = message.status !== "pending";
  const compactContext: ParticipantCompactContext | undefined = props.inThread
    ? {
        threadId: message.metadata?.threadId ?? message.id,
        parentMessageId: message.id,
        chatThreadRootId: message.metadata?.chatThreadRootId ?? message.id
      }
    : undefined;
  const reactionEntries = CHAT_REACTION_EMOJIS
    .map((emoji) => ({
      emoji,
      reactors: message.metadata?.reactions?.[emoji] ?? []
    }))
    .filter((entry) => entry.reactors.length > 0);
  const hasProcessingTranscript = Boolean(processingTranscriptView && chatProcessingTranscriptViewHasHidden(processingTranscriptView, activityEvents));
  // The sessions view: a finished reply's "Worked for …" opens to the rows
  // its turn showed while it ran, in place, not to the full stream instead
  // of its text.
  const sessionsFoldView = hasProcessingTranscript ? processingTranscriptView : undefined;
  const foldSteps = participant?.kind === "claude-code";
  const sessionsFoldActivity = props.presentation === "sessions" && !isStreaming && sessionsReplyHasActivity(activityEvents, sessionsFoldView)
    ? <ChatSessionsFinishedActivity view={sessionsFoldView} activityEvents={activityEvents} foldSteps={foldSteps} />
    : undefined;
  // A part of a turn the User's next message joined (turnContinues): no
  // "Worked for" of its own, its steps folded into "N steps ›" (the User,
  // 2026-11-27), and a part with nothing in it is not drawn at all.
  const continued = message.role === "participant" && message.status === "done" && message.metadata?.turnContinues === true;
  if (isEmptyFinishedReply(message) && !props.sessionsWork?.length && !props.replyCount) return null;

  async function copyMessage(): Promise<void> {
    if (!canCopy) {
      return;
    }
    await navigator.clipboard.writeText(displayContent);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  const threadActions = showThreadActions && (replyCount > 0 || participantRequest) ? (
    <button type="button" className="chat-thread-pill" onClick={() => props.onOpenThread?.(message.id)}>
      {replyPreviewAvatars.length > 0 && (
        <span className="chat-thread-avatars" aria-hidden="true">
          {replyPreviewAvatars.map((entry) => (
            <Avatar className="chat-thread-avatar" spec={entry.avatar} tooltip={null} key={entry.id} />
          ))}
        </span>
      )}
      <span className="chat-thread-count">
        {replyCount > 0 ? `${replyCount} ${replyCount === 1 ? "reply" : "replies"}` : "Open request thread"}
      </span>
      {props.latestReplyAt && <small>Last reply {formatChatReplyDate(props.latestReplyAt)}</small>}
    </button>
  ) : null;

  function toggleReaction(emoji: string): void {
    if (!canReact) {
      return;
    }
    setReactionPickerOpen(false);
    props.onToggleReaction(message.id, emoji);
  }

  const reactAndReplyActions = (
    <>
      {canReact && (
        <Popover open={reactionPickerOpen} onOpenChange={setReactionPickerOpen}>
          <PopoverTrigger asChild>
            <IconButton
              size="xs"
              icon={SmileyIcon}
              label="Add reaction"
              tooltip="Add reaction"
            />
          </PopoverTrigger>
          <PopoverContent align="end" className="chat-reaction-popover">
            <div className="chat-reaction-picker" aria-label="Choose reaction">
              {CHAT_REACTION_EMOJIS.map((emoji) => (
                <button type="button" className="chat-reaction-option" onClick={() => toggleReaction(emoji)} key={emoji}>
                  {emoji}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
      {showThreadActions && (
        <IconButton
          size="xs"
          icon={ArrowBendUpLeftIcon}
          label="Reply in thread"
          tooltip="Reply in thread"
          onClick={() => props.onOpenThread?.(message.id)}
        />
      )}
    </>
  );

  const delivery = messageDelivery(message);
  const sessions = props.presentation === "sessions";
  return (
    <>
      <article data-message-id={message.id} data-presentation={props.presentation} className={`message chat-message ${choice ? "has-choice" : ""} ${message.role} ${props.selected ? "selected-thread-root" : ""} ${props.inThread ? "in-thread" : ""} ${isStreaming ? "is-running" : ""} ${delivery?.state === "unsent" ? "is-unsent" : ""} ${sessions ? "is-sessions" : ""}`}
        data-waiting={heldForUser ? "true" : undefined}>
        {sessions ? null : message.role === "participant" ? (
          <AgentAvatarWithDetails
            className="message-avatar"
            spec={avatar}
            contextUsage={props.contextUsage}
            sessionId={props.sessionId}
            handle={participant?.handle}
            compactDisabled={!canCompactParticipant(participantStatus)}
            compactContext={compactContext}
            onCompactParticipant={props.onCompactParticipant}
          />
        ) : (
          <Avatar className="message-avatar" spec={avatar} />
        )}
        <div className="message-body">
          {/* A running reply of the sessions view keeps the clean look: it is
              stopped from the composer (its button, or Stop beside Send). */}
          {!(sessions && isStreaming) && <div className={props.waitingRunId ? "message-actions is-waiting" : "message-actions"}>
            {sessions && !isStreaming && <ChatMessageHoverWhen createdAt={message.createdAt} />}
            {isStreaming && message.metadata?.runId && props.onStopRun && (
              <IconButton
                className="message-action-stop"
                size="xs"
                tone="danger"
                icon={XIcon}
                label="Stop response"
                tooltip="Stop response"
                onClick={() => props.onStopRun?.(message.metadata!.runId!)}
              />
            )}
            {hasProcessingTranscript && !sessionsFoldActivity && !repliedRows && (
              <IconButton
                size="xs"
                icon={processingTranscriptOpen ? CaretUpIcon : CaretDownIcon}
                label={processingTranscriptOpen ? "Hide full stream" : "Show full stream"}
                tooltip={processingTranscriptOpen ? "Hide full stream" : "Show full stream"}
                pressed={processingTranscriptOpen}
                onClick={() => props.activityDisclosure.toggleProcessingTranscript(message.id)}
              />
            )}
            {/* An Accord launch's text is the prompt for its lead, not hers to copy. */}
            {!accordLaunch && (
              <IconButton
                size="xs"
                icon={copied ? CheckCircleIcon : CopyIcon}
                label={copied ? "Copied" : "Copy message"}
                tooltip={copied ? "Copied" : "Copy message"}
                disabled={!canCopy}
                onClick={() => void copyMessage()}
              />
            )}
            {reactAndReplyActions}
            {props.waitingRunId && props.onStopRun && (
              <ChatWaitingMessageActions
                runId={props.waitingRunId}
                behindRunId={props.waitingBehindRunId}
                onTakeBack={props.onStopRun}
                onSendNow={props.onSendNow}
              />
            )}
          </div>}
          <ChatMessageMeta
            message={message}
            author={author}
            participant={participant}
            participantStatus={participantStatus}
            queued={Boolean(queuedBehind)}
            isStreaming={isStreaming}
            streamingStartedAt={streamingStartedAt}
            waitingForUser={heldForUser}
            sessions={sessions}
            authorLabel={props.authorLabel}
            authorMark={props.authorMark}
            inThread={props.inThread}
          />
          {/* One quiet "Worked for …" for every reply of the sessions view (a part its turn went on from: "N steps ›", and its tasks). */}
          {sessions && continued ? (sessionsFoldActivity || props.sessionsWork?.length ? (
            <div className="chat-turn-continues" data-testid="chat-turn-continues">
              {sessionsFoldActivity && <ChatStepsFold count={activityEvents.length}>{sessionsFoldActivity}</ChatStepsFold>}
              {props.sessionsWork?.length ? <ChatDelegationRows entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}</div>) : null)
          : (props.sessionsWork?.length || (sessions && (showWorkedRow || sessionsFoldActivity))) && !isStreaming
            ? <ChatWorkedFold workedMs={workedMs ?? undefined} entries={props.sessionsWork ?? NO_SESSIONS_WORK} participants={props.participants} onOpenTask={props.onOpenTask}
                activity={sessionsFoldActivity}
                stream={(hasProcessingTranscript && !repliedRows) || sessionsFoldActivity ? { open: processingTranscriptOpen, toggle: () => props.activityDisclosure.toggleProcessingTranscript(message.id) } : undefined} />
            : showWorkedRow && <WorkedRow workedMs={workedMs} />}
          {/* Every rendering of the content (streaming, transcript, final) knows its author. */}
          <FileLinkAuthorContext.Provider value={participant?.cloudRun || participant?.homeMachineId ? CLOUD_AUTHOR : LOCAL_AUTHOR}>
          <div className="message-content">
            {isStreaming && sessions ? (
              <ChatSessionsRunningReply
                since={queuedBehind ? undefined : streamingStartedAt}
                content={repliedRows ? "" : streamedContent}
                activityEvents={props.liveProgress?.activityEvents ?? (streamedActivityEvents.length > 0 ? streamedActivityEvents : activityEvents)}
                statusLabel={repliedRows && streamedContent?.trim() ? undefined : streamedRemoteRunStatus?.label}
                posts={interimPosts}
                attachments={allImageAttachments}
                conversationId={props.conversationId}
                foldSteps={foldSteps}
                waitingForUser={heldForUser}
                plan={repliedRows ? undefined : livePlan}
                tasks={props.sessionsWork?.length || repliedRows ? (
                  <>
                    {repliedRows}
                    {props.sessionsWork?.length ? <ChatDelegationRows bare entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}
                  </>
                ) : undefined}
              />
            ) : isStreaming ? (
              <StreamingContentWithInterimPosts
                activityDisclosure={props.activityDisclosure}
                content={streamedContent}
                activity={streamedActivity}
                activityEvents={streamedActivityEvents}
                statusLabel={streamedRemoteRunStatus?.label}
                conversationId={props.conversationId}
                posts={interimPosts}
                attachments={allImageAttachments}
                foldSteps={foldSteps}
                plan={livePlan}
              />
            ) : (
              <>
                {!repliedRows && !accordLaunch && finishedPlan && finishedPlan.length > 0 && <ChatPlanCard plan={finishedPlan} />}
                <ChatInterimPostList conversationId={props.conversationId} posts={interimPosts} attachments={allImageAttachments} />
                {hasProcessingTranscript && processingTranscriptOpen && processingTranscriptView && !sessionsFoldActivity && !repliedRows ? (
                  <ChatExpandedProcessingTranscript
                    activityDisclosure={props.activityDisclosure}
                    view={processingTranscriptView}
                    activityEvents={activityEvents}
                  />
                ) : accordLaunch ? (
                  <ChatAccordLaunchCard card={accordLaunch} participants={props.participants} />
                ) : continued && !sessions && activityEvents.length > 0 ? (
                  // The classic view's part its turn went on from: "N steps ›", which opens to its steps between its words.
                  <ChatStepsFold count={activityEvents.length} folded={<MarkdownText content={displayContent} />}>
                    <ChatInlineTranscript activityDisclosure={props.activityDisclosure} content={displayContent} activityEvents={activityEvents} />
                  </ChatStepsFold>
                ) : repliedRows ?? (
                  <MarkdownText
                    content={displayContent}
                    recognizedCommand={message.role === "user" ? message.metadata?.nativeCommand?.name : undefined}
                  />
                )}
              </>
            )}
          </div>
          {isStreaming && !sessions && props.sessionsWork?.length ? <ChatDelegationRows entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}
          {!isStreaming && message.metadata?.fileChanges?.files.length ? <FileChangesCard messageId={message.id} changes={message.metadata.fileChanges} /> : null}
          </FileLinkAuthorContext.Provider>
          {props.appToolApprovals && props.appToolApprovals.length > 0 && props.onRespondToAppToolApproval && (
            <div className="chat-message-embedded-approvals">
              <ChatAppToolApprovalList
                approvals={props.appToolApprovals}
                participants={props.participants ?? []}
                savedParticipants={props.savedParticipants ?? []}
                cliProviderHosts={props.cliProviderHosts ?? []}
                roles={props.roles ?? []}
                submittingIds={props.submittingApprovalIds ?? new Set<string>()}
                embedded
                onRespond={props.onRespondToAppToolApproval}
              />
            </div>
          )}
          {isStreaming && message.metadata?.cloudRunPreparation && !stopPending && (
            <div className="chat-cloud-preparation" role="status">
              <p title={message.metadata.cloudRunPreparation.message}>{message.metadata.cloudRunPreparation.message}</p>
              {message.metadata.cloudRunPreparation.authUrl && <CloudProviderAuth {...message.metadata.cloudRunPreparation} authUrl={message.metadata.cloudRunPreparation.authUrl} />}
            </div>
          )}
          {stopPending && (
            <div className="chat-queued-badge">
              <span>{machineStopPendingText(stopPending.machineName)}</span>
            </div>
          )}
          {isStreaming && message.metadata?.machinePending && !stopPending && (
            <div className="chat-queued-badge">
              <span>{machineWaitingText(message.metadata.machinePending.machineName, message.metadata.machinePending.reason)}</span>
            </div>
          )}
          {repoFileMentions.length > 0 && (
            <div className="repo-file-reference-footer">
              <FileTextIcon size={14} />
              <span>Referenced: {repoFileMentions.map((mention) => mention.path).join(", ")}</span>
            </div>
          )}
          {skillMentions.length > 0 && !accordLaunch && (
            <div className="repo-file-reference-footer skill-reference-footer">
              <ListChecksIcon size={14} />
              <span>Skills: {skillMentions.map((mention) => `${mention.displayName} (${mention.variants.map((variant) => providerLabel(variant.providerKind)).join(", ")})`).join(", ")}</span>
            </div>
          )}
          {imageAttachments.length > 0 && (
            <ChatImageAttachmentStrip conversationId={props.conversationId} attachments={imageAttachments} />
          )}
          {fileAttachments.length > 0 && (
            <ChatFileAttachmentStrip conversationId={props.conversationId} attachments={fileAttachments} />
          )}
          <ChatMessageRefusal delivery={delivery} />
          <ChatMessageReactionList reactions={reactionEntries} onToggleReaction={toggleReaction} />
          {participantRequests.map((request) => (
            <div className={`chat-approval-note ${participantRequestNoteClass(request)}`} key={request.id}>
              {isNegativeParticipantRequestStatus(request.status) && <WarningIcon size={14} aria-hidden />}
              <span>{appText(participantRequestStatusLabel(request))}</span>
              {request.source === "inferred" && <StatusBadge tone="neutral">inferred request</StatusBadge>}
            </div>
          ))}
          {approved.length > 0 && (
            <div className="chat-approval-note">
              <span>{appText(`Approved: ${approved.map((mention) => chatParticipantReference(mention.targetHandle)).join(", ")}`)}</span>
              {canContinueRequester && (
                <Button variant="outline" size="sm" onClick={() => props.onApproveMentions(message.id, [], true)}>
                  <ArrowsClockwiseIcon size={15} />
                  {authorName ? `Continue ${authorName}` : "Continue"}
                </Button>
              )}
            </div>
          )}
          {mentionAnswered && <div className="chat-queued-badge"><span>{machineAnswerPendingText(mentionAnswered.machineName)}</span></div>}
          {pending.length > 0 && (
            <div className="chat-approval-box">
              <div className="chat-approval-title-block">
                <strong>{mentionApprovalTitle}</strong>
                <span>{mentionApprovalDescription}</span>
              </div>
              <div className="chat-approval-actions">
                <Button variant="outline" size="sm" onClick={() => props.onApproveMentions(message.id, allPendingIds, continuationRequested)}>
                  <CheckCircleIcon size={16} />
                  {approvePendingLabel}
                </Button>
                {continuationRequested && (
                  <Button variant="outline" size="sm" onClick={() => props.onApproveMentions(message.id, allPendingIds, false)}>
                    Approve mentions
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => props.onRejectMentions(message.id, allPendingIds)}>
                  Reject
                </Button>
                {pending.map((mention) => (
                  <Button
                    variant="outline" size="sm"
                    onClick={() => props.onApproveMentions(message.id, [mention.targetParticipantId], false)}
                    key={mention.targetParticipantId}
                  >
                    {appText(`Ask ${chatParticipantReference(mention.targetHandle)}`)}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {!choice && threadActions}
        </div>
      </article>
      {choice && (
        <div className={`chat-choice-row ${props.inThread ? "in-thread" : ""} ${sessions ? "is-sessions" : ""}`}>
          <span aria-hidden="true" />
          <div className="chat-choice-row-body">
            <ChatChoiceCard
              choice={choice}
              requesterLabel={author}
              submitting={props.submittingChoiceIds?.has(choice.id) === true}
              onConfirm={(response) => props.onRespondToChoice(message.id, choice.id, response)}
            />
            {choiceAnswered && <div className="chat-queued-badge"><span>{machineAnswerPendingText(choiceAnswered.machineName)}</span></div>}
            {threadActions}
          </div>
        </div>
      )}
    </>
  );
});

function participantRequestNoteClass(request: ChatParticipantRequestBatch): string {
  return `is-${request.status.replace(/_/g, "-")}`;
}

function isNegativeParticipantRequestStatus(status: ChatParticipantRequestBatch["status"]): boolean {
  return status === "denied" || status === "failed";
}

/** An answer's row while it is written: the first line streamed so far, read
 *  by the view's mention rule as its finished line is; before anything has
 *  streamed here, the line its saved copy has. */
function withLiveReplyLine(entry: SessionsReplyEntry, content: string, words: (text: string) => string): SessionsReplyEntry {
  const first = firstTextLine(content);
  const line = first ? words(first) : undefined;
  return line && line !== entry.line ? { ...entry, line } : entry;
}
