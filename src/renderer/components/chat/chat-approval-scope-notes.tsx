import type {
  ChatParticipantRequestApprovalRequest,
  ChatPermissionChangeRequest
} from "../../../shared/types";
import { BROWSER_PERMISSION_TOOL, chatToolPermissionScopeSummary } from "../../../shared/toolPermissionScope";
import { t, useLocale } from "@/renderer/lib/i18n";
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
  useLocale();
  const { permissionRequest, toolPermissionRequest, participantRequest, codexRequest, inferredParticipantRequest, requesterLabel, appText } = props;
  // A page is used in many calls, so its grant is for the whole reply.
  const isBrowser = toolPermissionRequest?.toolName === BROWSER_PERMISSION_TOOL;
  return (
    <>
      {permissionRequest && (
        <p className="chat-app-tool-scope-note">
          {appText(t("Applies only to {requester}. Allow once expires after the next run; chat grants stay enabled for this member in this chat.", { requester: requesterLabel }))}
        </p>
      )}
      {toolPermissionRequest && (
        <p className="chat-app-tool-scope-note">
          {appText(toolPermissionRequest.agentMode === "auto" && !isBrowser
            ? t("Applies only to {requester}. Approvals in Auto are per occurrence and do not grant future calls.", { requester: requesterLabel })
            : toolPermissionRequest.chatScope
              ? isBrowser
                ? t("Applies only to {requester}. Allow once holds until its reply ends; the chat grant lets it {scope} in this chat without asking.", { requester: requesterLabel, scope: t(chatToolPermissionScopeSummary(toolPermissionRequest.toolName, toolPermissionRequest.chatScope)) })
                : t("Applies only to {requester}. Allow once approves this blocked call; the chat grant lets it {scope} in this chat without asking.", { requester: requesterLabel, scope: t(chatToolPermissionScopeSummary(toolPermissionRequest.toolName, toolPermissionRequest.chatScope)) })
              : !chatToolPermissionAllowsChatScope(toolPermissionRequest)
                ? isBrowser
                  ? t("Applies only to {requester}. Allow once holds until its reply ends; the next reply asks again.", { requester: requesterLabel })
                  : t("Applies only to {requester}. Allow once approves this blocked call; the next one asks again.", { requester: requesterLabel })
                : isBrowser
                  ? t("Applies only to {requester}. Allow once holds until its reply ends; chat grants apply to future {tool} calls from this member in this chat.", { requester: requesterLabel, tool: toolPermissionRequest.toolName })
                  : t("Applies only to {requester}. Allow once approves this blocked call; chat grants apply to future {tool} calls from this member in this chat.", { requester: requesterLabel, tool: toolPermissionRequest.toolName }))}
        </p>
      )}
      {participantRequest && (
        <p className="chat-app-tool-scope-note">
          {appText(participantRequest.requests.length === 1
            ? inferredParticipantRequest
              ? t("Approval runs the requested member and then returns to {requester} after replies or errors. Inferred requests are approved one time.", { requester: requesterLabel })
              : t("Approval runs the requested member and then returns to {requester} after replies or errors. Chat grants apply only to this requester and target set.", { requester: requesterLabel })
            : inferredParticipantRequest
              ? t("Approval runs the requested members and then returns to {requester} after replies or errors. Inferred requests are approved one time.", { requester: requesterLabel })
              : t("Approval runs the requested members and then returns to {requester} after replies or errors. Chat grants apply only to this requester and target set.", { requester: requesterLabel }))}
        </p>
      )}
      {codexRequest && (
        <p className="chat-app-tool-scope-note">
          {t("This decision applies only to the blocked Codex callback. Session options stay inside this Codex session and do not create a chat-wide grant.")}
        </p>
      )}
    </>
  );
}
