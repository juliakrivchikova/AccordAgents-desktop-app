import { CloudProviderAuth } from "../cloud-provider-auth";
import { ChatMessageRefusal } from "./chat-message-refusal";
import { WarningIcon, FileTextIcon, ListChecksIcon } from "@phosphor-icons/react";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { splitPickedElements, type PickedElement } from "../../../shared/pickedElements";
import type { ChatParticipantRequestBatch } from "../../../shared/types";
import { participantRequestStatusLabel, providerLabel } from "./chat-conversation-data";
import { commentImages } from "../../../shared/chatComments";
import { ChatImageAttachmentStrip } from "./chat-image-attachments";
import { ChatFileAttachmentStrip } from "./chat-file-attachments";
import { ChatMessageReactionList } from "./chat-message-reactions";
import { StatusBadge } from "../primitives";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";
import type { useSessionsViewText } from "./chat-sessions-links";

export function ChatMessageFooter({ props, d, appText, toggleReaction }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
  appText: ReturnType<typeof useSessionsViewText>;
  toggleReaction: (emoji: string) => void;
}): JSX.Element {
  useLocale();
  const { message } = props;
  const pickedElements = message.role === "user" ? splitPickedElements(message.content).elements : NO_ELEMENTS;
  const { accordLaunch, isStreaming, participantRequests, skillMentions, repoFileMentions, fileAttachments, stopPending, reactionEntries, delivery } = d;
  // A picture of a comment stands under that comment (SentComments).
  const underComments = new Set(commentImages(message.metadata?.comments).map(({ id }) => id));
  const imageAttachments = d.imageAttachments.filter(({ id }) => !underComments.has(id));
  return (
        <>
          {isStreaming && message.metadata?.cloudRunPreparation && !stopPending && (
            <div className="chat-cloud-preparation" role="status">
              <p title={tMessage(message.metadata.cloudRunPreparation.message)}>{tMessage(message.metadata.cloudRunPreparation.message)}</p>
              {message.metadata.cloudRunPreparation.authUrl && <CloudProviderAuth {...message.metadata.cloudRunPreparation} authUrl={message.metadata.cloudRunPreparation.authUrl} />}
            </div>
          )}
          {stopPending && (
            <div className="chat-queued-badge">
              <span>{t("Stop requested — waiting for {machine}", { machine: stopPending.machineName })}</span>
            </div>
          )}
          {repoFileMentions.length > 0 && (
            <div className="repo-file-reference-footer">
              <FileTextIcon size={14} />
              <span>{t("Referenced: {paths}", { paths: repoFileMentions.map((mention) => mention.path).join(", ") })}</span>
            </div>
          )}
          {skillMentions.length > 0 && !accordLaunch && (
            <div className="repo-file-reference-footer skill-reference-footer">
              <ListChecksIcon size={14} />
              <span>{t("Skills: {skills}", { skills: skillMentions.map((mention) => `${mention.displayName} (${mention.variants.map((variant) => providerLabel(variant.providerKind)).join(", ")})`).join(", ") })}</span>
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
              <span>{appText(t(participantRequestStatusLabel(request)))}</span>
              {request.source === "inferred" && <StatusBadge tone="neutral">{t("inferred request")}</StatusBadge>}
            </div>
          ))}
        </>
  );
}

const NO_ELEMENTS: PickedElement[] = [];

export function participantRequestNoteClass(request: ChatParticipantRequestBatch): string {
  return `is-${request.status.replace(/_/g, "-")}`;
}

export function isNegativeParticipantRequestStatus(status: ChatParticipantRequestBatch["status"]): boolean {
  return status === "denied" || status === "failed";
}
