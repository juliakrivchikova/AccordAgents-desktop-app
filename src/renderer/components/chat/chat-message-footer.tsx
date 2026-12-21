import { useRef } from "react";
import { CloudProviderAuth } from "../cloud-provider-auth";
import { ChatMessageRefusal } from "./chat-message-refusal";
import { WarningIcon, FileTextIcon, ListChecksIcon } from "@phosphor-icons/react";
import { machineStopPendingText, machineWaitingText } from "../../../shared/machineWaitingText";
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
  const { accordLaunch, isStreaming, participantRequests, skillMentions, repoFileMentions, imageAttachments, fileAttachments, stopPending, reactionEntries, delivery } = d;
  // Waiting for its machine shows until the reply shows a line of its own,
  // and never again after it: a bare bubble between the two lines made the
  // timeline below it shake (the User, 2026-12-21).
  const ownLineShown = useRef(false);
  if (replyShowsOwnLine(d)) ownLineShown.current = true;
  const machinePending = isStreaming && !ownLineShown.current && !stopPending && !d.queuedBehind && !d.heldForUser && !message.metadata?.cloudRunPreparation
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
        </>
  );
}

/** Whether the running reply shows a line of its own: a step, its words, a
 *  post, its plan, or where its run stands (as ChatSessionsRunningReply shows it). */
function replyShowsOwnLine(d: ChatMessageDerived): boolean {
  const status = d.streamedRemoteRunStatus?.label?.trim();
  return d.liveActivityEvents.length > 0 || Boolean(d.streamedContent?.trim()) || d.interimPosts.length > 0 || Boolean(d.livePlan?.length) ||
    (Boolean(status) && !/^(thinking|running)\b/i.test(status ?? ""));
}

export function participantRequestNoteClass(request: ChatParticipantRequestBatch): string {
  return `is-${request.status.replace(/_/g, "-")}`;
}

export function isNegativeParticipantRequestStatus(status: ChatParticipantRequestBatch["status"]): boolean {
  return status === "denied" || status === "failed";
}
