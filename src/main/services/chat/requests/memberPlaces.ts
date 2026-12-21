import type { ChatParticipant, ChatParticipantChangeRequest, ChatPendingDelegation } from "../../../../shared/types";
import type { MemberPlace } from "../../../../shared/subagentReadiness";
import type { ChatTaskDelegationInput } from "../../../../shared/taskDelegationInput";
import type { ChatAppMcpActor } from "../types";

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

/** A delegation's card as she approves it: the place is the one the app chose
 *  when it raised the card, whatever the card's form sends. */
export function withDelegationPlace(request: ChatParticipantChangeRequest, card: ChatParticipantChangeRequest): ChatParticipantChangeRequest {
  const placed = card.delegation && card.operations[0]?.type === "add_new_participant_to_chat" ? card.operations[0].participant : undefined;
  const [first, ...rest] = request.operations;
  if (!placed || first?.type !== "add_new_participant_to_chat") return request;
  return { ...request, operations: [{ ...first, participant: { ...first.participant, homeMachineId: placed.homeMachineId, cloudRun: placed.cloudRun } }, ...rest] };
}

/** A place as the User's card says it. */
export function placeLabel(place: MemberPlace): string {
  return place.id ? `the machine "${place.name}"` : "your computer";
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
