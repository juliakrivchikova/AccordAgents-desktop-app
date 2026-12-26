import {
  chatParticipantRequestPermissionExceeds, managesScheduledTasksItself, normalizeChatAgentMode, normalizeChatAgentPermissions, normalizeChatParticipantRequestPermission
} from "../../shared/agentPermissions";
import { APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CHAT_REQUEST_PARTICIPANTS_TOOL, APP_SCRIPTS_REQUEST_CHANGE_TOOL } from "../../shared/appMcpToolContracts";
import { accordLaunchCardForMessage } from "../../shared/accordLaunchCard";
import type { HubUserApproval } from "../../shared/hubOps";
import type { HubDevice, HubMemberRules } from "../../shared/hubProtocol";
import { mainSessionParticipantId } from "../../shared/mainSession";
import { compactsByHerAnswer } from "../../shared/forkToNewChat";
import { compactionRightNow } from "../../shared/newChatDefaults";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestPermission, Conversation } from "../../shared/types";
import { approvedRequests, askGrantKey } from "./grants";
import { CHAT_ASSISTANT_ROLE_ID, handleKey, lowerRight, participantsOf, permissionsOf, rank, requestRight, runsOnMachine } from "./records";
import type { Leave } from "./types";

export function withRequestRight(member: ChatParticipant, right: ChatParticipantRequestPermission | undefined): ChatParticipant {
  const permissions = { ...permissionsOf(member) };
  if (right === undefined) delete permissions.requestParticipants;
  else permissions.requestParticipants = right;
  return { ...member, permissions: permissions as unknown as ChatParticipant["permissions"] };
}

/** The member with its leave to ask other members as the server has it,
 *  raised only as far as the app would have raised it; what gave it is noted
 *  in `noted`, so it gives it once. */
export function keepRequestRight(next: ChatParticipant, current: ChatParticipant, given: () => Leave | undefined, noted: Set<string>): ChatParticipant {
  const asked = requestRight(next);
  const had = requestRight(current);
  if (!chatParticipantRequestPermissionExceeds(asked, had)) return next;
  const leave = given();
  const allowed = leave ? lowerRight(asked, leave.cap) : had;
  if (rank(allowed) > rank(had)) noted.add(leave!.key);
  if (allowed === asked) return next;
  return withRequestRight(next, rank(allowed) > rank(had) ? allowed : permissionsOf(current).requestParticipants as ChatParticipantRequestPermission | undefined);
}

/**
 * Whether a machine may ask a member that runs elsewhere to answer a message
 * of one of its own members: as the app lets that member ask another — with
 * its leave to ask other members (as the server holds it), or with the
 * User's approval of this very request to this member, while the request
 * still reads as it did when she approved it (`contentHash`, the message's
 * content now, against the one kept with her approval).
 */
export function machineMayAsk(conversation: Conversation, machineId: string | undefined, message: ChatMessage, targetId: string, approvals: HubUserApproval[] | undefined, contentHash: string,
  used: ReadonlySet<string> = new Set()): boolean | { grant: string } {
  const members = participantsOf(conversation.metadata?.participants);
  const requester = members.find((member) => member.id === message.participantId);
  const target = members.find((member) => member.id === targetId);
  if (!requester || !target || !runsOnMachine(requester, machineId)) return false;
  if (askRight(conversation, requester) === "allow") return true;
  const handle = handleKey(target.handle);
  // Her approval runs the member it names once, as in the app.
  const answer = (approvals ?? []).find((card) => {
    if (card.superseded || !card.answerOpId || card.participantId !== requester.id || card.messageHash !== contentHash) return false;
    if (used.has(askGrantKey(card.answerOpId, target.id))) return false;
    const answer = (card.answer ?? {}) as { approve?: unknown; auto?: unknown; targetParticipantIds?: unknown };
    if (answer.approve !== true || answer.auto === true) return false;
    if (card.cardKind === "mention") {
      const source = (card.card as { sourceMessageId?: unknown } | undefined)?.sourceMessageId;
      return (card.messageId === message.id || source === message.id) &&
        Array.isArray(answer.targetParticipantIds) && answer.targetParticipantIds.includes(target.id);
    }
    return approvedRequests([card]).some((item) => item.approval.toolName === APP_CHAT_REQUEST_PARTICIPANTS_TOOL &&
      item.request.requestMessageId === message.id &&
      Array.isArray(item.request.requests) && (item.request.requests as Array<{ target?: unknown }>).some((entry) => handleKey(entry?.target) === handle));
  });
  return answer ? { grant: askGrantKey(answer.answerOpId!, target.id) } : false;
}

/**
 * Whether the post of a scheduled task on a machine may wake a member that
 * runs elsewhere, as a task on the computer wakes any member of its chats:
 * the post must be this machine's own and its task one of a member that runs
 * there, and that member must be one the app lets do it — with its leave to
 * ask other members, with the User's approval of the task's card naming the
 * member it wakes, or creating tasks without a card under her switch. A task
 * that came with its member from the computer goes on waking the members it
 * woke there: the computer's own line about the move names them. `home` is the
 * chat the task was created in, where all of this is: a task may post into
 * others, where leave to ask the members of its own chat says nothing.
 */
export function machineTaskMayWake(home: Conversation, device: Pick<HubDevice, "deviceId" | "machineId">, message: ChatMessage, targetId: string,
  approvals: HubUserApproval[] | undefined, rules: Pick<HubMemberRules, "scheduleWithoutAsking"> | undefined, devices: ReadonlyArray<Pick<HubDevice, "deviceId" | "role">>): boolean {
  const { scriptId, scriptOwner, serverWriter } = message.metadata ?? {};
  if (message.role !== "script" || serverWriter !== device.deviceId || !scriptId) return false;
  const owner = participantsOf(home.metadata?.participants).find((member) => member.id === scriptOwner?.participantId);
  if (!owner || !runsOnMachine(owner, device.machineId)) return false;
  if (participantsOf(home.metadata?.participants).some((member) => member.id === targetId) && askRight(home, owner) === "allow") return true;
  if (rules?.scheduleWithoutAsking === true &&
    managesScheduledTasksItself(normalizeChatAgentMode(owner.agentMode), normalizeChatAgentPermissions(owner.permissions))) return true;
  const names = (ids: unknown): boolean => Array.isArray(ids) && ids.includes(targetId);
  if (approvedRequests(approvals).some((item) => item.card.participantId === owner.id && item.approval.toolName === APP_SCRIPTS_REQUEST_CHANGE_TOOL &&
    item.request.scriptId === scriptId && names((item.request.permissions as { participantIds?: unknown } | undefined)?.participantIds))) return true;
  const computers = new Set(devices.filter((item) => item.role === "owner" || item.role === "desktop").map((item) => item.deviceId));
  return home.messages.some((line) => line.role === "system" && line.metadata?.scriptMoved?.scriptId === scriptId &&
    names(line.metadata.scriptMoved.participantIds) && computers.has(line.metadata.serverWriter ?? ""));
}

/** How a launch's one run of its facilitator is noted on the server. */
export function launchGrantKey(messageId: string, participantId: string): string {
  return `launch:${messageId}:${participantId}`;
}

/**
 * Whether the member a machine asks is the facilitator of an Accord one of
 * its members started with app_chat_start_accord (the launch message): the
 * app runs it at once, once, whatever its author may ask otherwise, as it
 * runs the facilitator of a launch on this computer — the main session's
 * launch, and any member's while her "Any agent can start an Accord" is on
 * (her rules). Never a launch she does not see, never the Chat Assistant
 * (the app refuses it as a facilitator), and once per launch: the grant is
 * noted with the turn.
 */
export function launchesFacilitator(
  conversation: Conversation,
  message: ChatMessage,
  targetId: string,
  rules: Pick<HubMemberRules, "accordFromAnySession"> | undefined,
  used: ReadonlySet<string>
): { grant: string } | undefined {
  if (message.role !== "participant" || message.metadata?.accordLaunchByMainSession !== true || message.metadata?.hiddenFromTimeline === true) return undefined;
  const card = accordLaunchCardForMessage(message);
  const target = participantsOf(conversation.metadata?.participants).find((member) => member.id === targetId);
  if (!card || !target || target.roleConfigId === CHAT_ASSISTANT_ROLE_ID || handleKey(target.handle) !== handleKey(card.facilitator)) return undefined;
  if (message.participantId !== mainSessionParticipantId(conversation.metadata) && rules?.accordFromAnySession !== true) return undefined;
  const grant = launchGrantKey(message.id, target.id);
  return used.has(grant) ? undefined : { grant };
}

/** Whether a machine's ask needs the User's approvals at all (its member
 *  has no leave to ask of its own). */
export function askNeedsApproval(conversation: Conversation, message: ChatMessage): boolean {
  const requester = participantsOf(conversation.metadata?.participants).find((member) => member.id === message.participantId);
  return !requester || askRight(conversation, requester) !== "allow";
}

/**
 * Whether a machine may name the chat's main session as the one compacting a
 * member (app_chat_compact_participant; the User, 2026-11-26), wherever that
 * member runs: only when the main session runs on that machine and compacts
 * without asking (its `requestCompaction` as the server holds it, under her
 * switch as her computer published it: compactionRightNow, the same rule
 * the app's turns apply) or with her Compact on its card naming that member
 * (`request.approvalId`; the User, 2026-12-03), once, never for itself, and
 * never with a member's own going on after it (`resume` starts a turn of the
 * member, which a compaction is not). The computer compacts any member, as
 * it always could.
 */
export function machineMayCompact(
  conversation: Conversation, machineId: string | undefined, targetId: string, request: Record<string, unknown> | undefined,
  rules?: Pick<HubMemberRules, "compactWithoutAsking">,
  /** The machine's cards as the server holds them, with her answers, and
   *  the grants already used: her approval compacts the member it names once. */
  approvals: HubUserApproval[] = [],
  used: ReadonlySet<string> = new Set()
): boolean | { grant: string } {
  const members = participantsOf(conversation.metadata?.participants);
  const mainId = mainSessionParticipantId(conversation.metadata);
  const main = mainId ? members.find((member) => member.id === mainId) : undefined;
  if (!main || !runsOnMachine(main, machineId) || request?.requestedByParticipantId !== main.id || targetId === main.id) return false;
  if (request.resume !== undefined) return false;
  if (!members.some((member) => member.id === targetId)) return false;
  const stored = normalizeChatParticipantRequestPermission(permissionsOf(main).requestCompaction as ChatParticipantRequestPermission | undefined);
  // A computer from before publishes no switch: the stored right decides.
  const right = rules?.compactWithoutAsking === undefined
    ? stored
    : compactionRightNow(stored, rules.compactWithoutAsking, compactsByHerAnswer(conversation.metadata?.pendingAppToolApprovals, main));
  if (right === "allow") return true;
  if (right === "deny" || typeof request.approvalId !== "string") return false;
  const approved = approvedRequests(approvals).find((item) => item.card.participantId === main.id && item.approval.id === request.approvalId &&
    item.approval.toolName === APP_CHAT_REQUEST_COMPACTION_TOOL && item.request.targetParticipantId === targetId &&
    !used.has(compactGrantKey(item.card.answerOpId!, targetId)));
  return approved ? { grant: compactGrantKey(approved.card.answerOpId!, targetId) } : false;
}

/** How her approval of one compaction of a member is noted on the server. */
export function compactGrantKey(answerOpId: string, participantId: string): string {
  return `compact:${answerOpId}:${participantId}`;
}

/**
 * Whether a machine may stop a member for the chat's main session
 * (app_chat_stop_participant, a restart turn that carries `stop`; the User,
 * 2026-11-30), wherever that member runs: only when the main session runs on
 * that machine and names itself, never for itself. The computer stops any
 * member, as it always could.
 */
export function machineMayStop(conversation: Conversation, machineId: string | undefined, targetId: string, request: Record<string, unknown> | undefined): boolean {
  const members = participantsOf(conversation.metadata?.participants);
  const mainId = mainSessionParticipantId(conversation.metadata);
  const main = mainId ? members.find((member) => member.id === mainId) : undefined;
  const stop = request?.stop as { byParticipantId?: unknown } | undefined;
  if (!main || !runsOnMachine(main, machineId) || !stop || typeof stop !== "object" || stop.byParticipantId !== main.id || targetId === main.id) return false;
  return members.some((member) => member.id === targetId);
}

/** A member's leave to ask other members as the app holds it at its turn: a
 *  member added without a card in a chat with a main session has no more
 *  than the main session has now (chat.ts delegatedMemberCeiling). */
function askRight(conversation: Conversation, member: ChatParticipant): ChatParticipantRequestPermission {
  return memberAskRight(member, participantsOf(conversation.metadata?.participants), mainSessionParticipantId(conversation.metadata));
}

export function memberAskRight(member: ChatParticipant, members: ChatParticipant[], mainSessionId: string | undefined): ChatParticipantRequestPermission {
  const own = requestRight(member);
  const main = member.delegatedByParticipantId && mainSessionId !== member.id ? members.find((item) => item.id === mainSessionId) : undefined;
  return main ? lowerRight(own, requestRight(main)) : own;
}
