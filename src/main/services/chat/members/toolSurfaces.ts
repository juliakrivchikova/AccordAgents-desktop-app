import { normalizeAgentToolSurface, type AgentToolSurface } from "../../../../shared/agentToolSurface";
import type { Conversation } from "../../../../shared/types";
import type { ChatDependencies } from "../dependencies";
import type { ChatModules } from "../modules";
import { chatSessions } from "./identity";

/** What each member's CLI said its session can use, kept in the chat's
 *  local metadata as its context use is (`agentToolSurfaceByParticipant`);
 *  a member elsewhere reports it with its turn's end (ServerChat). */
const KEY = "agentToolSurfaceByParticipant";

function surfaces(value: unknown): Record<string, AgentToolSurface> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const byParticipant: Record<string, AgentToolSurface> = {};
  for (const [participantId, surface] of Object.entries(value)) {
    const normalized = normalizeAgentToolSurface(surface);
    if (normalized) byParticipant[participantId] = normalized;
  }
  return byParticipant;
}

export function agentToolSurfaceByParticipant(conversation: Conversation): Record<string, AgentToolSurface> {
  return surfaces(conversation.metadata[KEY]);
}

/** The report of the member's latest turn replaces what was kept, whatever
 *  its CLI's clock said: it is stamped with when this device heard it, so a
 *  device whose clock runs late never loses to an older report. */
export function updateParticipantToolSurface(conversation: Conversation, participantId: string, surface: AgentToolSurface | undefined): void {
  const valid = normalizeAgentToolSurface(surface);
  if (!valid) return;
  const report = normalizeAgentToolSurface({ ...valid, updatedAt: new Date().toISOString() });
  if (!report) return;
  const current = agentToolSurfaceByParticipant(conversation);
  conversation.metadata = { ...conversation.metadata, [KEY]: { ...current, [participantId]: report } };
}

/** A report that changed after the reply it came with ended (a slow MCP
 *  server connected): saved while the member still runs that CLI session. It
 *  is not activity in the chat, so `updatedAt` stays and no chat turns unread. */
export function saveLateToolSurface(
  chat: Pick<ChatModules, "store">,
  deps: Pick<ChatDependencies, "debugLogs">,
  member: { conversationId: string; participantId: string; sessionId: string },
  surface: AgentToolSurface
): void {
  const conversation = { id: member.conversationId, kind: "chat", messages: [], metadata: {} } as unknown as Conversation;
  void chat.store.withSavedChat(conversation, async () => {
    if (chatSessions(conversation).find((session) => session.participantId === member.participantId)?.sessionId !== member.sessionId) return;
    updateParticipantToolSurface(conversation, member.participantId, surface);
    await chat.store.saveConversation(conversation);
  }).catch((error) => deps.debugLogs.write("chat.tool-surface.late-save-failed", {
    conversationId: member.conversationId, participantId: member.participantId, message: error instanceof Error ? error.message : String(error)
  })).catch(() => undefined);
}

/** A stored copy and the current one: each member's newer report. */
export function mergeAgentToolSurfaceRecords(stored: unknown, current: unknown): Record<string, AgentToolSurface> | undefined {
  const left = surfaces(stored);
  const right = surfaces(current);
  const merged: Record<string, AgentToolSurface> = { ...left };
  for (const [participantId, surface] of Object.entries(right)) {
    const kept = merged[participantId];
    if (!kept || surface.updatedAt >= kept.updatedAt) merged[participantId] = surface;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}
