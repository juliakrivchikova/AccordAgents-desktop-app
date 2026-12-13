import { memo, useContext, useState } from "react";
import { DeferredPopups } from "@/components/ui/deferred-popups";
import { useMessageLiveProgress } from "../../app/progress-store";
import type { ChatParticipant, ChatParticipantConfig, ChatRoleConfig, CliProviderHost } from "../../../shared/types";
import { isEmptyFinishedReply } from "../../../shared/turnContinues";
import { canCompactParticipant } from "../../../shared/chatParticipantStatus";
import { machineAnswerPendingText } from "../../../shared/machineWaitingText";
import { formatChatReplyDate } from "./chat-conversation-data";
import { ChatArtifactNoteCard, artifactNoteCardForMessage } from "./chat-artifact-note-card";
import { ChatTurnFinishedNote } from "./chat-turn-finished-note";
import { ChatUrgentAlertCard } from "./chat-urgent-alert-card";
import { urgentAlertOfMessage } from "../../../shared/urgentAlerts";
import { taskNoticeOfMessage } from "../../../shared/tasks";
import { ChatTaskNoticeCard } from "./chat-task-notice-card";
import { ChatAccordClosedLine } from "./chat-accord-closed-line";
import { accordClosedLaunchId } from "../../../shared/accordProgress";
import { turnFinishedNoteOf } from "../../../shared/turnFinishedNoteSource";
import { ChatMemberStopLine } from "./chat-member-stop-line";
import { ChatCompactionLine } from "./chat-compaction-line";
import { ChatChoiceCard } from "./chat-choice-card";
import { ChatMessageMeta } from "./chat-message-meta";
import { ChatMembersWaitingForUserContext } from "./use-chat-work-held";
import { Avatar } from "../avatar/avatar";
import { FileLinkAuthorContext } from "../files/file-panel-context";
import { FileChangesCard } from "../files/file-changes-card";
import { AgentAvatarWithDetails } from "../content/participant-hover-card";
import { WorkedRow } from "./chat-worked-row";
import { ChatDelegationRows, ChatWorkedFold } from "./chat-delegation-fold";
import { ChatStepsFold } from "./chat-live-steps";
import { sessionsCompactionLineOf } from "../../../shared/mainSession";
import { type SessionsTaskEntry } from "../../../shared/mainSessionView";
import { ChatAppToolApprovalList } from "./chat-app-tool-approvals";
import { useSessionsViewLabel, useSessionsViewNames, useSessionsViewText } from "./chat-sessions-links";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import { deriveChatMessage } from "./chat-message-derived";
import { ChatMessageActionsBar } from "./chat-message-actions-bar";
import { ChatMessageContent } from "./chat-message-content";
import { ChatMessageFooter } from "./chat-message-footer";
import { ChatMessageMentionApprovals } from "./chat-message-mention-approvals";

declare global {
  interface Window {
    __accordAgentsChatMessageRenderProbe?: (messageId: string, role: string, status?: string) => void;
  }
}

export type { ChatChoiceResponse } from "./chat-message-item-props";

// A cloud member's file links name files on its machine (see FileLinkAuthorContext).
const CLOUD_AUTHOR = { cloud: true };
const LOCAL_AUTHOR = { cloud: false };
const NO_SESSIONS_WORK: readonly SessionsTaskEntry[] = [];
const NO_PARTICIPANTS: ChatParticipant[] = [];
const NO_SAVED_PARTICIPANTS: ChatParticipantConfig[] = [];
const NO_CLI_HOSTS: CliProviderHost[] = [];
const NO_ROLES: ChatRoleConfig[] = [];
const NO_SUBMITTING_IDS: ReadonlySet<string> = new Set();

export const ChatMessageItem = memo(function ChatMessageItem(props: ChatMessageItemProps): JSX.Element | null {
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
  const storeLiveProgress = useMessageLiveProgress(
    props.liveProgress === undefined && message.status === "pending" && message.role === "participant"
      ? message.id
      : undefined
  );
  const effectiveProps = storeLiveProgress !== undefined ? { ...props, liveProgress: storeLiveProgress } : props;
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
  const d = deriveChatMessage(effectiveProps, membersHeld, sessionsNames);
  const {
    processingTranscriptOpen, author, isStreaming, heldForUser, displayContent, repliedRows,
    streamingStartedAt, participant, participantStatus, choice, choiceAnswered, participantRequest,
    activityEvents, queuedBehind, workedMs, showWorkedRow, showThreadActions, avatar, replyCount,
    replyPreviewAvatars, canCopy, canReact, compactContext, hasProcessingTranscript, sessionsFoldActivity, sessionsFoldWords,
    continued, delivery, sessions
  } = d;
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

  return (
    <>
      {/* The toolbar's tooltips and picker mount when the pointer or focus comes to the row. */}
      <DeferredPopups>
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
          {!(sessions && isStreaming) && (
            <ChatMessageActionsBar
              props={effectiveProps}
              d={d}
              copied={copied}
              copyMessage={copyMessage}
              reactionPickerOpen={reactionPickerOpen}
              setReactionPickerOpen={setReactionPickerOpen}
              toggleReaction={toggleReaction}
            />
          )}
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
              {sessionsFoldActivity && <ChatStepsFold count={activityEvents.length} folded={sessionsFoldWords}>{sessionsFoldActivity}</ChatStepsFold>}
              {props.sessionsWork?.length ? <ChatDelegationRows entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}</div>) : null)
          : (props.sessionsWork?.length || (sessions && (showWorkedRow || sessionsFoldActivity))) && !isStreaming
            ? <ChatWorkedFold workedMs={workedMs ?? undefined} entries={props.sessionsWork ?? NO_SESSIONS_WORK} participants={props.participants} onOpenTask={props.onOpenTask}
                activity={sessionsFoldActivity} words={sessionsFoldWords}
                stream={(hasProcessingTranscript && !repliedRows) || sessionsFoldActivity ? { open: processingTranscriptOpen, toggle: () => props.activityDisclosure.toggleProcessingTranscript(message.id) } : undefined} />
            : showWorkedRow && <WorkedRow workedMs={workedMs!} />}
          {/* Every rendering of the content (streaming, transcript, final) knows its author. */}
          <FileLinkAuthorContext.Provider value={participant?.cloudRun || participant?.homeMachineId ? CLOUD_AUTHOR : LOCAL_AUTHOR}>
          <ChatMessageContent props={effectiveProps} d={d} />
          {isStreaming && !sessions && props.sessionsWork?.length ? <ChatDelegationRows entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}
          {!isStreaming && message.metadata?.fileChanges?.files.length ? <FileChangesCard messageId={message.id} changes={message.metadata.fileChanges} /> : null}
          </FileLinkAuthorContext.Provider>
          {props.appToolApprovals && props.appToolApprovals.length > 0 && props.onRespondToAppToolApproval && (
            <div className="chat-message-embedded-approvals">
              <ChatAppToolApprovalList
                approvals={props.appToolApprovals}
                participants={props.participants ?? NO_PARTICIPANTS}
                savedParticipants={props.savedParticipants ?? NO_SAVED_PARTICIPANTS}
                cliProviderHosts={props.cliProviderHosts ?? NO_CLI_HOSTS}
                roles={props.roles ?? NO_ROLES}
                submittingIds={props.submittingApprovalIds ?? NO_SUBMITTING_IDS}
                embedded
                onRespond={props.onRespondToAppToolApproval}
              />
            </div>
          )}
          <ChatMessageFooter props={effectiveProps} d={d} appText={appText} toggleReaction={toggleReaction} />
          <ChatMessageMentionApprovals props={effectiveProps} d={d} appText={appText} authorName={nameOf(author)} />
          {!choice && threadActions}
        </div>
      </article>
      </DeferredPopups>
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
