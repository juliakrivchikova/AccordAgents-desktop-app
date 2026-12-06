import { CheckCircleIcon, ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { machineAnswerPendingText } from "../../../shared/machineWaitingText";
import { chatParticipantReference } from "../conversation/conversation-display";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";

export function ChatMessageMentionApprovals({ props, d, appText, authorName }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
  appText: (text: string) => string;
  authorName: string;
}): JSX.Element {
  const { message } = props;
  const { author, mentionAnswered } = d;
  const pending = mentionAnswered ? [] : (message.metadata?.pendingMentions ?? []).filter((mention) => mention.status === "pending");
  const approved = (message.metadata?.pendingMentions ?? []).filter((mention) => mention.status === "approved");
  const allPendingIds = pending.map((mention) => mention.targetParticipantId);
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
  return (
        <>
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
        </>
  );
}
