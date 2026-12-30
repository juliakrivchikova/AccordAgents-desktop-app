import type { ReactNode } from "react";
import { SparkleIcon, UserPlusIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatAppToolApproval, ChatAppToolApprovalScope, ChatParticipantChangeRequest, ChatParticipantConfig, ChatParticipantRequestApprovalRequest, ChatPermissionChangeRequest, ChatRoleChangeRequest, ChatRoleConfig, ChatRoleParticipantChangeRequest, ChatRosterChangeOperation, ChatToolPermissionRequest } from "../../../shared/types";
import { chatParticipantReference } from "../conversation/conversation-display";
import { chatToolPermissionAllowsChatScope } from "./chat-app-tool-data";
import { browserPermissionUse, chatToolPermissionScopeOptionLabel } from "../../../shared/toolPermissionScope";
import { reviewResultPreview } from "./chat-app-tool-review-preview";
import { ChatUsedApprovalLine } from "./chat-used-card-row";
import { useSessionsViewText } from "./chat-sessions-links";
import { useChatSessionsPresentation } from "./chat-member-mark";

export function roleReviewChipLabel(request: ChatRoleChangeRequest): string {
  if (request.operations.length !== 1) return t("Role changes");
  const opType = request.operations[0].type;
  return t(opType === "create_role" ? "New role" : opType === "archive_role" ? "Deleting role" : "Editing role");
}

export function participantReviewChipLabel(request: ChatParticipantChangeRequest | undefined): string {
  if (!request || request.operations.length !== 1) return t("Members");
  return t(request.operations[0].type === "add_existing_participant_to_chat" ? "Saved member" : "New member");
}

export function reviewPrimaryLabel(
  roleRequest: ChatRoleChangeRequest | undefined,
  participantChange: ChatParticipantChangeRequest | undefined,
  combinedRequest?: ChatRoleParticipantChangeRequest
): string {
  if (combinedRequest) return t("Approve all");
  if (roleRequest) {
    if (roleRequest.operations.length !== 1) return t("Apply role changes");
    const opType = roleRequest.operations[0].type;
    return t(opType === "create_role" ? "Create role" : opType === "archive_role" ? "Delete role" : "Save role");
  }
  if (participantChange) {
    if (participantChange.newChat) return t("Start chat");
    if (participantChange.operations.length !== 1) return t("Approve all");
    return t(participantChange.operations[0].type === "add_existing_participant_to_chat" ? "Add to chat" : "Add member");
  }
  return t("Approve");
}

export function temporaryRolesForReview(request: ChatRoleChangeRequest): ChatRoleConfig[] {
  const now = new Date().toISOString();
  return request.operations
    .filter((operation): operation is Extract<ChatRoleChangeRequest["operations"][number], { type: "create_role" }> =>
      operation.type === "create_role"
    )
    .map((operation) => ({
      id: operation.role.draftRoleRef ?? operation.role.label,
      label: operation.role.label,
      instructions: operation.role.instructions,
      version: 1,
      builtIn: false,
      appToolCapabilities: operation.role.appToolCapabilities,
      updatedAt: now
    }));
}

export function approvalReason(
  approval: ChatAppToolApproval,
  combinedRequest?: ChatRoleParticipantChangeRequest
): string | undefined {
  if (combinedRequest) {
    return combinedRequest.reason ?? combinedRequest.roleRequest.reason ?? combinedRequest.participantRequest.reason;
  }
  return "reason" in approval.request && typeof approval.request.reason === "string"
    ? approval.request.reason
    : undefined;
}

export function ChatAppToolReviewStatus({ approval }: { approval: ChatAppToolApproval }): JSX.Element {
  useLocale();
  const appText = useSessionsViewText();
  const label = t(approval.memberAdditionQueuedAt
    ? "Approved, waiting to be applied"
    : approval.status === "approved"
    ? "Approved"
    : approval.status === "denied"
      ? "Denied"
      : approval.status === "cancelled"
        ? "Cancelled"
        : approval.status === "expired"
          ? "Expired"
          : approval.status === "auto-applied"
            ? "Applied"
            : "Pending");
  return (
    <div className={`chat-app-tool-review-status is-${approval.status}`}>
      {label}{approval.error ? `: ${t(appText(approval.error))}` : ""}
    </div>
  );
}

export function ChatAppToolReviewResult(props: {
  approval: ChatAppToolApproval;
  roleRequest: ChatRoleChangeRequest | undefined;
  participantChange: ChatParticipantChangeRequest | undefined;
  combinedRequest: ChatRoleParticipantChangeRequest | undefined;
  savedParticipants: ChatParticipantConfig[];
}): JSX.Element {
  useLocale();
  const sessions = useChatSessionsPresentation();
  const summary = reviewResultSummary(props.approval, props.roleRequest, props.participantChange, props.combinedRequest, props.savedParticipants, sessions);
  return (
    <ChatUsedApprovalLine
      approval={props.approval}
      kind={t(props.participantChange || props.combinedRequest ? "Member change" : "Role change")}
      icon={props.participantChange || props.combinedRequest ? UserPlusIcon : SparkleIcon}
      preview={reviewResultPreview(props.approval, props.roleRequest, props.participantChange, sessions)}
      appPreview
      ended={summary.title}
      detail={props.approval.error ? `${summary.detail.replace(/[。.]$/, "")}: ${t(props.approval.error)}` : summary.detail}
    />
  );
}

/** What a settled role or member card says (exported for its test). */
export function reviewResultSummary(
  approval: ChatAppToolApproval,
  roleRequest: ChatRoleChangeRequest | undefined,
  participantChange: ChatParticipantChangeRequest | undefined,
  combinedRequest: ChatRoleParticipantChangeRequest | undefined,
  savedParticipants: ChatParticipantConfig[],
  /** A chat with a main session has no roles and no saved members: none is named. */
  sessions = false
): { title: string; detail: string; tone: "done" | "waiting" | "refused" } {
  const nothing = t(sessions ? "No member was added." : "No role or member changes were made.");
  if (approval.status === "denied") {
    // Denied with an error: the change was not made though nobody refused it
    // (she approved and making it failed, or its member left the chat).
    return { title: t(approval.error ? "Not applied" : "Request cancelled"), detail: nothing, tone: "refused" };
  }
  // A machine member's addition: approved there, applied by this desktop.
  if (approval.memberAdditionQueuedAt) {
    return { title: t("Addition approved"), detail: t("Waiting to be applied in this chat."), tone: "waiting" };
  }
  if (approval.status === "cancelled" || approval.status === "expired") {
    return { title: t("Not applied"), detail: nothing, tone: "refused" };
  }

  const participantSummary = participantResultSummary(participantChange, savedParticipants, sessions);
  const roleSummary = roleResultSummary(roleRequest);

  if (combinedRequest && participantSummary && roleSummary) {
    return {
      title: t(participantSummary.count === 1 ? "Role and member added" : "Role and members added"),
      detail: `${participantSummary.detail} ${roleSummary.detail}`,
      tone: "done"
    };
  }
  if (participantSummary) {
    return {
      title: t(participantSummary.count === 1 ? "Member added" : "Members added"),
      detail: participantSummary.detail,
      tone: "done"
    };
  }
  if (roleSummary) return { ...roleSummary, tone: "done" };

  return {
    title: t(approval.status === "auto-applied" ? "Changes applied" : "Changes approved"),
    detail: t("The requested change was applied."),
    tone: "done"
  };
}

function participantResultSummary(
  request: ChatParticipantChangeRequest | undefined,
  savedParticipants: ChatParticipantConfig[],
  sessions: boolean
): { count: number; detail: string } | undefined {
  if (!request || request.operations.length === 0) return undefined;
  if (request.operations.length > 1) {
    return { count: request.operations.length, detail: t("{count} members joined this chat.", { count: request.operations.length }) };
  }

  const operation = request.operations[0];
  if (operation.type === "add_existing_participant_to_chat") {
    const savedParticipant = savedParticipants.find((participant) => participant.id === operation.participantConfigId);
    const handle = savedParticipant ? chatParticipantReference(savedParticipant.handle) : t("The saved member");
    return { count: 1, detail: t("{handle} joined this chat from your saved members.", { handle }) };
  }

  const handle = chatParticipantReference(operation.participant.handle);
  return {
    count: 1,
    detail: sessions ? t("{handle} joined this chat.", { handle }) : operation.saveAsPreset === false
      ? t("{handle} joined this chat as a chat-only member.", { handle })
      : t("{handle} joined this chat and was saved to your presets.", { handle })
  };
}

function roleResultSummary(request: ChatRoleChangeRequest | undefined): { title: string; detail: string } | undefined {
  if (!request || request.operations.length === 0) return undefined;
  if (request.operations.length > 1) {
    return { title: t("Role changes applied"), detail: t("{count} role changes were applied.", { count: request.operations.length }) };
  }

  const operation = request.operations[0];
  if (operation.type === "archive_role") {
    return { title: t("Role deleted"), detail: t("The role was deleted. Existing members keep working under it.") };
  }
  const roleName = operation.role.label.trim() || t("Role");
  if (operation.type === "create_role") {
    return { title: t("Role created"), detail: t("{roleName} was created.", { roleName }) };
  }
  return { title: t("Role updated"), detail: t("{roleName} was updated.", { roleName }) };
}

export function ChatAppToolReviewFooter(props: {
  primaryLabel: string;
  submitting: boolean;
  approveDisabled?: boolean;
  cancelLabel?: string;
  /** One more button after the card's own (the task box's Open in chat). */
  extra?: ReactNode;
  onCancel: () => void;
  onApprove: () => void;
}): JSX.Element {
  useLocale();
  return (
    <div className="chat-app-tool-review-footer">
      <button type="button" className="chat-app-tool-review-cancel" disabled={props.submitting} onClick={props.onCancel}>
        {t(props.cancelLabel ?? "Cancel")}
      </button>
      <Button type="button" variant="default" size="sm" className="chat-app-tool-review-submit"
        disabled={props.submitting || props.approveDisabled === true} onClick={props.onApprove}>
        {t(props.primaryLabel)}
      </Button>
      {props.extra}
    </div>
  );
}

export function approvalOptions(
  approval: ChatAppToolApproval,
  permissionRequest: ChatPermissionChangeRequest | undefined,
  roleRequest: ChatRoleChangeRequest | undefined,
  participantChange: ChatParticipantChangeRequest | undefined,
  participantRequest: ChatParticipantRequestApprovalRequest | undefined,
  toolPermissionRequest: ChatToolPermissionRequest | undefined,
  added: ChatRosterChangeOperation[],
  inferredParticipantRequest: boolean
): { key: string; label: string; approve: boolean; scope?: ChatAppToolApprovalScope }[] {
  const requester = chatParticipantReference(approval.requesterHandle);
  const denyLabel = t("No, tell {requester} what to do differently", { requester });
  if (roleRequest) {
    return [
      { key: "approve", label: t(roleRequest.operations.length === 1 ? "Apply role change" : "Apply role changes"), approve: true, scope: "chat" },
      { key: "deny", label: denyLabel, approve: false }
    ];
  }
  if (participantChange) {
    return [
      { key: "approve", label: t(participantChange.operations.length === 1 ? "Add member" : "Add members"), approve: true, scope: "chat" },
      { key: "deny", label: denyLabel, approve: false }
    ];
  }
  if (added.length > 0 && !permissionRequest && !participantRequest) {
    return [
      { key: "once", label: t(added.length === 1 ? "Add to this chat" : "Add these members to this chat"), approve: true, scope: "once" },
      { key: "chat", label: t("Add and remember for this chat"), approve: true, scope: "chat" },
      { key: "deny", label: added.length === 1 ? t("No, don't add {target}", { target: `@${added[0].participant.handle}` }) : t("No, don't add these members"), approve: false }
    ];
  }

  if (toolPermissionRequest && !chatToolPermissionAllowsChatScope(toolPermissionRequest)) {
    return [
      { key: "once", label: t("Yes, allow once"), approve: true, scope: "once" },
      { key: "deny", label: denyLabel, approve: false }
    ];
  }

  const chatOptionLabel = permissionRequest
    ? t("Yes, allow {requester} in this chat", { requester })
    : toolPermissionRequest
      ? toolPermissionRequest.chatScope
        ? t(chatToolPermissionScopeOptionLabel(toolPermissionRequest.chatScope))
        : t("Yes, allow {requester} to use {tool} in this chat", { requester, tool: toolPermissionRequest.toolName })
    : participantRequest
      ? participantRequest.requests.length === 1
        ? t("Yes, allow {requester} to ask {target}", { requester, target: chatParticipantReference(participantRequest.requests[0].target) })
        : t("Yes, allow {requester} to ask these members", { requester })
      : t("Yes, allow for this chat");
  return [
    { key: "once", label: t("Yes, allow once"), approve: true, scope: "once" },
    ...(inferredParticipantRequest ? [] : [{ key: "chat", label: chatOptionLabel, approve: true, scope: "chat" as ChatAppToolApprovalScope }]),
    { key: "deny", label: denyLabel, approve: false }
  ];
}

export function approvalQuestion(
  approval: ChatAppToolApproval,
  permissionRequest: ChatPermissionChangeRequest | undefined,
  roleRequest: ChatRoleChangeRequest | undefined,
  participantChange: ChatParticipantChangeRequest | undefined,
  participantRequest: ChatParticipantRequestApprovalRequest | undefined,
  toolPermissionRequest: ChatToolPermissionRequest | undefined
): string {
  const requester = chatParticipantReference(approval.requesterHandle);
  if (permissionRequest?.kind === "portable") {
    const right = approval.summary.replace(/^Grant @\S+\s+/, "");
    return t("Do you want to allow {requester} {right}?", { requester, right: t(right) });
  }
  if (permissionRequest?.kind === "shellRules") {
    return permissionRequest.rules.length === 1
      ? t("Do you want to allow {requester} to run this matching shell command?", { requester })
      : t("Do you want to allow {requester} to run these matching shell commands?", { requester });
  }
  if (permissionRequest?.kind === "providerNative") {
    return permissionRequest.allowedTools.length === 1
      ? t("Do you want to allow {requester} to use this provider-native tool?", { requester })
      : t("Do you want to allow {requester} to use these provider-native tools?", { requester });
  }
  if (permissionRequest?.kind === "githubApp") {
    return t("Do you want to allow {requester} GitHub App access to {repo}?", { requester, repo: permissionRequest.repository_full_name });
  }
  if (toolPermissionRequest) {
    const browserUse = browserPermissionUse(toolPermissionRequest.toolName, toolPermissionRequest.toolInput);
    if (browserUse) {
      const site = browserUse.replace(/^use /, "").replace(/ in the browser$/, "");
      return site === "a page"
        ? t("Do you want to allow {requester} to use a page in the browser?", { requester })
        : t("Do you want to allow {requester} to use {site} in the browser?", { requester, site });
    }
    return t("Do you want to allow {requester} to use {tool}?", { requester, tool: toolPermissionRequest.toolName });
  }
  if (participantRequest) {
    return participantRequest.requests.length === 1
      ? t("Do you want to allow {requester} to ask {target}?", { requester, target: chatParticipantReference(participantRequest.requests[0].target) })
      : t("Do you want to allow {requester} to ask these members?", { requester });
  }
  if (roleRequest) {
    if (roleRequest.operations.length === 1) {
      const opType = roleRequest.operations[0].type;
      return opType === "create_role"
        ? t("{requester} wants to create a role", { requester })
        : opType === "archive_role"
          ? t("{requester} wants to delete a role", { requester })
          : t("{requester} wants to edit a role", { requester });
    }
    return t("{requester} wants to change roles", { requester });
  }
  if (participantChange) {
    if (participantChange.newChat) return t("{requester} wants to start a chat", { requester });
    return participantChange.operations.length === 1
      ? t("{requester} wants to add a member", { requester })
      : t("{requester} wants to add members", { requester });
  }
  const action = approval.summary.replace(/^Add\s+/, "add ");
  return t("Do you want to allow {requester} to {action}?", { requester, action: t(action) });
}
