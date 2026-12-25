import { hubTurnRunId } from "../../shared/hubOps";
import type { ChatParticipantRosterStatus } from "../../shared/chatParticipantStatus";
import { chatViewFor, sessionsFormerMembers } from "../../shared/mainSession";
import {
  latestTaskByMember, SESSIONS_WORK_STATUS_LABELS, sessionsFormerMemberStatus, sessionsMemberActivity, sessionsMemberRows, sessionsMembersWaitingOnOwnRequests,
  sessionsMembersWaitingSince, sessionsMemberStatus, sessionsMemberStatusLabel, sessionsMemberTitle, sessionsOwnRequestWaitLabel, sessionsTaskDurationMs,
  sessionsTaskRunningSince, titleTaskByMember, type SessionsMemberRow, type SessionsMemberTask, type SessionsWorkStatus
} from "../../shared/mainSessionView";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsViewNames, sessionsViewText } from "../../shared/sessionsViewText";
import type { ChatMessage, ChatParticipant, ChatProviderKind } from "../../shared/types";
import { keepSame } from "../data/store";
import type { Card } from "../protocol/cards";
import type { Chat, Member } from "../protocol/chats";
import { isKind, type QueueEntry, type TurnName } from "../queue/entry";
import { turnOf } from "../queue/operations";
import { openCards } from "./cards";
import { messagesOf } from "./message";
import { bare } from "./names";
import { withListed, type Row } from "./rows";
import { withTaskEnds } from "./sessions";

/** What this phone holds of an open chat. */
interface OpenChat {
  chat: Chat;
  rows: readonly Row[];
  cards: readonly Card[];
  entries: readonly QueueEntry[];
}

/** By the computer's rules; `asked`: it does nothing yet, but a message of hers waits for it. */
export type WorkStatus = SessionsWorkStatus | "asked";

/** What a Stop of a member would stop now: its turns, also those not begun, and its waiting for answers to its own requests. */
export interface MemberStop {
  turns: Array<TurnName & { rowRunId?: string }>;
  requests: string[];
  /** She has stopped all of it, and it has not ended yet. */
  sent: boolean;
}

/** A member as the list of chats names it. An older server names the handles alone: what runs there, and where, is not known. */
export type ListedMember = Pick<Member, "id" | "handle" | "displayName"> & Partial<Member>;

/** One member of a chat without a main session. */
export interface MemberRow {
  member: ListedMember;
  status: WorkStatus;
  state: string;
  /** What a tap leads to: its answer in progress, else the last thing it wrote. */
  opens?: { messageId: string; threadRootId?: string };
  /** It waits for answers to its own requests, which she can stop. */
  stop?: MemberStop;
}

/** One session beside the main one. */
export interface SessionRow {
  id: string;
  title: string;
  /** Unknown for some that have left the chat. */
  provider?: ChatProviderKind;
  status: WorkStatus;
  state: string;
  /** How long it works, or worked. */
  time?: { since: string } | { ms: number };
  stop?: MemberStop;
  group: "current" | "previous" | "removed";
}

/** The chat's main session while it is a member: such a chat speaks of sessions, any other of members. */
export const mainSessionOf = (chat: Chat): string | undefined => {
  const participants = (chat.members ?? []).map(({ id }) => ({ id }));
  return chatViewFor({ mainSessionParticipantId: chat.mainSessionParticipantId, participants }) === "sessions" ? chat.mainSessionParticipantId : undefined;
};

/** The members of a chat without a main session, and what each does now. */
export const memberRowsOf = (open: OpenChat, now: number): MemberRow[] => {
  const work = workIn(open, now);
  return listedMembers(open.chat).map((member) => memberRow(work, member));
};

/** The agents beside the main session, and what each does now. */
export const sessionRowsOf = (open: OpenChat, mainId: string, now: number): SessionRow[] => sessionRows(workIn(open, now), open.chat, mainId);

/** Undefined: the member does nothing that could be stopped. */
export const stopOf = (open: OpenChat, memberId: string, now: number): MemberStop | undefined => workIn(open, now).stopOf(memberId);

/** How many work now: what the header's button counts in a chat with a main session. */
export const runningCount = (rows: readonly SessionRow[]): number => rows.filter((row) => row.status === "running").length;

/** Where each session stands in the open sheet. */
export type Places = ReadonlyArray<Pick<SessionRow, "id" | "group">>;

/**
 * A row that has been shown keeps its place and its fold until she closes the
 * sheet: one that ends, or leaves the chat, does not go from under her finger.
 * One that has something to do is never left in a fold, and stays out of it.
 */
export const placesOf = (held: Places, rows: readonly SessionRow[]): Places => {
  const known = new Set(held.map(({ id }) => id));
  const current = new Set(rows.filter((row) => row.group === "current" && isAtWork(row.status)).map(({ id }) => id));
  return keepSame(held, [
    ...held.map(({ id, group }) => ({ id, group: current.has(id) ? "current" as const : group })),
    ...rows.filter(({ id }) => !known.has(id)).map(({ id, group }) => ({ id, group }))
  ]);
};

const isAtWork = (status: WorkStatus): boolean => status === "running" || status === "waiting" || status === "asked";

/** Where it runs. */
const machineOf = (member: ListedMember): string => member.homeMachineId ? member.homeMachineName ?? "Another machine" : member.cloudRun ? "Cloud run" : "This computer";

/** Its role, its program and where it runs. Undefined where only its handle is known. */
export const memberDetail = (member: ListedMember): string | undefined =>
  member.kind && [member.roleLabel, PLAN_USAGE_CLI_NAMES[member.kind], machineOf(member)].filter(Boolean).join(", ");

export const listedMembers = (chat: Chat): readonly ListedMember[] => chat.members?.length ? chat.members : chat.participants.map((name) => {
  const handle = name.trim().replace(/^@/, "");
  return { id: handle, handle, displayName: `@${handle}` };
});

/** A turn her message asked for is waited for so long: its member's device may never come back. */
const ASKED_KEPT_MS = 30 * 60_000;

/** Turns her messages ask for of which no row speaks yet: the member's device has not taken them, or the message itself is still on its way. */
const askedTurns = (rows: readonly Row[], now: number): TurnName[] => {
  const begun = new Set(rows.map((row) => row.runId));
  const turnsOf = (row: Row): Array<Pick<TurnName, "runId" | "participantId">> => {
    if (row.turns) return now - Date.parse(row.createdAt) < ASKED_KEPT_MS ? row.turns.filter((turn) => turn.state === "requested") : [];
    if (!row.sending || row.sending.status === "refused") return [];
    return (row.addressees ?? []).map((participantId) => ({ runId: hubTurnRunId(row.id, participantId), participantId }));
  };
  return rows.flatMap((row) => turnsOf(row).filter(({ runId }) => !begun.has(runId)).map(({ runId, participantId }) => ({ runId, participantId, messageId: row.id })));
};

const workIn = ({ chat, rows: onPage, cards, entries }: OpenChat, now: number) => {
  const rows = withListed(onPage, chat);
  const waiting = openCards(cards, entries);
  const plain = messagesOf(rows, waiting);
  const activity = sessionsMemberActivity(plain);
  const asked = askedTurns(rows, now);

  const status = new Map<string, ChatParticipantRosterStatus>();
  for (const { participantId, metadata } of plain) if (participantId && metadata?.pendingChoice) status.set(participantId, "pending");
  for (const { participantId, status: stands, queued } of rows) if (participantId && stands === "pending" && queued) status.set(participantId, "running");
  const compacting = new Set(rows.filter((row) => row.compacting).map((row) => row.id));
  for (const [id, reply] of activity.runningReply) status.set(id, compacting.has(reply.id) ? "compacting" : "running");

  const messages = withTaskEnds(plain, new Set([...status.keys()].filter((id) => status.get(id) === "pending")));
  const waitingSince = sessionsMembersWaitingSince(messages, waiting.map(({ requesterParticipantId, holdsTurn, createdAt }) => ({ status: "pending", requesterParticipantId, holdsTurn, createdAt })));
  const waits = sessionsMembersWaitingOnOwnRequests(messages);

  const stopOf = (id: string): MemberStop | undefined => {
    const running = rows.filter((row) => row.role === "participant" && row.status === "pending" && row.participantId === id).flatMap((row) => turnOf(row, chat.members ?? []) ?? []);
    const turns = [...new Map([...running, ...asked.filter((turn) => turn.participantId === id)].map((turn) => [turn.runId, turn])).values()];
    const requests = waits.get(id)?.requestMessageIds ?? [];
    if (turns.length + requests.length === 0) return undefined;
    const stops = entries.filter((entry) => entry.conversationId === chat.id && entry.status !== "refused");
    const stoppedRuns = new Set(stops.flatMap((entry) => isKind(entry, "turn.stop") && !entry.payload.sendNow ? entry.payload.runId : []));
    const stoppedRequests = new Set(stops.flatMap((entry) => isKind(entry, "request.stop") && entry.payload.participantId === id ? entry.payload.requestMessageId : []));
    const left = { turns: turns.filter(({ runId }) => !stoppedRuns.has(runId)), requests: requests.filter((request) => !stoppedRequests.has(request)) };
    return { ...left, sent: left.turns.length + left.requests.length === 0 };
  };
  /** Her message that waits for one that does nothing is what there is to say of it. */
  const standing = (id: string, stands: SessionsWorkStatus): WorkStatus => !isAtWork(stands) && asked.some((turn) => turn.participantId === id) ? "asked" : stands;
  return { rows, messages, activity, status, waitingSince, waits, stopOf, standing };
};

type Work = ReturnType<typeof workIn>;

const stateOf = ({ status: statuses, waits }: Work, id: string, status: WorkStatus, stop: MemberStop | undefined): string => {
  if (stop?.sent) return "Stopping…";
  if (status === "asked") return "Not started yet";
  const wait = status === "waiting" ? waits.get(id) : undefined;
  return wait ? sessionsOwnRequestWaitLabel(wait) : sessionsMemberStatusLabel(statuses.get(id), status) ?? SESSIONS_WORK_STATUS_LABELS[status];
};

const memberRow = (work: Work, member: ListedMember): MemberRow => {
  const { rows, activity, waitingSince, waits } = work;
  const isNamed = ({ role, participantLabel }: Row): boolean => role === "participant" && participantLabel !== undefined && bare(participantLabel) === bare(member.handle);
  // Of a member listed by its handle its messages know the id.
  const id = member.kind ? member.id : rows.find((row) => row.participantId && isNamed(row))?.participantId ?? member.id;
  const status = work.standing(id, sessionsMemberStatus(work.status.get(id), undefined, activity.finishedAt.get(id), waitingSince.has(id), waits.has(id)));
  const stop = status === "waiting" && waits.has(id) ? work.stopOf(id) : undefined;
  const isIts = (row: Row): boolean => row.role === "participant" && (row.participantId ? row.participantId === id : isNamed(row));
  const reply = activity.runningReply.get(id);
  const target = reply ? rows.find((row) => row.id === reply.id)
    : rows.filter((row) => isIts(row) && row.status !== "pending" && !row.hidden && Boolean(row.content || row.attachments?.length)).at(-1);
  return { member: { ...member, id }, status, state: stateOf(work, id, status, stop), stop, opens: target && { messageId: target.id, threadRootId: target.threadRootId } };
};

const sessionRows = (work: Work, chat: Chat, mainId: string): SessionRow[] => {
  const { messages, activity, status, waitingSince, waits } = work;
  // The rules read only the id of a member here.
  const members = (chat.members ?? []) as ReadonlyArray<Member & ChatParticipant>;
  const tasks = latestTaskByMember(messages);
  const named = titleTaskByMember(messages);
  const titleOf = (member: { id: string; taskTitle?: string }): string => sessionsMemberTitle(member, named.get(member.id)?.item);
  const former = sessionsFormerMembers(messages, members, mainId);
  const names = sessionsViewNames(members.find(({ id }) => id === mainId)?.handle, [...members, ...former].map((member) => [member.handle, titleOf(member)]));
  const byId = new Map(messages.map((message) => [message.id, message]));
  const worked = (task: SessionsMemberTask | undefined): SessionRow["time"] => {
    const ms = task && sessionsTaskDurationMs(task.item, byId);
    return ms === undefined ? undefined : { ms };
  };
  const { current, previous } = sessionsMemberRows(members, mainId, status, tasks, activity.finishedAt, new Set(waitingSince.keys()), waits);

  const present = (group: "current" | "previous") => ({ participant, status: stands, task }: SessionsMemberRow): SessionRow => {
    const { id, kind } = participant;
    const now = work.standing(id, stands);
    const stop = now === "running" || now === "asked" || waits.has(id) ? work.stopOf(id) : undefined;
    return {
      id, title: titleOf(participant), provider: kind, status: now, group: now === "asked" ? "current" : group, stop,
      state: sessionsViewText(stateOf(work, id, now, stop), names),
      time: timeOf(now, activity.runningSince.get(id), waitingSince.get(id), task, messages) ?? (now === "idle" || now === "asked" ? undefined : worked(task))
    };
  };
  return [
    ...current.map(present("current")),
    ...previous.map(present("previous")),
    ...former.map((member): SessionRow => {
      const task = tasks.get(member.id);
      const ended = sessionsFormerMemberStatus(task?.item);
      return { id: member.id, title: titleOf(member), provider: member.kind, status: ended, state: SESSIONS_WORK_STATUS_LABELS[ended], time: ended === "idle" ? undefined : worked(task), group: "removed" };
    })
  ];
};

/** Of one that works: since when. Of one that waits for her: how long it had worked before. */
const timeOf = (status: WorkStatus, since: string | undefined, waitedAt: string | undefined, task: SessionsMemberTask | undefined, messages: readonly ChatMessage[]): SessionRow["time"] => {
  if (status === "running") {
    const from = since ?? (task && sessionsTaskRunningSince(task.item, messages));
    return from ? { since: from } : undefined;
  }
  const before = status === "waiting" && since && waitedAt ? Date.parse(waitedAt) - Date.parse(since) : NaN;
  return before >= 0 ? { ms: before } : undefined;
};
