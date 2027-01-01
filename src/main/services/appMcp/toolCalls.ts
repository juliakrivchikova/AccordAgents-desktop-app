import { hasChatAppToolCapability } from "../../../shared/appTools";
import {
  APP_ROSTER_REQUEST_CHANGE_TOOL, APP_ROSTER_DESCRIBE_OPTIONS_TOOL, APP_ROLES_REQUEST_CHANGE_TOOL,
  APP_ROLES_DESCRIBE_OPTIONS_TOOL, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, APP_PARTICIPANTS_DESCRIBE_OPTIONS_TOOL,
  APP_PERMISSIONS_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL, APP_CHAT_REQUEST_PARTICIPANTS_TOOL,
  APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CONNECTOR_SIGN_IN_TOOL, APP_CHAT_GET_PARTICIPANT_REQUEST_STATUS_TOOL, APP_CHAT_CHANGE_REQUEST_TOOL,
  APP_CHAT_GET_CONTEXT_TOOL, APP_CHAT_GET_PARTICIPANTS_TOOL, APP_CHAT_GET_PARTICIPANT_ACTIVITY_TOOL, APP_CHAT_READ_MESSAGES_TOOL,
  APP_CHAT_LIST_ATTACHMENTS_TOOL, APP_CHAT_READ_ATTACHMENT_TOOL, APP_CHAT_EXPORT_ATTACHMENT_TOOL, APP_CHAT_REACT_TOOL,
  APP_CHAT_SEND_MESSAGE_TOOL, APP_CHAT_SET_TITLE_TOOL, APP_CHAT_DELEGATE_TASK_TOOL, APP_CHAT_START_ACCORD_TOOL,
  APP_CHAT_COMPACT_PARTICIPANT_TOOL, APP_CHAT_ANSWER_APPROVAL_TOOL, APP_CHAT_ASK_USER_TOOL, APP_CHAT_STOP_PARTICIPANT_TOOL,
  APP_ARTIFACT_TOOL_NAMES, APP_SCRIPT_TOOL_NAMES, APP_MEMORY_TOOL_NAMES, APP_TASK_TOOL_NAMES, APP_URGENT_ALERT_TOOL, APP_TOOL_PERMISSION_WAIT_MS,
  APP_CHAT_CREATE_TOOL, APP_COMMENT_TOOL_NAMES, APP_CROSS_CHAT_TOOL_NAMES,
  APP_ENVIRONMENT_SAVE_TOOL, isAppBrowserTool, toolNameNow
} from "../../../shared/appMcpToolContracts";
import { CONNECTOR_CALL_WAIT_MS } from "../../../shared/connectorSignIn";
import { appToolPolicyDenialCode, diagnosticToolName, structuredToolDenialCode, toolImageResult, toolPartsResult, toolTextResult } from "./toolResults";
import type { AppMcpActor } from "./types";
import type { AppMcpModules } from "./modules";
import type { AppMcpDependencies } from "./dependencies";

/** The longest the app takes over a call of its tools other than Claude
 *  Code's permission prompt: what Claude Code's own limit for the app's
 *  server was before question cards (a permission card's wait and five
 *  minutes more). */
export const APP_TOOL_CALL_LIMIT_MS = APP_TOOL_PERMISSION_WAIT_MS + 5 * 60_000;
/** Connecting a new server may wait on two cards, one after the other. */
export const CONNECTOR_CALL_LIMIT_MS = CONNECTOR_CALL_WAIT_MS + 5 * 60_000;

function withinAppToolLimit<T>(call: Promise<T>, toolName: string, onLimit: () => void): Promise<T> {
  const limitMs = toolName === APP_CONNECTOR_SIGN_IN_TOOL ? CONNECTOR_CALL_LIMIT_MS : APP_TOOL_CALL_LIMIT_MS;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onLimit();
      reject(new Error(`The app did not finish ${toolName} within ${Math.round(limitMs / 60_000)} minutes.`));
    }, limitMs);
    timer.unref?.();
  });
  return Promise.race([call, limit]).finally(() => clearTimeout(timer));
}

/** The role and saved-member tools: for a member that manages members in a
 *  chat without a main session (roles.manage); a chat with one has no roles
 *  (the User, 2026-12-06). */
function requireRoles(actor: AppMcpActor): void {
  if (!hasChatAppToolCapability(actor.capabilities, "participants.manage")) {
    throw new Error("This member is not allowed to manage chat members.");
  }
  if (!hasChatAppToolCapability(actor.capabilities, "roles.manage")) {
    throw new Error("Roles and saved members are not used in this chat: a new member is added with app_chat_delegate_task (without task when User asked to add one with no work named).");
  }
}

const withToolNameNow = (params: unknown): unknown => {
  const name = (params as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" ? { ...(params as object), name: toolNameNow(name) } : params;
};

/** Calls the tool a member asked for. */
export class ToolCalls {
  constructor(
    private readonly mcp: Pick<AppMcpModules, "toolHandlers">,
    private readonly deps: Pick<AppMcpDependencies, "debugLogs">
  ) {}

  async callTool(actor: AppMcpActor, asked: unknown, signal?: AbortSignal): Promise<unknown> {
    const params = withToolNameNow(asked);
    const toolName = diagnosticToolName(params);
    try {
      // Claude Code's permission prompt waits as long as a question card may
      // (the turn's own time limit), and Claude Code is told to wait that long
      // for the app's server (CLAUDE_APP_MCP_TOOL_TIMEOUT_MS); every other app
      // tool keeps the limit it had, so a call that hangs still ends.
      // Past the limit the call is also aborted, as when the CLI gives up on
      // it: a card it raised closes instead of waiting for nobody.
      const limit = new AbortController();
      const unlimited = toolName === APP_TOOL_PERMISSION_TOOL;
      const callSignal = unlimited ? signal : signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
      const call = this.callToolUnchecked(actor, params, callSignal);
      const result = unlimited ? await call : await withinAppToolLimit(call, toolName, () => limit.abort(new Error("The app tool call ran out of time.")));
      const denialCode = structuredToolDenialCode(result);
      if (denialCode) {
        this.logToolDenial(actor, toolName, "first-party-app-server-policy", denialCode);
      }
      return result;
    } catch (error) {
      const denialCode = appToolPolicyDenialCode(error);
      if (denialCode) {
        this.logToolDenial(actor, toolName, "first-party-app-server-policy", denialCode);
      } else {
        this.logToolDenial(
          actor,
          toolName,
          "unknown-provider-or-runtime-behavior",
          "APP_TOOL_UNCLASSIFIED_FAILURE",
          ["stable app error code"]
        );
      }
      throw error;
    }
  }

  private async callToolUnchecked(actor: AppMcpActor, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      throw new Error("Tool call params are required.");
    }
    const record = params as { name?: unknown; arguments?: unknown };
    if (typeof record.name === "string" && (APP_ARTIFACT_TOOL_NAMES as readonly string[]).includes(record.name)) {
      if (!this.mcp.toolHandlers.artifactToolHandler) {
        throw new Error("Paper tools are not available.");
      }
      return toolImageResult(await this.mcp.toolHandlers.artifactToolHandler(actor, record.name, record.arguments));
    }
    if (record.name === APP_URGENT_ALERT_TOOL) {
      if (!this.mcp.toolHandlers.urgentAlertToolHandler) {
        throw new Error("Urgent alerts are not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.urgentAlertToolHandler(actor, record.arguments));
    }
    if (typeof record.name === "string" && (APP_MEMORY_TOOL_NAMES as readonly string[]).includes(record.name)) {
      if (!this.mcp.toolHandlers.memoryToolHandler) {
        throw new Error("Memory is not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.memoryToolHandler(actor, record.name, record.arguments));
    }
    if (typeof record.name === "string" && (APP_TASK_TOOL_NAMES as readonly string[]).includes(record.name)) {
      if (!this.mcp.toolHandlers.taskToolHandler) {
        throw new Error("Tasks are not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.taskToolHandler(actor, record.name, record.arguments));
    }
    if (typeof record.name === "string" && (APP_CROSS_CHAT_TOOL_NAMES as readonly string[]).includes(record.name)) {
      if (record.name === APP_CHAT_CREATE_TOOL && !hasChatAppToolCapability(actor.capabilities, "participants.delegate")) {
        throw new Error("Only a chat's main session starts new chats; ask it to.");
      }
      if (!this.mcp.toolHandlers.crossChatToolHandler) {
        throw new Error("Writing to other chats is not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.crossChatToolHandler(actor, record.name, record.arguments));
    }
    if (typeof record.name === "string" && (APP_COMMENT_TOOL_NAMES as readonly string[]).includes(record.name)) {
      if (!this.mcp.toolHandlers.commentToolHandler) {
        throw new Error("Comments are not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.commentToolHandler(actor, record.name, record.arguments));
    }
    if (typeof record.name === "string" && (APP_SCRIPT_TOOL_NAMES as readonly string[]).includes(record.name)) {
      if (!this.mcp.toolHandlers.scriptToolHandler) {
        throw new Error("Scheduled tasks are not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.scriptToolHandler(actor, record.name, record.arguments));
    }
    if (isAppBrowserTool(record.name)) {
      const { browserTools } = this.mcp.toolHandlers;
      if (!browserTools || !hasChatAppToolCapability(actor.capabilities, "browser.use")) {
        throw new Error("The browser is not available to this member.");
      }
      return toolPartsResult(await browserTools.call(actor, record.name, record.arguments, signal));
    }
    if (record.name === APP_ENVIRONMENT_SAVE_TOOL) {
      if (!this.mcp.toolHandlers.environmentToolHandler) {
        throw new Error("Saving into Settings → Environment is not available on this host yet.");
      }
      return toolTextResult(await this.mcp.toolHandlers.environmentToolHandler(actor, record.arguments));
    }
    if (
      record.name !== APP_ROSTER_DESCRIBE_OPTIONS_TOOL &&
      record.name !== APP_ROSTER_REQUEST_CHANGE_TOOL &&
      record.name !== APP_ROLES_DESCRIBE_OPTIONS_TOOL &&
      record.name !== APP_ROLES_REQUEST_CHANGE_TOOL &&
      record.name !== APP_PARTICIPANTS_DESCRIBE_OPTIONS_TOOL &&
      record.name !== APP_PARTICIPANTS_REQUEST_CHANGE_TOOL &&
      record.name !== APP_PERMISSIONS_REQUEST_CHANGE_TOOL &&
      record.name !== APP_TOOL_PERMISSION_TOOL &&
      record.name !== APP_CONNECTOR_SIGN_IN_TOOL &&
      record.name !== APP_CHAT_REQUEST_PARTICIPANTS_TOOL &&
      record.name !== APP_CHAT_REQUEST_COMPACTION_TOOL &&
      record.name !== APP_CHAT_GET_PARTICIPANT_REQUEST_STATUS_TOOL &&
      record.name !== APP_CHAT_CHANGE_REQUEST_TOOL &&
      record.name !== APP_CHAT_GET_CONTEXT_TOOL &&
      record.name !== APP_CHAT_GET_PARTICIPANTS_TOOL &&
      record.name !== APP_CHAT_GET_PARTICIPANT_ACTIVITY_TOOL &&
      record.name !== APP_CHAT_READ_MESSAGES_TOOL &&
      record.name !== APP_CHAT_LIST_ATTACHMENTS_TOOL &&
      record.name !== APP_CHAT_READ_ATTACHMENT_TOOL &&
      record.name !== APP_CHAT_EXPORT_ATTACHMENT_TOOL &&
      record.name !== APP_CHAT_REACT_TOOL &&
      record.name !== APP_CHAT_SEND_MESSAGE_TOOL &&
      record.name !== APP_CHAT_SET_TITLE_TOOL &&
      record.name !== APP_CHAT_DELEGATE_TASK_TOOL &&
      record.name !== APP_CHAT_START_ACCORD_TOOL &&
      record.name !== APP_CHAT_COMPACT_PARTICIPANT_TOOL &&
      record.name !== APP_CHAT_ANSWER_APPROVAL_TOOL &&
      record.name !== APP_CHAT_ASK_USER_TOOL &&
      record.name !== APP_CHAT_STOP_PARTICIPANT_TOOL
    ) {
      throw new Error(`Unknown app tool: ${String(record.name ?? "")}.`);
    }
    if (record.name === APP_TOOL_PERMISSION_TOOL) {
      // Only Claude Code's CLI calls it (permissions.prompt).
      if (!hasChatAppToolCapability(actor.capabilities, "permissions.request") || !hasChatAppToolCapability(actor.capabilities, "permissions.prompt")) {
        throw new Error("This member is not allowed to request tool permissions.");
      }
      if (!this.mcp.toolHandlers.toolPermissionHandler) {
        throw new Error("Tool permission handling is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.toolPermissionHandler(actor, record.arguments, signal));
    }
    if (record.name === APP_CONNECTOR_SIGN_IN_TOOL) {
      // Only CLIs that sign their live process in (connectors.sign-in).
      if (!hasChatAppToolCapability(actor.capabilities, "permissions.request") || !hasChatAppToolCapability(actor.capabilities, "connectors.sign-in")) {
        throw new Error("This member is not allowed to ask for sign-ins.");
      }
      if (!this.mcp.toolHandlers.connectorSignInHandler) {
        throw new Error("Connector sign-in is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.connectorSignInHandler(actor, record.arguments, signal));
    }
    if (record.name === APP_CHAT_GET_CONTEXT_TOOL) {
      if (!this.mcp.toolHandlers.chatContextHandler) {
        throw new Error("Chat context discovery is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatContextHandler(actor));
    }
    if (record.name === APP_CHAT_GET_PARTICIPANTS_TOOL) {
      if (!this.mcp.toolHandlers.chatParticipantsHandler) {
        throw new Error("Chat member discovery is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatParticipantsHandler(actor));
    }
    if (record.name === APP_CHAT_GET_PARTICIPANT_ACTIVITY_TOOL) {
      if (!this.mcp.toolHandlers.chatParticipantActivityHandler) {
        throw new Error("Chat member activity is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatParticipantActivityHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_READ_MESSAGES_TOOL) {
      if (!this.mcp.toolHandlers.chatMessagesHandler) {
        throw new Error("Chat message reading is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatMessagesHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_LIST_ATTACHMENTS_TOOL) {
      if (!this.mcp.toolHandlers.chatAttachmentListHandler) {
        throw new Error("Chat attachment listing is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatAttachmentListHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_READ_ATTACHMENT_TOOL) {
      if (!this.mcp.toolHandlers.chatAttachmentReadHandler) {
        throw new Error("Chat attachment reading is not available.");
      }
      return toolImageResult(await this.mcp.toolHandlers.chatAttachmentReadHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_EXPORT_ATTACHMENT_TOOL) {
      if (!this.mcp.toolHandlers.chatAttachmentExportHandler) {
        throw new Error("Chat attachment exporting is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatAttachmentExportHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_REACT_TOOL) {
      if (!this.mcp.toolHandlers.chatReactHandler) {
        throw new Error("Chat reaction handling is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatReactHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_SEND_MESSAGE_TOOL) {
      if (!this.mcp.toolHandlers.chatSendMessageHandler) {
        throw new Error("Chat message sending is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatSendMessageHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_SET_TITLE_TOOL) {
      if (!this.mcp.toolHandlers.chatSetTitleHandler) {
        throw new Error("Chat title setting is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatSetTitleHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_DELEGATE_TASK_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.delegate")) {
        throw new Error("Only the chat's main session can delegate tasks to new members.");
      }
      if (!this.mcp.toolHandlers.chatDelegateTaskHandler) {
        throw new Error("Task delegation is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatDelegateTaskHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_START_ACCORD_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "accord.start")) {
        throw new Error("Only the chat's main session can start an Accord; ask it to.");
      }
      if (!this.mcp.toolHandlers.chatStartAccordHandler) {
        throw new Error("Starting an Accord is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatStartAccordHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_COMPACT_PARTICIPANT_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.compact")) {
        throw new Error("Only the chat's main session compacts other members, and only while it compacts without asking.");
      }
      if (!this.mcp.toolHandlers.chatCompactParticipantHandler) {
        throw new Error("Compacting another member is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatCompactParticipantHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_ASK_USER_TOOL) {
      if (!this.mcp.toolHandlers.chatAskUserHandler) {
        throw new Error("Asking User questions is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatAskUserHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_ANSWER_APPROVAL_TOOL || record.name === APP_CHAT_STOP_PARTICIPANT_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.control")) {
        throw new Error("Only the chat's main session answers members' approval cards and stops members.");
      }
      const handler = record.name === APP_CHAT_ANSWER_APPROVAL_TOOL
        ? this.mcp.toolHandlers.chatAnswerApprovalHandler
        : this.mcp.toolHandlers.chatStopParticipantHandler;
      if (!handler) {
        throw new Error(record.name === APP_CHAT_ANSWER_APPROVAL_TOOL ? "Answering members' cards is not available." : "Stopping a member is not available.");
      }
      return toolTextResult(await handler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_REQUEST_PARTICIPANTS_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.request")) {
        throw new Error("This member is not allowed to request other members.");
      }
      if (!this.mcp.toolHandlers.chatParticipantRequestHandler) {
        throw new Error("Chat member request handling is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatParticipantRequestHandler(actor, record.arguments, signal));
    }
    if (record.name === APP_CHAT_REQUEST_COMPACTION_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "compaction.request")) {
        throw new Error("This member is not allowed to request context compaction.");
      }
      if (!this.mcp.toolHandlers.chatCompactionRequestHandler) {
        throw new Error("Chat compaction request handling is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatCompactionRequestHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_GET_PARTICIPANT_REQUEST_STATUS_TOOL) {
      if (!this.mcp.toolHandlers.chatParticipantRequestStatusHandler) {
        throw new Error("Chat member request status is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatParticipantRequestStatusHandler(actor, record.arguments));
    }
    if (record.name === APP_CHAT_CHANGE_REQUEST_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.request")) {
        throw new Error("This member is not allowed to request other members.");
      }
      if (!this.mcp.toolHandlers.chatChangeRequestHandler) {
        throw new Error("Changing a member request is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.chatChangeRequestHandler(actor, record.arguments));
    }
    if (record.name === APP_PERMISSIONS_REQUEST_CHANGE_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "permissions.request")) {
        throw new Error("This member is not allowed to request permission changes.");
      }
      if (!this.mcp.toolHandlers.permissionChangeHandler) {
        throw new Error("Permission request handling is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.permissionChangeHandler(actor, record.arguments));
    }
    if (record.name === APP_ROSTER_DESCRIBE_OPTIONS_TOOL) {
      requireRoles(actor);
      if (!this.mcp.toolHandlers.rosterOptionsHandler) {
        throw new Error("Roster option discovery is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.rosterOptionsHandler(actor));
    }
    if (record.name === APP_ROLES_DESCRIBE_OPTIONS_TOOL) {
      requireRoles(actor);
      if (!this.mcp.toolHandlers.roleOptionsHandler) {
        throw new Error("Role option discovery is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.roleOptionsHandler(actor));
    }
    if (record.name === APP_ROLES_REQUEST_CHANGE_TOOL) {
      requireRoles(actor);
      if (!this.mcp.toolHandlers.roleChangeHandler) {
        throw new Error("Role management is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.roleChangeHandler(actor, record.arguments));
    }
    if (record.name === APP_PARTICIPANTS_DESCRIBE_OPTIONS_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.manage")) {
        throw new Error("This member is not allowed to manage chat members.");
      }
      if (!this.mcp.toolHandlers.participantOptionsHandler) {
        throw new Error("Member option discovery is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.participantOptionsHandler(actor));
    }
    if (record.name === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.manage")) {
        throw new Error("This member is not allowed to manage chat members.");
      }
      if (!this.mcp.toolHandlers.participantChangeHandler) {
        throw new Error("Member management is not available.");
      }
      return toolTextResult(await this.mcp.toolHandlers.participantChangeHandler(actor, record.arguments));
    }
    requireRoles(actor);
    if (!this.mcp.toolHandlers.rosterChangeHandler) {
      throw new Error("Roster management is not available.");
    }
    return toolTextResult(await this.mcp.toolHandlers.rosterChangeHandler(actor, record.arguments));
  }

  private logToolDenial(
    actor: AppMcpActor,
    toolName: string,
    layer: "first-party-app-server-policy" | "unknown-provider-or-runtime-behavior",
    code: string,
    missingEvidence: string[] = []
  ): void {
    void this.deps.debugLogs?.write("app.mcp.denial", {
      layer,
      code,
      toolName,
      conversationId: actor.conversationId,
      participantId: actor.participantId,
      runId: actor.runId ?? null,
      missingEvidence
    });
  }
}
