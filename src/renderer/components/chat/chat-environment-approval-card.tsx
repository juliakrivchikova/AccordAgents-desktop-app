import type { ReactNode } from "react";
import { ArrowElbowDownLeftIcon, KeyIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import type { ChatAppToolApproval, ChatAppToolApprovalScope, ChatParticipant } from "../../../shared/types";
import {
  ENVIRONMENT_SAVE_CARD_TITLE, environmentSaveReplaces, environmentSaveSummary, type ChatEnvironmentSaveRequest
} from "../../../shared/environmentSave";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark, useChatSessionsPresentation } from "./chat-member-mark";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { ChatUsedApprovalLine } from "./chat-used-card-row";

/**
 * A member asks to save a variable into Settings → Environment (any new one
 * while the User's switch or the member's mode does not let it save without
 * a card), to replace one, or to save one whose name changes how programs
 * start or which account they use (shared/environmentSave.ts). The
 * card names the variable and the file its value is read from, never the
 * value (the User, 2026-12-01). It is laid out as the compaction card, the
 * other card a member raises about itself; answered, it folds to one line.
 */
export function ChatEnvironmentApprovalCard(props: {
  approval: ChatAppToolApproval;
  request: ChatEnvironmentSaveRequest;
  participants: ChatParticipant[];
  submitting: boolean;
  embedded?: boolean;
  /** One more button at the end of the card's row of buttons (the task box's Open in chat). */
  footerAction?: ReactNode;
  onRespond: (approvalId: string, approve: boolean, scope?: ChatAppToolApprovalScope) => Promise<void>;
}): JSX.Element {
  const { approval, request } = props;
  const sessions = useChatSessionsPresentation();
  const appText = useSessionsViewText();
  const requester = props.participants.find((participant) => participant.id === approval.requesterParticipantId);
  const requesterLabel = requester ? chatParticipantDisplayName(requester) : chatParticipantReference(approval.requesterHandle);
  const requesterName = useSessionsViewLabel()(requesterLabel);
  const requesterAvatar = requester
    ? avatarForChatParticipant(requester, requesterLabel)
    : avatarForParticipant(requesterLabel, approval.requesterParticipantId);
  const queuedDecision = approval.machineDecisionPending;
  const replaces = environmentSaveReplaces(request);
  const saveLabel = replaces ? "Replace" : "Save";

  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={ENVIRONMENT_SAVE_CARD_TITLE}
        data-app-tool-approval-id={approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{queuedDecision.approve ? "Approval saved" : "Refusal saved"}</strong>
          <p>Waiting for machine {queuedDecision.machineName} to confirm the decision.</p>
        </div>
      </section>
    );
  }

  if (approval.status !== "pending") {
    const detail = approval.error?.trim() || undefined;
    const ended = approval.status === "approved" ? (replaces ? "Replaced" : "Saved")
      : approval.status === "denied" ? "Not saved"
        : approval.status === "expired" ? "Expired" : "Cancelled";
    return (
      <ChatUsedApprovalLine approval={approval} kind={ENVIRONMENT_SAVE_CARD_TITLE} icon={KeyIcon} preview={request.name} ended={ended}
        {...(detail ? { detail } : {})} />
    );
  }

  const lastRefusal = approval.cardRefusals?.at(-1);
  return (
    <section
      className={`chat-compaction-card ${props.embedded ? "is-embedded" : ""} ${sessions ? "is-sessions" : ""}`}
      aria-label={ENVIRONMENT_SAVE_CARD_TITLE}
      data-app-tool-approval-id={approval.id}
      data-testid="environment-save-card"
      tabIndex={-1}
    >
      {requesterName && !props.embedded && (
        <div className="chat-compaction-card-who">
          {!sessions && <ChatMemberMark className="chat-compaction-card-who-avatar" markClassName="is-mini" avatar={requesterAvatar} member={requester} />}
          <span className="chat-compaction-card-who-name">{requesterName}</span>
        </div>
      )}
      <div className="chat-compaction-card-panel">
        <div className="chat-compaction-card-top">
          <span className="chat-compaction-card-icon" aria-hidden="true"><KeyIcon size={16} /></span>
          <div className="chat-compaction-card-text">
            <h3 className="chat-compaction-card-title">{ENVIRONMENT_SAVE_CARD_TITLE}</h3>
            <p className="chat-compaction-card-desc">{environmentSaveSummary(request)}.</p>
            {request.reason && <p className="chat-compaction-card-desc">{request.reason}</p>}
            <p className="chat-compaction-card-keeps" title={request.fromFile}><b>From</b> {request.fromFile}</p>
            {lastRefusal && <p className="chat-compaction-card-refusal">Your earlier answer was not applied: {appText(lastRefusal.reason)}</p>}
          </div>
        </div>
        <div className="chat-compaction-card-foot">
          <button type="button" className="chat-compaction-card-not-now" disabled={props.submitting}
            onClick={() => void props.onRespond(approval.id, false)}>
            Don&apos;t {saveLabel.toLowerCase()}
          </button>
          <Button type="button" variant="default" size="sm" className="chat-compaction-card-compact" disabled={props.submitting}
            onClick={() => void props.onRespond(approval.id, true, "once")}>
            <span>{saveLabel}</span>
            <ArrowElbowDownLeftIcon size={14} aria-hidden />
          </Button>
          {props.footerAction}
        </div>
      </div>
    </section>
  );
}
