import type {
  ChatParticipantRequestApprovalRequest,
  ChatPermissionChangeRequest
} from "../../../shared/types";
import { BROWSER_PERMISSION_TOOL, chatToolPermissionScopeSummary } from "../../../shared/toolPermissionScope";
import { chatToolPermissionAllowsChatScope } from "./chat-app-tool-data";
import type { chatCodexApprovalRequest, chatToolPermissionRequest } from "./chat-conversation-data";

/** What an answer applies to, under the question of a generic approval. */
export function ChatApprovalScopeNotes(props: {
  permissionRequest?: ChatPermissionChangeRequest;
  toolPermissionRequest?: NonNullable<ReturnType<typeof chatToolPermissionRequest>>;
  participantRequest?: ChatParticipantRequestApprovalRequest;
  codexRequest?: ReturnType<typeof chatCodexApprovalRequest>;
  inferredParticipantRequest: boolean;
  requesterLabel: string;
  appText: (text: string) => string;
}): JSX.Element {
  const { permissionRequest, toolPermissionRequest, participantRequest, codexRequest, inferredParticipantRequest, requesterLabel, appText } = props;
  // A page is used in many calls, so its grant is for the whole reply.
  const once = toolPermissionRequest?.toolName === BROWSER_PERMISSION_TOOL
    ? { grants: "Allow once holds until its reply ends", next: "the next reply asks again" }
    : { grants: "Allow once approves this blocked call", next: "the next one asks again" };
  return (
    <>
      {permissionRequest && (
        <p className="chat-app-tool-scope-note">
          {appText(`Applies only to ${requesterLabel}. Allow once expires after the next run; chat grants stay enabled for this member in this chat.`)}
        </p>
      )}
      {toolPermissionRequest && (
        <p className="chat-app-tool-scope-note">
          {appText(toolPermissionRequest.agentMode === "auto" && toolPermissionRequest.toolName !== BROWSER_PERMISSION_TOOL
            ? `Applies only to ${requesterLabel}. Claude Auto approvals are per occurrence and do not grant future calls.`
            : toolPermissionRequest.chatScope
              ? `Applies only to ${requesterLabel}. ${once.grants}; the chat grant lets it ${chatToolPermissionScopeSummary(toolPermissionRequest.toolName, toolPermissionRequest.chatScope)} in this chat without asking.`
              : !chatToolPermissionAllowsChatScope(toolPermissionRequest)
                ? `Applies only to ${requesterLabel}. ${once.grants}; ${once.next}.`
                : `Applies only to ${requesterLabel}. ${once.grants}; chat grants apply to future ${toolPermissionRequest.toolName} calls from this member in this chat.`)}
        </p>
      )}
      {participantRequest && (
        <p className="chat-app-tool-scope-note">
          {appText(`Approval runs the requested member${participantRequest.requests.length === 1 ? "" : "s"} and then returns to ${requesterLabel} after replies or errors. ${inferredParticipantRequest ? "Inferred requests are approved one time." : "Chat grants apply only to this requester and target set."}`)}
        </p>
      )}
      {codexRequest && (
        <p className="chat-app-tool-scope-note">
          This decision applies only to the blocked Codex callback. Session options stay inside this Codex session and do not create a chat-wide grant.
        </p>
      )}
    </>
  );
}
