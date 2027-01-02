import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, ArrowElbowDownLeftIcon, ClipboardTextIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type {
  ChatAppToolApproval,
  ChatParticipant
} from "../../../shared/types";
import type { RespondToChatAppToolApproval } from "../../app/chat-action-types";
import {
  CLAUDE_PLAN_APPROVAL_INTRO,
  CLAUDE_PLAN_APPROVAL_QUESTION,
  CLAUDE_PLAN_APPROVAL_TITLE,
  claudePlanApprovalOption,
  claudePlanApprovalOptions,
  claudePlanShown
} from "../../../shared/claudePlanApproval";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { MarkdownText } from "../content/markdown-text";
import { avatarForChatParticipant } from "./chat-avatars";
import { chatApprovalKeyboardAction, participantProviderLabel } from "./chat-conversation-data";
import { ChatCardField } from "./chat-card-field";
import { useSendSpoken } from "./speaking-field";
import { useAttachedFiles } from "./use-attached-files";
import { ChatMemberMark } from "./chat-member-mark";
import { ChatTime } from "./chat-time";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { ChatUsedApprovalLine } from "./chat-used-card-row";
import type { ChatClaudePlanApprovalRequest } from "./chat-app-tool-data";

/** How an answered plan approval ended, for its one line. */
function planApprovalEnding(approval: ChatAppToolApproval, request: ChatClaudePlanApprovalRequest): { ended: string; detail?: string } {
  const picked = claudePlanApprovalOption(request.planApproval, approval.planDecision?.optionId);
  if (picked && (approval.status === "approved" || approval.status === "denied")) {
    return { ended: t(picked.label), ...(approval.planDecision?.feedback ? { detail: approval.planDecision.feedback } : {}) };
  }
  return { ended: t("Closed"), detail: approval.error ? t("Closed: {error}", { error: tMessage(approval.error) }) : t("Closed without an answer.") };
}

/**
 * Claude Code's own plan approval (src/shared/claudePlanApproval.ts): the
 * CLI's "Ready to code?" dialog, its words around the plan and its rows.
 * A Yes moves the member's CLI into the mode it names; "No, keep planning"
 * sends her words back to it.
 */
export function ChatClaudePlanApprovalCard(props: {
  approval: ChatAppToolApproval;
  request: ChatClaudePlanApprovalRequest;
  participants: ChatParticipant[];
  submitting: boolean;
  embedded?: boolean;
  /** One more button at the end of the card's row of buttons (the task box's Open in chat). */
  footerAction?: ReactNode;
  onRespond: RespondToChatAppToolApproval;
}): JSX.Element {
  useLocale();
  const { approval, request } = props;
  const requester = props.participants.find((participant) => participant.id === approval.requesterParticipantId);
  const requesterLabel = requester ? chatParticipantDisplayName(requester) : chatParticipantReference(approval.requesterHandle);
  // The sessions view names who asks by its task, the main session by nothing.
  const appText = useSessionsViewText();
  const requesterName = useSessionsViewLabel()(requesterLabel);
  const requesterAvatar = requester
    ? avatarForChatParticipant(requester, requesterLabel)
    : avatarForParticipant(requesterLabel, approval.requesterParticipantId);
  const options = claudePlanApprovalOptions(request.planApproval);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [feedback, setFeedback] = useState("");
  const shown = claudePlanShown(request.planApproval);
  const isPlan = shown === request.planApproval.plan;
  const selected = options[Math.min(selectedIndex, options.length - 1)];
  const queuedDecision = approval.machineDecisionPending;
  const name = useId();
  const spoken = useSendSpoken(name, submit);
  const { files, attached, isReady } = useAttachedFiles();

  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={t(CLAUDE_PLAN_APPROVAL_TITLE)}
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
    return <ChatUsedApprovalLine approval={approval} kind={t("Plan approval")} icon={ClipboardTextIcon} preview={t(CLAUDE_PLAN_APPROVAL_TITLE)} {...planApprovalEnding(approval, request)} />;
  }

  function submit(): void {
    const takesWords = Boolean(selected?.placeholder);
    if (props.submitting || !selected || (takesWords && !isReady)) return;
    const words = takesWords ? feedback.trim() : "";
    void props.onRespond(approval.id, Boolean(selected.mode), undefined, undefined, undefined, {
      optionId: selected.id,
      ...(words ? { feedback: words } : {}),
      ...(takesWords && attached ? { inputs: attached } : {})
    });
  }

  function handleOptionsKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (props.submitting) return;
    const action = chatApprovalKeyboardAction(event.key, selectedIndex, options.length);
    if (!action) return;
    event.preventDefault();
    if (action.type === "submit") spoken.send();
    else setSelectedIndex(action.index);
  }

  const lastRefusal = approval.cardRefusals?.at(-1);
  return (
    <section
      className={`chat-app-tool-approval-card chat-plan-approval-card ${props.embedded ? "is-embedded" : ""} is-${approval.status}`}
      aria-label={t(CLAUDE_PLAN_APPROVAL_TITLE)}
      data-app-tool-approval-id={approval.id}
      tabIndex={-1}
    >
      <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          {requesterName && <strong>{requesterName}</strong>}
          {requester && <span className="message-provider">{participantProviderLabel(requester.kind, requester.hostLabel)}</span>}
          <ChatTime className="message-when" at={approval.createdAt} />
        </div>
        <div className="chat-app-tool-approval-panel">
          <h3>{t(CLAUDE_PLAN_APPROVAL_TITLE)}</h3>
          {lastRefusal && <div className="chat-app-tool-approval-reason">{t("Your earlier answer was not applied:")} {appText(tMessage(lastRefusal.reason))}</div>}
          <p className="chat-plan-approval-intro">{t(CLAUDE_PLAN_APPROVAL_INTRO)}</p>
          <div className="chat-plan-approval-plan">
            {isPlan ? <MarkdownText content={shown} /> : <p className="chat-plan-approval-placeholder">{tMessage(shown)}</p>}
          </div>
          <p className="chat-plan-approval-question">{t(CLAUDE_PLAN_APPROVAL_QUESTION)}</p>
          <div className="chat-approval-options" role="listbox" tabIndex={0} aria-label={t("Approval options")} data-in-use={selectedIndex !== 0 || undefined} onKeyDown={handleOptionsKeyDown}>
            {options.map((option, index) => (
              <button
                type="button"
                role="option"
                aria-selected={index === selectedIndex}
                className={`chat-approval-option ${index === selectedIndex ? "selected" : ""}`}
                disabled={props.submitting}
                onClick={() => setSelectedIndex(index)}
                key={option.id}
                data-plan-option-id={option.id}
              >
                <span className="chat-approval-option-num">{index + 1}.</span>
                <span className="chat-approval-option-copy">
                  <span className="chat-approval-option-label">{t(option.label)}</span>
                </span>
                {index === selectedIndex && (
                  <span className="chat-approval-option-keys" aria-hidden>
                    <ArrowUpIcon size={16} />
                    <ArrowDownIcon size={16} />
                  </span>
                )}
              </button>
            ))}
          </div>
          {selected?.placeholder && (
            <ChatCardField
              name={name}
              value={feedback}
              onChange={setFeedback}
              label={t(selected.label)}
              placeholder={t(selected.placeholder)}
              submitting={props.submitting}
              canSend={!props.submitting && isReady}
              files={files}
              onSend={submit}
            />
          )}
          {(!selected?.placeholder || props.footerAction) && (
            <div className="chat-approval-footer">
              {!selected?.placeholder && (
                <Button variant="default" size="sm" className="chat-approval-submit" disabled={props.submitting} onClick={submit}>
                  <span>{t("Submit")}</span>
                  <ArrowElbowDownLeftIcon size={14} aria-hidden />
                </Button>
              )}
              {props.footerAction}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
