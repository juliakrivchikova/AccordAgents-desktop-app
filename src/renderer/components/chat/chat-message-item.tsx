import { memo, useContext, useState } from "react";
import { DeferredPopups } from "@/components/ui/deferred-popups";
import { t, useLocale } from "@/renderer/lib/i18n";
import { useMessageLiveProgress } from "../../app/progress-store";
import { isEmptyFinishedReply } from "../../../shared/turnContinues";
import { canCompactParticipant } from "../../../shared/chatParticipantStatus";
import { ChatTime } from "./chat-time";
import { ChatArtifactNoteCard, artifactNoteCardForMessage } from "./chat-artifact-note-card";
import { ChatTurnFinishedNote } from "./chat-turn-finished-note";
import { ChatUrgentAlertCard } from "./chat-urgent-alert-card";
import { urgentAlertOfMessage } from "../../../shared/urgentAlerts";
import { taskNoticeOfMessage } from "../../../shared/tasks";
import { ChatTaskNoticeCard } from "./chat-task-notice-card";
import { crossChatOfMessage } from "../../../shared/crossChat";
import { ChatCrossChatCard } from "./chat-cross-chat-card";
import { ChatScriptPostLine } from "./chat-script-post-line";
import { ChatAccordClosedLine } from "./chat-accord-closed-line";
import { accordClosedLaunchId } from "../../../shared/accordProgress";
import { turnFinishedNoteOf } from "../../../shared/turnFinishedNoteSource";
import { ChatMemberStopLine } from "./chat-member-stop-line";
import { ChatProviderSwitchLine } from "./chat-provider-switch-line";
import { ChatCompactionLine } from "./chat-compaction-line";
import { ChatChoiceCard } from "./chat-choice-card";
import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { ChatMessageMeta } from "./chat-message-meta";
import { ChatMembersWaitingForUserContext } from "./use-chat-work-held";
import { Avatar } from "../avatar/avatar";
import { FileLinkAuthorContext } from "../files/file-panel-context";
import { FileChangesCard } from "../files/file-changes-card";
import { CommentableReply } from "../comments/reply-text";
import { AgentAvatarWithDetails } from "../content/participant-hover-card";
import { WorkedRow } from "./chat-worked-row";
import { ChatDelegationRows, ChatWorkedFold } from "./chat-delegation-fold";
import { ChatHandledFrom } from "./chat-handled-from";
import { mainSessionMemberOf, sessionsCompactionLineOf } from "../../../shared/mainSession";
import { type SessionsTaskEntry } from "../../../shared/sessionsTaskEntries";
import { useSessionsViewLabel, useSessionsViewNames, useSessionsViewText } from "./chat-sessions-links";
import type { ChatParticipant } from "../../../shared/types";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import { deriveChatMessage } from "./chat-message-derived";
import { chatOpenedSitesOf } from "../../../shared/openedSites";
import { OpenedSites } from "../browser/opened-sites";
import { ChatReplyCardsProvider } from "./chat-reply-cards";
import { ChatMessageActionsBar } from "./chat-message-actions-bar";
import { ChatMessageContent } from "./chat-message-content";
import { ChatMessageFooter } from "./chat-message-footer";
import { ChatMessageMentionApprovals } from "./chat-message-mention-approvals";
import { ChatQueuedMessageEditor, ChatQueueSendAll } from "./chat-queue";
import { useQueueEditOf } from "./use-queued-message-edit";
import { MessageChatContext } from "./listed-chats-context";

declare global {
  interface Window {
    __accordAgentsChatMessageRenderProbe?: (messageId: string, role: string, status?: string) => void;
  }
}

export type { ChatChoiceResponse } from "./chat-message-item-props";

// A cloud member's file links name files on its machine (see FileLinkAuthorContext).
const CLOUD_AUTHOR = { cloud: true };
const LOCAL_AUTHOR = { cloud: false };
const machineAuthors = new Map<string, { cloud: true; machineId: string }>();
/** One object for each machine: the content it is around is not drawn again for nothing. */
function linkAuthor(participant: ChatParticipant | undefined): { cloud: boolean; machineId?: string } {
  const machineId = participant?.homeMachineId;
  if (!machineId) return participant?.cloudRun ? CLOUD_AUTHOR : LOCAL_AUTHOR;
  const author = machineAuthors.get(machineId) ?? { cloud: true, machineId };
  machineAuthors.set(machineId, author);
  return author;
}
const NO_SESSIONS_WORK: readonly SessionsTaskEntry[] = [];
const QUEUED_TITLE = "Waits until the current reply finishes.";

export const ChatMessageItem = memo(function ChatMessageItem(props: ChatMessageItemProps): JSX.Element {
  useLocale();
  const { message } = props;
  const handle = props.participants?.find(({ id }) => id === message.participantId)?.handle ?? message.participantLabel?.replace(/^@/, "");
  return (
    <MessageChatContext.Provider value={props.conversationId}>
      <CommentableReply message={message} handle={handle}><ChatMessageRow {...props} /></CommentableReply>
    </MessageChatContext.Provider>
  );
});

function ChatMessageRow(props: ChatMessageItemProps): JSX.Element | null {
  useLocale();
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
  const queueEdit = useQueueEditOf(message.id);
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
      <ChatTaskNoticeCard message={message} conversationId={props.conversationId} notice={taskNotice} waiting={props.waiting}
        onStopRun={props.onStopRun} onSendNow={props.onSendNow} />
    );
  }
  const crossChat = crossChatOfMessage(message);
  if (crossChat) {
    return <ChatCrossChatCard message={message} notice={crossChat} waiting={props.waiting} onStopRun={props.onStopRun} onSendNow={props.onSendNow} />;
  }
  if (props.presentation === "sessions" && message.role === "script") {
    return (
      <ChatScriptPostLine message={message} mainSessionHandle={mainSessionMemberOf(props.participants ?? [])?.handle}
        waiting={props.waiting} onStopRun={props.onStopRun} onSendNow={props.onSendNow} />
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
  if (message.role === "system" && message.metadata?.providerSwitch) {
    return <ChatProviderSwitchLine message={message} />;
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
    streamingStartedAt, participant, participantStatus, choice: choiceOfMessage, choiceAnswered, participantRequest,
    queuedBehind, workedMs, showWorkedRow, showThreadActions, avatar, replyCount,
    replyPreviewAvatars, canCopy, canReact, compactContext, hasProcessingTranscript, sessionsTurn,
    continued, delivery, sessions, handledMemberIds
  } = d;
  // A choice still waiting for her answer is pinned above the composer
  // (shared/awaitingItems.ts): nothing stands here until it is answered.
  const choice = choiceOfMessage && !isWaitingChoice(message) ? choiceOfMessage : undefined;
  if (isEmptyFinishedReply(message) && !props.sessionsWork?.length && !props.replyCount) return null;

  async function copyMessage(): Promise<void> {
    if (!canCopy) {
      return;
    }
    await navigator.clipboard.writeText(displayContent);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }


  const openedSites = chatOpenedSitesOf(message);
  // What stands under "Worked for …": whose message the turn handled, then its words and steps.
  const turn = handledMemberIds ? <><ChatHandledFrom memberIds={handledMemberIds} />{sessionsTurn}</> : sessionsTurn;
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
        {replyCount > 0 ? (replyCount === 1 ? t("1 reply") : t("{count} replies", { count: replyCount })) : t("Open request thread")}
      </span>
      {props.latestReplyAt && <small>{t("Last reply")} <ChatTime at={props.latestReplyAt} /></small>}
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
    <ChatReplyCardsProvider item={effectiveProps}>
      {/* The toolbar's tooltips and picker mount when the pointer or focus comes to the row. */}
      <DeferredPopups>
      <article data-message-id={message.id} data-presentation={props.presentation} className={`message chat-message ${choice ? "has-choice" : ""} ${message.role} ${props.selected ? "selected-thread-root" : ""} ${props.inThread ? "in-thread" : ""} ${isStreaming ? "is-running" : ""} ${delivery?.state === "unsent" ? "is-unsent" : ""} ${sessions ? "is-sessions" : ""} ${props.queued ? "is-queued" : ""} ${queueEdit ? "is-editing" : ""}`}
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
        <div className="message-body" title={props.queued && !queueEdit ? t(QUEUED_TITLE) : undefined}>
          {/* A running reply of the sessions view keeps the clean look: it is
              stopped from the composer (its button, or Stop beside Send). */}
          {!(sessions && isStreaming) && !queueEdit && (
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
          {/* One quiet "Worked for …" for every reply of the sessions view, then its turn in place: its words and each block of its steps as a folded line of its own. A part its turn went on from says its own time (the User, 2026-12-26; one from before that has none), and its tasks stay open. */}
          {sessions && continued ? (showWorkedRow || turn || props.sessionsWork?.length ? (
            <div className="chat-turn-continues" data-testid="chat-turn-continues">
              {showWorkedRow ? <ChatWorkedFold workedMs={workedMs!} entries={NO_SESSIONS_WORK} turn={turn} /> : turn}
              {props.sessionsWork?.length ? <ChatDelegationRows entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}</div>) : null)
          : (props.sessionsWork?.length || (sessions && (showWorkedRow || turn))) && !isStreaming
            ? <ChatWorkedFold workedMs={workedMs ?? undefined} entries={props.sessionsWork ?? NO_SESSIONS_WORK} participants={props.participants} onOpenTask={props.onOpenTask}
                turn={turn}
                stream={hasProcessingTranscript && !repliedRows && !sessionsTurn ? { open: processingTranscriptOpen, toggle: () => props.activityDisclosure.toggleProcessingTranscript(message.id) } : undefined} />
            : showWorkedRow && <WorkedRow workedMs={workedMs!} />}
          {/* Every rendering of the content (streaming, transcript, final) knows its author. */}
          <FileLinkAuthorContext.Provider value={linkAuthor(participant)}>
          {queueEdit
            ? <ChatQueuedMessageEditor key={queueEdit.phase === "holding" ? "holding" : "open"} edit={queueEdit} original={message.content} />
            : <ChatMessageContent props={effectiveProps} d={d} />}
          {isStreaming && !sessions && props.sessionsWork?.length ? <ChatDelegationRows entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}
          {!isStreaming && message.metadata?.fileChanges?.files.length ? <FileChangesCard messageId={message.id} changes={message.metadata.fileChanges} /> : null}
          {!isStreaming && props.conversationId && openedSites.length > 0 && <OpenedSites conversationId={props.conversationId} sites={openedSites} />}
          </FileLinkAuthorContext.Provider>
          <ChatMessageFooter props={effectiveProps} d={d} appText={appText} toggleReaction={toggleReaction} />
          <ChatMessageMentionApprovals props={effectiveProps} d={d} appText={appText} authorName={nameOf(author)} />
          {!choice && threadActions}
        </div>
        {props.queued?.sendAll && props.onSendNow && !queueEdit && <ChatQueueSendAll sendAll={props.queued.sendAll} onSendNow={props.onSendNow} />}
      </article>
      </DeferredPopups>
      {choice && (
        <div className={`chat-choice-row ${props.inThread ? "in-thread" : ""} ${sessions ? "is-sessions" : ""}`}>
          <span aria-hidden="true" />
          <div className="chat-choice-row-body">
            <ChatChoiceCard
              choice={choice}
              conversationId={props.conversationId}
              requesterLabel={author}
              submitting={props.submittingChoiceIds?.has(choice.id) === true}
              onConfirm={(response) => props.onRespondToChoice(message.id, choice.id, response)}
            />
            {choiceAnswered && <div className="chat-queued-badge"><span>{t("Answer saved. Waiting for {machine} to confirm it.", { machine: choiceAnswered.machineName })}</span></div>}
            {threadActions}
          </div>
        </div>
      )}
    </ChatReplyCardsProvider>
  );
}
