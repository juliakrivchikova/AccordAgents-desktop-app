import type { ChatAppToolCapability } from "./types";

export const CHAT_APP_TOOL_CAPABILITIES: ChatAppToolCapability[] = [
  "participants.manage",
  "participants.request",
  "compaction.request",
  "permissions.request",
  // The main session's own (shared/mainSession.ts): give a member a task
  // without a card, and start an Accord.
  "participants.delegate",
  "accord.start",
  // The main session's own, only while it compacts without asking: compact
  // another member's context (docs/main-session.md).
  "participants.compact",
  // The main session's own: answer members' approval cards and stop a
  // member (the User, 2026-11-30; docs/main-session.md).
  "participants.control",
  // A member whose CLI has no question tool of its own in this run asks the
  // User with the app's (app_chat_ask_user; the User, 2026-12-01).
  "questions.ask",
  // Roles and saved members (app_roles_*, app_roster_*): only where the
  // member manages members in a chat without a main session; a chat with a
  // main session has no roles at all (the User, 2026-12-06).
  "roles.manage",
  // Claude Code's permission prompt (app_tool_permission): only a Claude
  // Code member's CLI calls it (the User, 2026-12-06).
  "permissions.prompt",
  // Naming the chat (app_chat_set_title): in a chat with a main session only
  // the main session names it (the User, 2026-12-06).
  "chat.title",
  // Signing in to an MCP server from the chat (app_connector_sign_in): only
  // where the member's CLI can sign its live process in, Claude Code and
  // Codex (src/shared/connectorSignIn.ts; the User, 2026-12-06).
  "connectors.sign-in",
  // The chat's browser (app_browser_*): members that run on this computer,
  // while the User lets members use it.
  "browser.use",
  // The old names of the tools for papers (app_artifact_*), listed beside
  // those of now: a session from before the rename (oldPaperTools.ts).
  "papers.old-names"
];

export function normalizeChatAppToolCapabilities(value: unknown): ChatAppToolCapability[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const capabilities = new Set<ChatAppToolCapability>();
  for (const item of value) {
    if (typeof item === "string" && (CHAT_APP_TOOL_CAPABILITIES as string[]).includes(item)) {
      capabilities.add(item as ChatAppToolCapability);
    }
  }
  return Array.from(capabilities);
}

export function hasChatAppToolCapability(value: unknown, capability: ChatAppToolCapability): boolean {
  return normalizeChatAppToolCapabilities(value).includes(capability);
}

export function chatAppToolCapabilitiesEqual(left: unknown, right: unknown): boolean {
  return normalizeChatAppToolCapabilities(left).join("|") === normalizeChatAppToolCapabilities(right).join("|");
}
