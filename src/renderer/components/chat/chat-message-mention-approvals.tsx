import { CheckCircleIcon, ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/renderer/lib/i18n";
import { chatParticipantReference } from "../conversation/conversation-display";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";

export function ChatMessageMentionApprovals({ props, d, appText, authorName }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
  appText: (text: string) => string;
  authorName: string;
}): JSX.Element {
  useLocale();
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
  const pendingMentionTargetLabel = pending.length === 1
    ? chatParticipantReference(pending[0].targetHandle)
    : t("{count} members", { count: pending.length });
  const approvePendingLabel = appText(continuationRequested
    ? (authorName
      ? t("Ask {target}, then return to {author}", { target: pendingMentionTargetLabel, author })
      : t("Ask {target}, then return to it", { target: pendingMentionTargetLabel }))
    : pending.length === 1
      ? t("Ask {target}", { target: pendingMentionTargetLabel })
      : t("Ask all mentioned members"));
  const pendingMentionList = pending.map((mention) => chatParticipantReference(mention.targetHandle)).join(", ");
  const mentionApprovalTitle = appText(pending.length === 1
    ? t("Do you want to ask {target}?", { target: pendingMentionTargetLabel })
    : t("Do you want to ask {count} mentioned members?", { count: pending.length }));
  const mentionApprovalDescription = appText(continuationRequested
    ? (authorName
      ? t("{author} will continue after {target} replies.", { author, target: pendingMentionTargetLabel })
      : t("Will continue after {target} replies.", { target: pendingMentionTargetLabel }))
    : t("This message mentions {members}.", { members: pendingMentionList }));
  return (
        <>
          {approved.length > 0 && (
            <div className="chat-approval-note">
              <span>{appText(t("Approved: {members}", { members: approved.map((mention) => chatParticipantReference(mention.targetHandle)).join(", ") }))}</span>
              {canContinueRequester && (
                <Button variant="outline" size="sm" onClick={() => props.onApproveMentions(message.id, [], true)}>
                  <ArrowsClockwiseIcon size={15} />
                  {authorName ? t("Continue {author}", { author: authorName }) : t("Continue")}
                </Button>
              )}
            </div>
          )}
          {mentionAnswered && <div className="chat-queued-badge"><span>{t("Answer saved. Waiting for {machine} to confirm it.", { machine: mentionAnswered.machineName })}</span></div>}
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
                    {t("Approve mentions")}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => props.onRejectMentions(message.id, allPendingIds)}>
                  {t("Reject")}
                </Button>
                {pending.map((mention) => (
                  <Button
                    variant="outline" size="sm"
                    onClick={() => props.onApproveMentions(message.id, [mention.targetParticipantId], false)}
                    key={mention.targetParticipantId}
                  >
                    {appText(t("Ask {target}", { target: chatParticipantReference(mention.targetHandle) }))}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </>
  );
}
