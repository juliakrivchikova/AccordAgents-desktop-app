import type { ChatParticipantRosterStatus } from "../../shared/chatParticipantStatus";
import { hubTurnRunId } from "../../shared/hubOps";
import { chatViewFor, sessionsFormerMembers } from "../../shared/mainSession";
import {
  latestTaskByMember, SESSIONS_WORK_STATUS_LABELS, sessionsFormerMemberStatus, sessionsMemberActivity, sessionsMemberRows, sessionsMembersWaitingOnOwnRequests,
  sessionsMembersWaitingSince, sessionsMemberStatus, sessionsMemberStatusLabel, sessionsMemberTitle, sessionsOwnRequestWaitLabel, sessionsTaskDurationMs,
  sessionsTaskRunningSince, titleTaskByMember, type SessionsMemberTask, type SessionsWorkStatus
} from "../../shared/mainSessionView";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsViewNames, sessionsViewText } from "../../shared/sessionsViewText";
import type { ChatMessage, ChatParticipant, ChatProviderKind } from "../../shared/types";
import type { ChatPage } from "../data/page";
import type { Chat, Member } from "../protocol/chats";
import { isKind, type QueueEntry, type TurnName } from "../queue/entry";
import { turnOf } from "../queue/operations";
import { messagesOf } from "./message";
import type { Row } from "./rows";
import { withTaskEnds } from "./sessions";
import { notYetIn } from "./waiting";

/** What this phone holds of an open chat. */
interface OpenChat {
  chat: Chat;
  rows: readonly Row[];
  page?: ChatPage;
  entries: readonly QueueEntry[];
}

/** What a Stop of a member would stop now: its turns, also those not begun, and its waiting for answers to its own requests. */
export interface MemberStop {
  turns: Array<TurnName & { rowRunId?: string }>;
  requests: string[];
  /** She has stopped all of it, and it has not ended yet. */
  sent: boolean;
}

/** One member of a chat without a main session. */
export interface MemberRow {
  member: Member;
  status: SessionsWorkStatus;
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
  status: SessionsWorkStatus;
  state: string;
  /** How long it works, or worked. */
  time?: { since: string } | { ms: number };
  stop?: MemberStop;
  group: "current" | "previous" | "removed";
}

/** The members of a chat and what each does now, by the computer's rules over the messages this phone holds. */
export type ChatMembers =
  | { kind: "members"; rows: MemberRow[] }
  | { kind: "sessions"; rows: SessionRow[] };

/** The chat's main session while it is a member: such a chat speaks of sessions, any other of members. */
export const mainSessionOf = (chat: Chat): string | undefined => {
  const participants = (chat.members ?? []).map(({ id }) => ({ id }));
  return chatViewFor({ mainSessionParticipantId: chat.mainSessionParticipantId, participants }) === "sessions" ? chat.mainSessionParticipantId : undefined;
};

export const membersOf = (open: OpenChat, now: number): ChatMembers => {
  const mainId = mainSessionOf(open.chat);
  const work = workIn(open, now);
  return mainId
    ? { kind: "sessions", rows: sessionRows(work, open.chat, mainId) }
    : { kind: "members", rows: listed(open.chat).map((member) => memberRow(work, member)) };
};

/** Undefined: the member does nothing that could be stopped. */
export const stopOf = (open: OpenChat, memberId: string, now: number): MemberStop | undefined => workIn(open, now).stopOf(memberId);

/** How many work now: what the header's button counts in a chat with a main session. */
export const runningCount = (rows: readonly SessionRow[]): number => rows.filter((row) => row.status === "running").length;

/**
 * The rows as they stood when the sheet opened, each with what it does now: one
 * that ends, or leaves the chat, keeps its place under her finger until she
 * closes the sheet. One that begins to work is never left in a fold.
 */
export const inPlace = (opened: readonly SessionRow[], rows: readonly SessionRow[]): SessionRow[] => {
  const places = new Map(opened.map((row, index) => [row.id, { index, group: row.group }]));
  const placeOf = (row: SessionRow): number => places.get(row.id)?.index ?? opened.length;
  return rows.map((row) => ({ ...row, group: row.group === "current" && isAtWork(row) ? "current" : places.get(row.id)?.group ?? row.group }))
    .sort((left, right) => placeOf(left) - placeOf(right));
};

const isAtWork = ({ status }: SessionRow): boolean => status === "running" || status === "waiting";

/** Where it runs. */
const placeOf = (member: Member): string => member.homeMachineId ? member.homeMachineName ?? "Another machine" : member.cloudRun ? "Cloud run" : "This computer";

/** Its role, its program and where it runs. */
export const memberDetail = (member: Member): string => [member.roleLabel, PLAN_USAGE_CLI_NAMES[member.kind], placeOf(member)].filter(Boolean).join(", ");

/** An older server lists a chat's members by their handles alone. */
const listed = (chat: Chat): Member[] => chat.members ?? chat.participants.map((name) => {
  const handle = name.replace(/^@/, "");
  return { id: handle, handle, mentionHandle: handle, displayName: `@${handle}`, roleLabel: "", kind: "claude-code" };
});

/** A turn her message asked for is waited for so long: its member's device may never come back. */
const ASKED_KEPT_MS = 30 * 60_000;

/** Turns her messages asked for that the member's device has not taken: no row speaks of them yet. */
const askedTurns = (rows: readonly Row[], now: number): TurnName[] => {
  const begun = new Set(rows.map((row) => row.runId));
  return rows.filter((row) => now - Date.parse(row.createdAt) < ASKED_KEPT_MS)
    .flatMap((row) => row.turns?.filter((turn) => turn.state === "requested" && !begun.has(turn.runId)).map(({ runId, participantId }) => ({ runId, participantId, messageId: row.id })) ?? []);
};

/** Those a message of hers asks for while it is still on its way: the server has not said a word of them. */
const sendingTurns = (rows: readonly Row[]): TurnName[] => rows
  .filter((row) => !row.turns && row.sending !== undefined && row.sending.status !== "refused")
  .flatMap((row) => row.addressees?.map((participantId) => ({ runId: hubTurnRunId(row.id, participantId), participantId, messageId: row.id })) ?? []);

const workIn = ({ chat, rows: onPage, page, entries }: OpenChat, now: number) => {
  const known = new Set(onPage.map((row) => row.id));
  // The list also names the answers that run above the page.
  const rows: Row[] = [...(chat.activity ?? []).filter((event) => !known.has(event.id)), ...onPage];
  const answered = new Set(entries.filter((entry) => isKind(entry, "card.answer")).filter((entry) => notYetIn(entry, page?.askedAt)).map((entry) => entry.payload.cardId));
  const cards = (page?.cards ?? chat.pendingCards ?? []).filter((card) => card.status === "pending" && !answered.has(card.id));
  const plain = messagesOf(rows, cards);
  const activity = sessionsMemberActivity(plain);
  const asked = askedTurns(rows, now);

  const status = new Map<string, ChatParticipantRosterStatus>();
  for (const { participantId, metadata } of plain) if (participantId && metadata?.pendingChoice) status.set(participantId, "pending");
  for (const { participantId } of [...asked, ...rows.filter((row) => row.status === "pending" && row.queued)]) if (participantId) status.set(participantId, "running");
  const compacting = new Set(rows.filter((row) => row.compacting).map((row) => row.id));
  for (const [id, reply] of activity.runningReply) status.set(id, compacting.has(reply.id) ? "compacting" : "running");

  const messages = withTaskEnds(plain, new Set([...status.keys()].filter((id) => status.get(id) === "pending")));
  const waitingSince = sessionsMembersWaitingSince(messages, cards.map(({ requesterParticipantId, holdsTurn, createdAt }) => ({ status: "pending", requesterParticipantId, holdsTurn, createdAt })));
  const waits = sessionsMembersWaitingOnOwnRequests(messages);

  const stopOf = (id: string): MemberStop | undefined => {
    const running = rows.filter((row) => row.role === "participant" && row.status === "pending" && row.participantId === id).flatMap((row) => turnOf(row, chat.members ?? []) ?? []);
    const awaited = [...asked, ...sendingTurns(rows)].filter((turn) => turn.participantId === id);
    const turns = [...new Map([...running, ...awaited].map((turn) => [turn.runId, turn])).values()];
    const requests = waits.get(id)?.requestMessageIds ?? [];
    if (turns.length + requests.length === 0) return undefined;
    const stops = entries.filter((entry) => entry.conversationId === chat.id && entry.status !== "refused");
    const stoppedRuns = new Set(stops.flatMap((entry) => isKind(entry, "turn.stop") && !entry.payload.sendNow ? entry.payload.runId : []));
    const stoppedRequests = new Set(stops.flatMap((entry) => isKind(entry, "request.stop") && entry.payload.participantId === id ? entry.payload.requestMessageId : []));
    const left = { turns: turns.filter(({ runId }) => !stoppedRuns.has(runId)), requests: requests.filter((request) => !stoppedRequests.has(request)) };
    return { ...left, sent: left.turns.length + left.requests.length === 0 };
  };
  return { rows, messages, activity, status, waitingSince, waits, stopOf };
};

type Work = ReturnType<typeof workIn>;

const stateOf = ({ status: statuses, waits }: Work, id: string, status: SessionsWorkStatus, stop: MemberStop | undefined): string => {
  const wait = status === "waiting" ? waits.get(id) : undefined;
  return stop?.sent ? "Stopping…" : wait ? sessionsOwnRequestWaitLabel(wait) : sessionsMemberStatusLabel(statuses.get(id), status) ?? SESSIONS_WORK_STATUS_LABELS[status];
};

const memberRow = (work: Work, member: Member): MemberRow => {
  const { rows, activity, waitingSince, waits } = work;
  const { id } = member;
  const status = sessionsMemberStatus(work.status.get(id), undefined, activity.finishedAt.get(id), waitingSince.has(id), waits.has(id));
  const stop = status === "waiting" && waits.has(id) ? work.stopOf(id) : undefined;
  const isIts = (row: Row): boolean => row.role === "participant" && (row.participantId ? row.participantId === id : row.participantLabel === `@${member.handle}`);
  const reply = activity.runningReply.get(id);
  const target = reply ? rows.find((row) => row.id === reply.id)
    : rows.filter((row) => isIts(row) && row.status !== "pending" && !row.hidden && Boolean(row.content || row.attachments?.length)).at(-1);
  return { member, status, state: stateOf(work, id, status, stop), stop, opens: target && { messageId: target.id, threadRootId: target.threadRootId } };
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

  const present = (group: "current" | "previous") => ({ participant: { id, kind }, status: now, task }: (typeof current)[number]): SessionRow => {
    const stop = now === "running" || waits.has(id) ? work.stopOf(id) : undefined;
    return {
      id, title: titleOf(members.find((member) => member.id === id)!), provider: kind, status: now, group, stop,
      state: sessionsViewText(stateOf(work, id, now, stop), names),
      time: timeOf(now, activity.runningSince.get(id), waitingSince.get(id), task, messages) ?? (now === "idle" ? undefined : worked(task))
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
const timeOf = (status: SessionsWorkStatus, since: string | undefined, waitedAt: string | undefined, task: SessionsMemberTask | undefined, messages: readonly ChatMessage[]): SessionRow["time"] => {
  if (status === "running") {
    const from = since ?? (task && sessionsTaskRunningSince(task.item, messages));
    return from ? { since: from } : undefined;
  }
  const before = status === "waiting" && since && waitedAt ? Date.parse(waitedAt) - Date.parse(since) : NaN;
  return before >= 0 ? { ms: before } : undefined;
};
