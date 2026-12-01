import { Fragment } from "react";
import { codexApprovalFacts } from "../../../shared/codexApproval";
import type { ChatCodexApprovalRequest } from "../../../shared/types";
import { chatCodexApprovalShowsCancel } from "./chat-codex-approval-presentation";

/** Grok's own name for the action ("Write `a.txt`"), its quoted parts as code. */
function titleWithCode(title: string): JSX.Element {
  return <>{title.split("`").map((part, index) => index % 2 === 1 ? <code key={index}>{part}</code> : part)}</>;
}

function actionLabel(request: ChatCodexApprovalRequest): string | JSX.Element {
  if (chatCodexApprovalShowsCancel(request)) return "Auto Review denied";
  if (request.action === "plan") return "Plan approval";
  // Grok names the action itself ("Write `a.txt`", "Execute `ls`").
  if (request.title) return titleWithCode(request.title);
  if (request.action === "command") return "Protected command";
  if (request.action === "permissions") return "Additional permissions";
  if (request.action === "network") return "Protected network access";
  if (request.action === "mcpToolCall") return "Protected MCP tool call";
  return "Protected file changes";
}

export function ChatCodexApprovalOperation({ request }: { request: ChatCodexApprovalRequest }): JSX.Element {
  return (
    <div className="chat-codex-approval-operation" data-testid="codex-approval-details">
      <div className="chat-app-tool-review-chip">{actionLabel(request)}</div>
      {request.command && <pre className="chat-codex-approval-command"><code>{request.command}</code></pre>}
      {request.plan && <pre className="chat-codex-approval-command"><code>{request.plan}</code></pre>}
      {request.commandActions && request.commandActions.length > 0 && (
        <ul className="chat-codex-approval-actions" aria-label="Parsed command actions">
          {request.commandActions.map((action, index) => (
            <li key={`${action.type}:${action.command}:${index}`}>
              <span>{action.name ?? action.type}</span>
              <code>{action.path ?? action.query ?? action.command}</code>
            </li>
          ))}
        </ul>
      )}
      <dl className="chat-codex-approval-facts">
        {codexApprovalFacts(request).map((fact) => <Fragment key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></Fragment>)}
      </dl>
      {request.fileChanges && request.fileChanges.length > 0 && (
        <ul className="chat-codex-approval-files" aria-label="Requested file changes">
          {request.fileChanges.map((change) => (
            <li key={`${change.change}:${change.path}`}>
              <span>{change.change}</span>
              <code>{change.path}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
