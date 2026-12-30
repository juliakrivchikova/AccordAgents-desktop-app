import { messageDelivery } from "../../../shared/messageDelivery";
import { CHAT_REACTION_EMOJIS } from "../../../shared/chatReactions";
import { chatProcessingTranscriptView, chatProcessingTranscriptViewHasHidden } from "../../../shared/processingTranscript";
import { replyAnswerSplit } from "../../../shared/liveReplyOrder";
import { remoteRunStreamingActivityEvents, remoteRunStreamingContent, remoteRunStreamingStartedAt } from "../../../shared/remoteRunStreaming";
import { chatDisplayContent, chatMessageRepoFileMentions, chatMessageSkillMentions } from "./chat-conversation-data";
import { accordLaunchCardForMessage } from "./chat-accord-launch-card";
import { chatMessageCards } from "./chat-server-card";
import { chatMessageFileAttachments } from "./chat-message-metadata";
import { chatReplyPictures } from "./chat-interim-posts";
import { placedReplyCardEvents } from "./chat-reply-cards";
import { chatReplyPreviewAvatars } from "./chat-reply-preview";
import { avatarForMessage } from "../avatar/avatar";
import { type ParticipantCompactContext } from "../content/participant-hover-card";
import { CHAT_ASSISTANT_ROLE_ID, authorForMessage } from "../conversation/conversation-display";
import type { ChatParticipantRosterStatus } from "./chat-participant-menu";
import { ChatRepliedRows } from "./chat-delegation-fold";
import { ChatSessionsFinishedTurn, sessionsReplyHasActivity } from "./chat-sessions-activity";
import { mainSessionMemberOf, withoutLeadingMention } from "../../../shared/mainSession";
import { firstTextLine, type SessionsReplyEntry } from "../../../shared/mainSessionView";
import { sessionsMentionText, sessionsViewReplyText } from "../../../shared/sessionsViewText";
import { appSentence, t, tMessage } from "@/renderer/lib/i18n";
import type { ChatAgentActivityEvent } from "../../../shared/types";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { useSessionsViewNames } from "./chat-sessions-links";

const NO_ACTIVITY_EVENTS: ChatAgentActivityEvent[] = [];

export function deriveChatMessage(
  props: ChatMessageItemProps,
  membersHeld: ReadonlyMap<string, string>,
  sessionsNames: ReturnType<typeof useSessionsViewNames>
) {
  const { message } = props;
  const accordLaunch = accordLaunchCardForMessage(message);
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
      ? sessionsViewReplyText(rawDisplayContent, message.participantLabel ?? props.participants?.find((item) => item.id === message.participantId)?.handle, sessionsNames, tMessage)
      : message.metadata?.importNotice ? t(appSentence(rawDisplayContent)) : rawDisplayContent;
  const streamedRemoteRunStatus = props.liveProgress?.remoteRunStatus ?? message.metadata?.remoteRunStatus;
  const streamedContent = remoteRunStreamingContent({
    isStreaming,
    appMessageSource: message.metadata?.appMessageSource,
    remoteRunStatus: streamedRemoteRunStatus,
    livePartialContent: props.liveProgress?.partialContent,
    displayContent
  });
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
  const participantRequest = message.metadata?.participantRequest;
  const participantRequests = [
    ...(participantRequest ? [participantRequest] : []),
    ...(props.inferredParticipantRequests ?? [])
  ];
  const skillMentions = chatMessageSkillMentions(message);
  const repoFileMentions = chatMessageRepoFileMentions(message);
  const { posts: interimPosts, all: allImageAttachments, own: imageAttachments } = chatReplyPictures(message);
  const fileAttachments = chatMessageFileAttachments(message);
  const processingTranscript = message.metadata?.processingTranscript;
  const activityEvents = message.metadata?.activityEvents ?? NO_ACTIVITY_EVENTS;
  // Its steps as drawn: with the answered cards its turn asked among them.
  const placedActivityEvents = placedReplyCardEvents(activityEvents, props.replyCards);
  const liveActivityEvents = placedReplyCardEvents(
    props.liveProgress?.activityEvents ?? (streamedActivityEvents.length > 0 ? streamedActivityEvents : activityEvents),
    props.replyCards
  );
  const placedStreamedActivityEvents = placedReplyCardEvents(streamedActivityEvents, props.replyCards);
  // An answer to a member while it is written: its turn's words and steps
  // are drawn like any reply's, and its row's line is the first line of what
  // has streamed since its newest step, card or post (replyAnswerSplit).
  const liveSplit = props.sessionsReplied && isStreaming
    ? replyAnswerSplit(streamedContent ?? "", [...liveActivityEvents, ...interimPosts])
    : undefined;
  const replied = props.sessionsReplied && liveSplit
    ? withLiveReplyLine(props.sessionsReplied, liveSplit.answer, (text) => sessionsNames ? sessionsMentionText(text, sessionsNames) : text)
    : props.sessionsReplied;
  const repliedRows = replied && props.presentation === "sessions"
    ? <ChatRepliedRows entries={[replied]} participants={props.participants} onOpen={props.onOpenReply} />
    : undefined;
  const processingTranscriptView = !isStreaming && processingTranscript ? chatProcessingTranscriptView(processingTranscript.content, displayContent, {
    retainedStart: processingTranscript.retainedStart,
    truncated: processingTranscript.truncated,
    omittedActivityEventCount: processingTranscript.omittedActivityEventCount,
    rawFinalContent: message.content
  }) : undefined;
  // Queued here (queuedBehind) or, for a member on a machine, by its own word (turnQueued), as on the phone.
  const queuedBehind = isStreaming ? message.metadata?.queuedBehind ?? (message.metadata?.turnQueued ? { handle: participant?.handle ?? "" } : undefined) : undefined;
  const stopPending = isStreaming ? message.metadata?.stopPending : undefined;
  const workedMs = typeof message.metadata?.workedMs === "number" && Number.isFinite(message.metadata.workedMs) && message.metadata.workedMs >= 0
    ? message.metadata.workedMs
    : undefined;
  const showWorkedRow = message.role === "participant" && message.status === "done" && workedMs != null && !isStreaming;
  const showThreadActions = !props.inThread && message.role !== "system" && Boolean(props.onOpenThread);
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
  const sessionsFoldView = hasProcessingTranscript ? processingTranscriptView : undefined;
  const foldSteps = participant?.kind === "claude-code";
  // A finished reply of the sessions view draws its turn before its final
  // text in place: its words, and each block of steps between them as one
  // folded line that opens alone (the User, 2026-12-13).
  const sessionsTurn = props.presentation === "sessions" && !isStreaming && sessionsReplyHasActivity(placedActivityEvents, sessionsFoldView)
    ? <ChatSessionsFinishedTurn view={sessionsFoldView} activityEvents={placedActivityEvents} foldSteps={foldSteps} />
    : undefined;
  // A part of a turn the next message joined (turnContinues): its steps are
  // folded into "N steps ›" (the User, 2026-11-27), and a part with nothing
  // in it is not drawn at all.
  const continued = message.role === "participant" && message.status === "done" && message.metadata?.turnContinues === true;
  const delivery = messageDelivery(message);
  const sessions = props.presentation === "sessions";
  // An answer to a member is a "Replied" row, which says to whom itself.
  const handledMemberIds = sessions && !repliedRows ? message.metadata?.handledMemberIds : undefined;
  return {
    accordLaunch, processingTranscriptOpen, author, isStreaming, heldForUser, mainSessionHandle,
    rawDisplayContent, displayContent, streamedRemoteRunStatus, streamedContent, replied, repliedRows, liveSplit,
    streamingStartedAt, streamedActivity, streamedActivityEvents, livePlan, finishedPlan, participant,
    participantStatus, choice, choiceAnswered, mentionAnswered, participantRequest, participantRequests,
    skillMentions, repoFileMentions, interimPosts, allImageAttachments, imageAttachments, fileAttachments,
    processingTranscript, activityEvents, placedActivityEvents, liveActivityEvents, placedStreamedActivityEvents, processingTranscriptView, queuedBehind, stopPending, workedMs,
    showWorkedRow, showThreadActions, avatar, replyCount, replyPreviewAvatars, canCopy,
    canReact, compactContext, reactionEntries, hasProcessingTranscript, sessionsFoldView, foldSteps,
    sessionsTurn, continued, delivery, sessions, handledMemberIds
  };
}

export type ChatMessageDerived = ReturnType<typeof deriveChatMessage>;

/** An answer's row while it is written: the first line streamed so far, read
 *  by the view's mention rule as its finished line is; before anything has
 *  streamed here, the line its saved copy has. */
function withLiveReplyLine(entry: SessionsReplyEntry, content: string, words: (text: string) => string): SessionsReplyEntry {
  const first = firstTextLine(content);
  const line = first ? words(first) : undefined;
  return line && line !== entry.line ? { ...entry, line } : entry;
}
