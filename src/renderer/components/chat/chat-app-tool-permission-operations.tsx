import type { ChatParticipantRequestApprovalRequest, ChatPermissionChangeRequest, ChatToolPermissionRequest } from "../../../shared/types";
import { browserPermissionPage } from "../../../shared/toolPermissionScope";
import { t, useLocale } from "@/renderer/lib/i18n";
import { chatParticipantReference } from "../conversation/conversation-display";
import { chatPermissionGrantDescription, chatPermissionGrantLabel } from "./chat-conversation-data";
import { useSessionsViewText } from "./chat-sessions-links";

export function ChatAppToolPermissionOperation({ request }: { request: ChatPermissionChangeRequest }): JSX.Element {
  useLocale();
  if (request.kind === "shellRules") {
    return (
      <div className="chat-app-tool-roster-list">
        {request.rules.map((rule, index) => (
          <div className="chat-app-tool-roster-item" key={`${rule.action}-${rule.match}-${rule.pattern}-${index}`}>
            <strong>{t(`Shell ${rule.action}`)}</strong>
            <span>{t(rule.match)} <code>{rule.pattern}</code></span>
          </div>
        ))}
      </div>
    );
  }
  if (request.kind === "providerNative") {
    return (
      <div className="chat-app-tool-roster-list">
        {request.allowedTools.map((token) => (
          <div className="chat-app-tool-roster-item" key={token}>
            <strong>{t("Claude only")}</strong>
            <span><code>{token}</code></span>
          </div>
        ))}
      </div>
    );
  }
  if (request.kind === "githubApp") {
    return (
      <div className="chat-app-tool-roster-list">
        <div className="chat-app-tool-roster-item">
          <strong>{t("Repository")}</strong>
          <span><code>{request.repository_full_name}</code></span>
        </div>
        {request.permissions.map((permission) => (
          <div className="chat-app-tool-roster-item" key={permission}>
            <strong>{t("GitHub App")}</strong>
            <span><code>{permission}</code></span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="chat-app-tool-roster-list">
      {request.permissions.map((permission) => (
        <div className="chat-app-tool-roster-item" key={permission}>
          <strong>{t(chatPermissionGrantLabel(permission))}</strong>
          <span>{t(chatPermissionGrantDescription(permission))}</span>
        </div>
      ))}
    </div>
  );
}

export function ChatAppToolPermissionPromptOperation({ request }: { request: ChatToolPermissionRequest }): JSX.Element {
  useLocale();
  const page = browserPermissionPage(request.toolName, request.toolInput);
  if (page) {
    return (
      <div className="chat-app-tool-roster-list">
        <div className="chat-app-tool-roster-item">
          <strong>{t("Page")}</strong>
          <span className="wrap-anywhere"><code>{page}</code></span>
        </div>
      </div>
    );
  }
  const inputPreview = JSON.stringify(request.toolInput ?? {}, null, 2);
  return (
    <div className="chat-app-tool-roster-list">
      <div className="chat-app-tool-roster-item">
        <strong>{t("Tool request")}</strong>
        <span><code>{request.toolName}</code></span>
      </div>
      <div className="chat-app-tool-roster-item is-tool-input">
        <strong>{t("Input")}</strong>
        <pre>{inputPreview}</pre>
      </div>
    </div>
  );
}

export function ChatAppToolParticipantRequestOperation({ request, requesterHandle }: { request: ChatParticipantRequestApprovalRequest; requesterHandle: string }): JSX.Element {
  useLocale();
  const appText = useSessionsViewText();
  return (
    <div className="chat-app-tool-roster-list">
      {request.requests.map((item, index) => (
        <div className="chat-app-tool-roster-item" key={`${item.target}-${index}`}>
          <strong>{appText(t("{requester} asks {target}", { requester: chatParticipantReference(requesterHandle), target: chatParticipantReference(item.target) }))}</strong>
          <span>{item.prompt}</span>
        </div>
      ))}
    </div>
  );
}
