import type { ReactNode } from "react";
import { ArrowElbowDownLeftIcon, KeyIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { ChatAppToolApproval, ChatAppToolApprovalScope, ChatParticipant } from "../../../shared/types";
import {
  ENVIRONMENT_SAVE_CARD_TITLE, environmentSaveReplaces, type ChatEnvironmentSaveRequest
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
function environmentSaveDescription(request: Pick<ChatEnvironmentSaveRequest, "name" | "state" | "changesHowProgramsStart">): string {
  const { name, state, changesHowProgramsStart } = request;
  if (changesHowProgramsStart) {
    if (state === "listed") return t("Replace {name} in Settings → Environment with a new value. {name} changes how programs start or which account they use, so it is asked first; the value is not shown.", { name });
    if (state === "switched-off") return t("Replace {name} in Settings → Environment with a new value; it is off now, and the new value switches it on. {name} changes how programs start or which account they use, so it is asked first; the value is not shown.", { name });
    if (state === "deleted") return t("Save {name} to Settings → Environment again; it was deleted there. {name} changes how programs start or which account they use, so it is asked first; the value is not shown.", { name });
    return t("Save {name} to Settings → Environment. {name} changes how programs start or which account they use, so it is asked first; the value is not shown.", { name });
  }
  if (state === "listed") return t("Replace {name} in Settings → Environment with a new value; the value is not shown.", { name });
  if (state === "switched-off") return t("Replace {name} in Settings → Environment with a new value; it is off now, and the new value switches it on; the value is not shown.", { name });
  if (state === "deleted") return t("Save {name} to Settings → Environment again; it was deleted there; the value is not shown.", { name });
  return t("Save {name} to Settings → Environment; the value is not shown.", { name });
}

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
  useLocale();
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
  const cardTitle = t(ENVIRONMENT_SAVE_CARD_TITLE);
  const saveLabel = t(replaces ? "Replace" : "Save");
  const dontLabel = t(replaces ? "Don't replace" : "Don't save");

  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={cardTitle}
        data-app-tool-approval-id={approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{t(queuedDecision.approve ? "Approval saved" : "Refusal saved")}</strong>
          <p>{t("Waiting for {machine} to confirm the decision.", { machine: queuedDecision.machineName })}</p>
        </div>
      </section>
    );
  }

  if (approval.status !== "pending") {
    const detail = approval.error?.trim() || undefined;
    const ended = t(approval.status === "approved" ? (replaces ? "Replaced" : "Saved")
      : approval.status === "denied" ? "Not saved"
        : approval.status === "expired" ? "Expired" : "Cancelled");
    return (
      <ChatUsedApprovalLine approval={approval} kind={cardTitle} icon={KeyIcon} preview={request.name} ended={ended}
        {...(detail ? { detail: tMessage(detail) } : {})} />
    );
  }

  const lastRefusal = approval.cardRefusals?.at(-1);
  return (
    <section
      className={`chat-compaction-card ${props.embedded ? "is-embedded" : ""} ${sessions ? "is-sessions" : ""}`}
      aria-label={cardTitle}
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
            <h3 className="chat-compaction-card-title">{cardTitle}</h3>
            <p className="chat-compaction-card-desc">{environmentSaveDescription(request)}</p>
            {request.reason && <p className="chat-compaction-card-desc">{request.reason}</p>}
            <p className="chat-compaction-card-keeps" title={request.fromFile}><b>{t("From")}</b> {request.fromFile}</p>
            {lastRefusal && <p className="chat-compaction-card-refusal">{t("Your earlier answer was not applied:")} {appText(tMessage(lastRefusal.reason))}</p>}
          </div>
        </div>
        <div className="chat-compaction-card-foot">
          <button type="button" className="chat-compaction-card-not-now" disabled={props.submitting}
            onClick={() => void props.onRespond(approval.id, false)}>
            {dontLabel}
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
