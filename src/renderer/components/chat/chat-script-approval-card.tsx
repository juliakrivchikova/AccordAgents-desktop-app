import { useState, type ReactNode } from "react";
import { CalendarDotsIcon, CheckIcon } from "@phosphor-icons/react";

import { Fold, FoldCaret } from "@/components/ui/fold";
import { Input } from "@/components/ui/input";
import { t, tc, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import type { ChatAppToolApproval, ChatAppToolApprovalScope, ChatParticipant } from "../../../shared/types";
import type { ChatScriptChangeRequest } from "../../../shared/scripts";
import { avatarForParticipant } from "../avatar/avatar";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatMemberMark } from "./chat-member-mark";
import { ChatTime } from "./chat-time";
import { ChatAppToolReviewFooter } from "./chat-app-tool-approval-review";
import { ChatUsedApprovalLine } from "./chat-used-card-row";
import { ChatScriptApprovalDetails, scriptHostText } from "./chat-script-approval-details";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { useScriptApprovalKeys, type ScriptApprovalKeys } from "./use-script-approval-keys";

function scriptApprovalTitle(handle: string, request: ChatScriptChangeRequest): string {
  const who = chatParticipantReference(handle);
  switch (request.op) {
    case "create": return t("{who} wants to add a scheduled task", { who });
    case "update": return t("{who} wants to change a scheduled task", { who });
    case "delete": return t("{who} wants to delete a scheduled task", { who });
    case "enable": return t("{who} wants to switch on a scheduled task", { who });
    case "disable": return t("{who} wants to switch off a scheduled task", { who });
  }
}

function scriptApprovedEnding(request: ChatScriptChangeRequest, schedule: AppText | undefined, withoutCard: boolean): string {
  const done = tc("change", request.op === "delete" ? "Deleted" : request.op === "disable" ? "Switched off" : request.op === "enable" ? "Switched on"
    : !withoutCard ? "Approved" : request.op === "create" ? "Created" : "Updated");
  return schedule ? `${done} · ${t(schedule)}` : done;
}

function scriptApprovalPrimaryLabel(request: ChatScriptChangeRequest): string {
  switch (request.op) {
    case "create": return t("Approve and run");
    case "update": return t("Approve change");
    case "delete": return t("Delete task");
    case "enable": return t("Switch on");
    case "disable": return t("Switch off");
  }
}

/** What the card proposes, beside who proposes it. */
function scriptProposal(op: ChatScriptChangeRequest["op"]): string {
  switch (op) {
    case "create": return t("Proposes a scheduled task");
    case "update": return t("Proposes a change to a scheduled task");
    case "delete": return t("Proposes to delete a scheduled task");
    case "enable": return t("Proposes to switch on a scheduled task");
    case "disable": return t("Proposes to switch off a scheduled task");
  }
}

/** The approval card for a scheduled-script proposal. It always approves
 *  this one proposal: no "for this chat", no editing. It says the task's name
 *  and when it runs and asks for its keys; everything else is under Details
 *  (the User, 2026-11-25: a huge card nobody reads). Keys are typed here and
 *  saved, as she approves, straight to the computer that runs the script (this
 *  one, or the member's machine); they never travel with the decision. */
export function ChatScriptApprovalCard(props: {
  approval: ChatAppToolApproval;
  request: ChatScriptChangeRequest;
  participants: ChatParticipant[];
  submitting: boolean;
  embedded?: boolean;
  /** One more button at the end of the card's row of buttons (the task box's Open in chat). */
  footerAction?: ReactNode;
  onRespond: (approvalId: string, approve: boolean, scope?: ChatAppToolApprovalScope) => Promise<void>;
}): JSX.Element {
  useLocale();
  const { approval, request } = props;
  const requester = props.participants.find((participant) => participant.id === approval.requesterParticipantId);
  const requesterLabel = requester ? chatParticipantDisplayName(requester) : chatParticipantReference(approval.requesterHandle);
  const requesterAvatar = requester
    ? avatarForChatParticipant(requester, requesterLabel)
    : avatarForParticipant(requesterLabel, approval.requesterParticipantId);
  // The sessions view names members by their task, the main session by
  // nothing (it is "this chat" where a list must name it).
  const appText = useSessionsViewText();
  const nameOf = useSessionsViewLabel();
  const requesterName = nameOf(requesterLabel);
  const pending = approval.status === "pending";
  // Where the task, its code and its keys live: the machine of the member
  // that proposed it (its own name for itself), or the computer it names.
  const hostId = request.hostId.startsWith("machine:") ? approval.homeMachineId : request.hostId;
  // Added or changed, its code and keys are installed: it asks for its keys.
  // Switched on, it runs with the keys it has: it asks for those not saved
  // now (until the computer that runs it says, those missing when proposed).
  const installs = request.op === "create" || request.op === "update";
  const switchesOn = request.op === "enable";
  const keys = useScriptApprovalKeys(request, hostId, pending && (installs || switchesOn) ? request.secretNames : [],
    switchesOn ? request.keysToEnter ?? [] : undefined);
  const [detailsOpen, setDetailsOpen] = useState(false);

  async function approve(): Promise<void> {
    if (await keys.save()) await props.onRespond(approval.id, true, "once");
  }

  const chats = request.permissions.chatIds.map((chatId) => request.chatLabels[chatId] ?? chatId);
  const members = request.permissions.participantIds.map((participantId) => {
    const label = request.participantLabels[participantId] ?? participantId;
    return nameOf(label) || (label.startsWith("@") ? t("this chat") : label);
  });
  const title = appText(scriptApprovalTitle(approval.requesterHandle, request));

  // A change made without a card has nothing to wait for.
  const queuedDecision = approval.status === "auto-applied" ? undefined : approval.machineDecisionPending;
  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={title}
        data-app-tool-approval-id={approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{t(queuedDecision.approve ? "Approval saved" : "Refusal saved")}</strong>
          <p>{t("Waiting for {machine} to confirm the decision.", { machine: queuedDecision.machineName })}</p>
        </div>
      </section>
    );
  }

  // Used: one line, like a folded urgent alert (the User, 2026-11-18).
  if (!pending) {
    // Approved, it ends as the button she pressed says (made without a card:
    // what was done); a task that will run ends with its schedule, not a
    // second time.
    const withoutCard = approval.status === "auto-applied";
    const applied = approval.status === "approved" || withoutCard;
    const runs = applied && request.op !== "delete" && request.op !== "disable";
    const schedule = runs && request.scheduleText ? request.scheduleText : undefined;
    const ended = applied ? scriptApprovedEnding(request, schedule, withoutCard)
      : t(approval.status === "denied" ? "Declined" : approval.status === "cancelled" ? "Cancelled" : "Expired");
    return (
      <ChatUsedApprovalLine approval={approval} kind={t("Scheduled task")} icon={CalendarDotsIcon} preview={request.name} ended={ended}
        withoutTime={Boolean(schedule)} detail={approval.error ? tMessage(approval.error) : undefined} />
    );
  }

  return (
    <section
      className={`chat-app-tool-approval-card is-review-change chat-script-approval-card ${props.embedded ? "is-embedded" : ""} is-${approval.status}`}
      aria-label={title}
      data-app-tool-approval-id={approval.id}
      tabIndex={-1}
    >
      <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          {requesterName && <strong>{requesterName}</strong>}
          <span className="message-provider">{scriptProposal(request.op)}</span>
          <ChatTime className="message-when" at={approval.createdAt} />
        </div>
        <div className="chat-app-tool-approval-panel is-review-change">
          <div className="chat-script-approval-content">
            <div className="chat-script-approval-head">
              <CalendarDotsIcon size={14} aria-hidden />
              <strong className="chat-script-approval-name">{request.name}</strong>
              <span className="chat-script-approval-schedule">{t("{schedule} on {host}", { schedule: t(request.scheduleText), host: scriptHostText(request.hostPhrase) })}</span>
            </div>
            {approval.cardRefusals?.length ? (
              <p className="chat-script-approval-error">{t("Your earlier answer was not applied:")} {appText(tMessage(approval.cardRefusals[approval.cardRefusals.length - 1].reason))}</p>
            ) : null}
            {keys.names.map((name) => <ChatScriptApprovalKey key={name} name={name} keys={keys} />)}
            {keys.error && <p className="chat-script-approval-error">{tMessage(keys.error)}</p>}
            <button type="button" className="chat-script-approval-toggle" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}>
              <FoldCaret />
              {t("Details")}
            </button>
            <Fold open={detailsOpen} motion="fade"><ChatScriptApprovalDetails request={request} hostId={hostId} chats={chats} members={members} installs={installs} asksKeys={keys.names.length > 0} /></Fold>
          </div>
          <ChatAppToolReviewFooter
            primaryLabel={scriptApprovalPrimaryLabel(request)}
            submitting={props.submitting || keys.saving}
            approveDisabled={!keys.complete}
            cancelLabel={t("Decline")}
            extra={props.footerAction}
            onCancel={() => void props.onRespond(approval.id, false)}
            onApprove={() => void approve()}
          />
        </div>
      </div>
    </section>
  );
}

interface ChatScriptApprovalKeyProps {
  name: string;
  keys: ScriptApprovalKeys;
}

const ChatScriptApprovalKey = ({ name, keys }: ChatScriptApprovalKeyProps): JSX.Element => {
  useLocale();
  return (
    <div className="chat-script-approval-key">
      <code>{name}</code>
      {keys.isSaved(name) ? (
        <span className="chat-script-approval-key-saved">
          <CheckIcon size={13} aria-hidden /> {t("Saved")}
          <button type="button" className="chat-script-approval-link" onClick={() => keys.replace(name)}>{t("Replace")}</button>
        </span>
      ) : (
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="chat-script-approval-key-field focus-visible:ring-0"
          aria-label={t("Value for {name}", { name })}
          placeholder={t("Paste value")}
          disabled={keys.saving}
          value={keys.valueOf(name)}
          onChange={(event) => keys.onChange(name, event.target.value)}
        />
      )}
    </div>
  );
};
