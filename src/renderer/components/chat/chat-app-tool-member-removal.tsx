import { UserMinusIcon } from "@phosphor-icons/react";

import type {
  ChatAppToolApproval,
  ChatAppToolApprovalScope,
  ChatParticipantRemovalRequest,
  ChatParticipantRemoveOperation
} from "../../../shared/types";
import { chatParticipantReference } from "../conversation/conversation-display";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { ChatUsedApprovalLine } from "./chat-used-card-row";
import { useSessionsViewText } from "./chat-sessions-links";

/** "@a", "@a and @b", "@a, @b, and @c". */
function handleList(operations: ChatParticipantRemoveOperation[]): string {
  return handleListText(operations.map((operation) => chatParticipantReference(operation.handle)));
}

/** "a", "a and b", "a, b, and c". */
export function handleListText(handles: string[]): string {
  if (handles.length <= 1) {
    return handles[0] ?? "";
  }
  if (handles.length === 2) {
    return t("{first} and {second}", { first: handles[0], second: handles[1] });
  }
  return t("{first}, and {last}", { first: handles.slice(0, -1).join(", "), last: handles[handles.length - 1] });
}

export function memberRemovalQuestion(approval: ChatAppToolApproval, request: ChatParticipantRemovalRequest): string {
  return t("{requester} wants to remove {handles} from this chat", {
    requester: chatParticipantReference(approval.requesterHandle),
    handles: handleList(request.operations)
  });
}

export function memberRemovalOptions(request: ChatParticipantRemovalRequest): {
  key: string;
  label: string;
  approve: boolean;
  scope?: ChatAppToolApprovalScope;
}[] {
  const handles = handleList(request.operations);
  return [
    { key: "remove", label: t("Yes, remove {handles}", { handles }), approve: true, scope: "once" },
    { key: "deny", label: t("No, keep {handles} in this chat", { handles }), approve: false }
  ];
}

/** What approving does, said once and wrapping (roster rows truncate). */
export function memberRemovalConsequence(approval: ChatAppToolApproval, request: ChatParticipantRemovalRequest): string {
  const requester = chatParticipantReference(approval.requesterHandle);
  return request.operations.length === 1
    ? t("Its session in this chat ends and open requests to or from it are cancelled. This happens once {requester}'s turn has ended and no member is running.", { requester })
    : t("Their session in this chat ends and open requests to or from them are cancelled. This happens once {requester}'s turn has ended and no member is running.", { requester });
}

export function ChatAppToolMemberRemovalOperation(props: {
  approval: ChatAppToolApproval;
  request: ChatParticipantRemovalRequest;
}): JSX.Element {
  useLocale();
  const appText = useSessionsViewText();
  return (
    <div className="chat-app-tool-roster-list">
      <div className="chat-app-tool-approval-reason">{appText(memberRemovalConsequence(props.approval, props.request))}</div>
    </div>
  );
}

export function memberRemovalResultSummary(
  approval: ChatAppToolApproval,
  request: ChatParticipantRemovalRequest
): { title: string; detail: string; tone: "done" | "waiting" | "refused" } {
  const handles = handleList(request.operations);
  const stayed = request.operations.length === 1
    ? t("{handles} stays in this chat.", { handles })
    : t("{handles} stay in this chat.", { handles });
  // Approved by the User, or allowed by the member's Manage members setting
  // and not made yet (here, or on the machine its member runs on).
  if (((approval.status === "approved" || approval.status === "auto-applied") && approval.memberRemovalQueuedAt) ||
    (approval.status === "auto-applied" && !approval.appliedParticipantIds && !approval.error)) {
    return {
      title: t("Removal approved"),
      detail: request.operations.length === 1
        ? t("Waiting for running turns to finish, then {handles} leaves this chat.", { handles })
        : t("Waiting for running turns to finish, then {handles} leave this chat.", { handles }),
      tone: "waiting"
    };
  }
  if (approval.status === "approved" || approval.status === "auto-applied") {
    const applied = approval.appliedParticipantIds;
    const removed = applied ? request.operations.filter((operation) => applied.includes(operation.participantId)) : request.operations;
    const gone = applied ? request.operations.filter((operation) => !applied.includes(operation.participantId)) : [];
    if (removed.length === 0) {
      return { title: t("Nothing to remove"), detail: t("{handles} had already left this chat.", { handles }), tone: "done" };
    }
    return {
      title: t(removed.length === 1 ? "Member removed" : "Members removed"),
      detail: gone.length > 0
        ? t("{removed} left this chat. {gone} had already left.", { removed: handleList(removed), gone: handleList(gone) })
        : t("{removed} left this chat.", { removed: handleList(removed) }),
      tone: "done"
    };
  }
  if (approval.status === "denied" && !approval.error) {
    return { title: t("Removal declined"), detail: stayed, tone: "refused" };
  }
  return {
    title: t("Removal not applied"),
    detail: approval.error ? tMessage(approval.error) : stayed,
    tone: "refused"
  };
}

export function ChatAppToolMemberRemovalResult(props: {
  approval: ChatAppToolApproval;
  request: ChatParticipantRemovalRequest;
}): JSX.Element {
  useLocale();
  const summary = memberRemovalResultSummary(props.approval, props.request);
  return (
    <ChatUsedApprovalLine approval={props.approval} kind={t("Member removal")} icon={UserMinusIcon} preview={props.approval.summary} appPreview ended={summary.title} detail={summary.detail} />
  );
}
