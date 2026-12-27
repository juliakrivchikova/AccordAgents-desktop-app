import type { ChatParticipant, ChatParticipantChangeRequest, ChatPendingDelegation } from "../../../../shared/types";
import type { MemberPlace } from "../../../../shared/subagentReadiness";
import type { ChatTaskDelegationInput } from "../../../../shared/taskDelegationInput";
import type { ChatAppMcpActor } from "../types";
import { normalizeChatAgentMode } from "../../../../shared/agentPermissions";
import { cloudRunSelection, type CloudRunSelection } from "../../../../shared/cloudRunPreparation";

// Where the main session's new member runs (the User, 2026-12-20: «надо
// выбирать свою же unless нет веской причины делать по другому, если все же
// решение создать на другой - это всегда через аппрув пользователя»).

/** The place a delegation names, "computer" or one of her machines by name or
 *  id: undefined when it is the main session's own, why when it is unknown. */
export function namedOtherPlace(main: Pick<ChatParticipant, "homeMachineId">, places: readonly MemberPlace[], named: string): MemberPlace | { unknown: string } | undefined {
  const key = named.trim().toLowerCase();
  const place = places.find((item) => key === "computer" ? !item.id : item.id?.toLowerCase() === key || item.name.toLowerCase() === key);
  if (!place) {
    const known = places.map((item) => item.id ? `"${item.name}"` : "\"computer\" (User's computer)").join(", ");
    return { unknown: `No place "${named}": ${known ? `the places are ${known}` : "this device does not know User's machines yet"}.` };
  }
  return (place.id ?? "") === (main.homeMachineId ?? "") ? undefined : place;
}

/** A member's card as she approves it: what the card shows is what she
 *  chose. Its mode as the card has it, Full Access included: a tool's input
 *  never asks for that (normalizeParticipantChangeRequest drops it), but the
 *  card of a main session in its never-asking mode gives its member that
 *  mode, and she may choose it on the card. On a delegation's card and a new
 *  chat's its place too, the one she left or chose on it: no member's tool
 *  input places a member, and without an answer of hers the place stays the one the app
 *  chose when it raised the card. */
export function withHerCardChoices(request: ChatParticipantChangeRequest, card: ChatParticipantChangeRequest, answer: unknown): ChatParticipantChangeRequest {
  const chosen = newParticipantsOf(answer ?? card);
  return {
    ...request,
    operations: request.operations.map((operation, index) => {
      if (operation.type !== "add_new_participant_to_chat") return operation;
      const raw = chosen[index];
      const fullAccess = raw && normalizeChatAgentMode(raw.agentMode) === "full-access";
      const placed = (card.delegation || card.newChat) && index === 0 && card.operations[0]?.type === "add_new_participant_to_chat" ? placeOf(raw ?? card.operations[0].participant) : undefined;
      return { ...operation, participant: { ...operation.participant, ...(fullAccess ? { agentMode: "full-access" as const } : {}), ...(placed ?? {}) } };
    })
  };
}

function newParticipantsOf(request: unknown): Array<Record<string, unknown> | undefined> {
  const operations = request && typeof request === "object" ? (request as { operations?: unknown }).operations : undefined;
  return Array.isArray(operations) ? operations.map((operation) => {
    const participant = operation && typeof operation === "object" && (operation as { type?: unknown }).type === "add_new_participant_to_chat"
      ? (operation as { participant?: unknown }).participant : undefined;
    return participant && typeof participant === "object" ? participant as Record<string, unknown> : undefined;
  }) : [];
}

function placeOf(participant: object): { homeMachineId?: string; cloudRun?: CloudRunSelection } {
  const record = participant as Record<string, unknown>;
  const homeMachineId = typeof record.homeMachineId === "string" && record.homeMachineId.trim() ? record.homeMachineId.trim() : undefined;
  return { homeMachineId, cloudRun: cloudRunSelection(record.cloudRun) };
}

/** A place as the card's summary and the main session's refusals say it (impersonal). */
export function placeLabel(place: MemberPlace): string {
  return place.id ? `the machine "${place.name}"` : "the computer";
}

/** What of a delegation waits on her card: its task, and the turn that asked. */
export function pendingDelegation(input: ChatTaskDelegationInput, actor: ChatAppMcpActor): ChatPendingDelegation {
  const { start: _start, handle: _handle, place: _place, kind: _kind, model: _model, reasoningEffort: _effort, agentMode: _mode, permissions: _rights, ...task } = input;
  return { ...task, from: { triggerMessageId: actor.triggerMessageId, triggerThreadId: actor.triggerThreadId, depth: actor.participantRequestDepth ?? 0, chainRootId: actor.chainRootId, capabilities: actor.capabilities } };
}

/** The main session's turn that asked, as the actor its task is given with once she approves. */
export function pendingDelegationActor(conversationId: string, main: ChatParticipant, from: ChatPendingDelegation["from"]): ChatAppMcpActor {
  return {
    conversationId, participantId: main.id, roleConfigId: main.roleConfigId, roleConfigVersion: main.roleConfigVersion ?? 0, capabilities: from.capabilities,
    triggerMessageId: from.triggerMessageId, triggerThreadId: from.triggerThreadId, participantRequestDepth: from.depth, chainRootId: from.chainRootId
  };
}
