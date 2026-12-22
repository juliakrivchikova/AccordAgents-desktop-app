import { CloudProviderAuth } from "../cloud-provider-auth";
import { statusShownAsLine } from "./chat-sessions-activity";
import { ChatMessageRefusal } from "./chat-message-refusal";
import { WarningIcon, FileTextIcon, ListChecksIcon } from "@phosphor-icons/react";
import { machineStopPendingText, machineWaitingText } from "../../../shared/machineWaitingText";
import { splitPickedElements, type PickedElement } from "../../../shared/pickedElements";
import type { ChatParticipantRequestBatch } from "../../../shared/types";
import { participantRequestStatusLabel, providerLabel } from "./chat-conversation-data";
import { ChatImageAttachmentStrip } from "./chat-image-attachments";
import { ChatFileAttachmentStrip } from "./chat-file-attachments";
import { ChatMessageReactionList } from "./chat-message-reactions";
import { StatusBadge } from "../primitives";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";

export function ChatMessageFooter({ props, d, appText, toggleReaction }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
  appText: (text: string) => string;
  toggleReaction: (emoji: string) => void;
}): JSX.Element {
  const { message } = props;
  const pickedElements = message.role === "user" ? splitPickedElements(message.content).elements : NO_ELEMENTS;
  const { accordLaunch, isStreaming, participantRequests, skillMentions, repoFileMentions, imageAttachments, fileAttachments, stopPending, reactionEntries, delivery } = d;
  // Waiting for its machine shows until the reply shows a line of its own,
  // and never again after it: a bare bubble between the two lines made the
  // timeline below it shake (the User, 2026-12-21).
  if (isStreaming && message.metadata?.machinePending && !OWN_LINE_SHOWN.has(message.id) && replyShowsOwnLine(d)) {
    OWN_LINE_SHOWN.add(message.id);
    if (OWN_LINE_SHOWN.size > 500) OWN_LINE_SHOWN.delete(OWN_LINE_SHOWN.values().next().value!);
  }
  const machinePending = isStreaming && !OWN_LINE_SHOWN.has(message.id) && !stopPending && !d.queuedBehind && !d.heldForUser && !message.metadata?.cloudRunPreparation
    ? message.metadata?.machinePending : undefined;
  return (
        <>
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
          {machinePending && (
            <div className="chat-queued-badge">
              <span>{machineWaitingText(machinePending.machineName, machinePending.reason)}</span>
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
          {imageAttachments.length + pickedElements.length > 0 && (
            <ChatImageAttachmentStrip conversationId={props.conversationId} attachments={imageAttachments} elements={pickedElements} />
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
        </>
  );
}

const NO_ELEMENTS: PickedElement[] = [];

/** Replies that showed a line of their own in this window: kept across a
 *  remount (scrolling, another chat opened and back), so their wait never
 *  shows again. */
const OWN_LINE_SHOWN = new Set<string>();

/** Whether the running reply shows a line of its own: a step, its words, a
 *  post, its plan, or where its run stands (as ChatSessionsRunningReply shows it). */
function replyShowsOwnLine(d: ChatMessageDerived): boolean {
  return d.liveActivityEvents.length > 0 || Boolean(d.streamedContent?.trim()) || d.interimPosts.length > 0 || Boolean(d.livePlan?.length) ||
    statusShownAsLine(d.streamedRemoteRunStatus?.label);
}

export function participantRequestNoteClass(request: ChatParticipantRequestBatch): string {
  return `is-${request.status.replace(/_/g, "-")}`;
}

export function isNegativeParticipantRequestStatus(status: ChatParticipantRequestBatch["status"]): boolean {
  return status === "denied" || status === "failed";
}
