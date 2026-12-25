import { buildSessionsViewIndex, MAIN_SESSION_HANDLE, sessionsFormerMembers, sessionsViewLane, type SessionsViewIndex } from "../../shared/mainSession";
import {
  latestTaskByMember, memberRunningSince, sessionsFormerMemberStatus, sessionsMemberActivity, sessionsMemberDetail, sessionsMemberStatus, sessionsMemberStatusLabel,
  sessionsMemberTitle, sessionsMembersWaitingOnOwnRequests, sessionsMembersWaitingSince, sessionsOwnRequestWaitLabel, sessionsTaskRunningSince, titleTaskByMember,
  SESSIONS_REMOVED_MEMBER_DETAIL, SESSIONS_WORK_STATUS_LABELS,
  type SessionsMemberActivity, type SessionsMemberTask, type SessionsOwnRequestWait, type SessionsWorkStatus
} from "../../shared/mainSessionView";
import { PLAN_USAGE_CLI_NAMES } from "../../shared/planUsage";
import { sessionsViewNamesOf, sessionsViewText, type SessionsViewNames } from "../../shared/sessionsViewText";
import type { ChatParticipantRosterStatus } from "../../shared/chatParticipantStatus";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestItem, ChatProviderKind } from "../../shared/types";
import type { Card } from "../protocol/cards";
import type { Chat, Member } from "../protocol/chats";
import { isKind, type QueueEntry } from "../queue/entry";
import { messagesOf } from "./message";
import type { Row } from "./rows";

/** Another member of a chat with a main session. Its task names it there. */
export interface SessionMember {
  id: string;
  title: string;
  /** Never shown: what the members call it in their texts. */
  handle: string;
  /** Unknown for one that left before any task of it named its provider. */
  kind?: ChatProviderKind;
  /** Absent once it was removed from the chat. */
  member?: Member;
}

/** What the open chat with a main session is, worked out once from its rows for every screen that shows a part of it. */
export interface Sessions {
  chat: Chat;
  main: Pick<Member, "id" | "handle"> & Partial<Pick<Member, "kind">>;
  /** By id, removed ones among them. */
  members: ReadonlyMap<string, SessionMember>;
  rows: readonly Row[];
  /** Every turn that goes on, above those rows too. */
  turns: readonly Row[];
  /** The rows and those turns as the shared rules read them. */
  messages: readonly ChatMessage[];
  messagesById: ReadonlyMap<string, ChatMessage>;
  index: SessionsViewIndex;
  names?: SessionsViewNames;
  statuses: ReadonlyMap<string, ChatParticipantRosterStatus>;
  activity: SessionsMemberActivity;
  /** The members her cards hold up, and since when. */
  waiting: ReadonlyMap<string, string>;
  /** The members that wait for answers to their own requests. */
  asking: ReadonlyMap<string, SessionsOwnRequestWait>;
  tasks: ReadonlyMap<string, SessionsMemberTask>;
}

/** Undefined for a chat from before the main session. `waiting`: the cards of the chat she has still to answer. */
export const sessionsOf = (chat: Chat, rows: readonly Row[], waiting: readonly Card[]): Sessions | undefined => {
  const mainId = chat.mainSessionParticipantId;
  if (!mainId) return undefined;
  // The list also names the answers that run above the page.
  const known = new Set(rows.map((row) => row.id));
  const all: Row[] = [...(chat.activity ?? []).filter((event) => !known.has(event.id)), ...rows];
  const plain = messagesOf(all, waiting);
  const statuses = statusesOf(all, plain);
  const messages = withTaskEnds(plain, new Set([...statuses.keys()].filter((id) => statuses.get(id) === "pending")));
  const present = chat.members ?? [];
  const named = titleTaskByMember(messages);
  const titled = (member: { id: string; handle: string; kind?: ChatProviderKind; taskTitle?: string }): SessionMember =>
    ({ id: member.id, handle: member.handle, kind: member.kind, title: sessionsMemberTitle(member, named.get(member.id)?.item) });
  const members = [
    ...sessionsFormerMembers(messages, present, mainId).map(titled),
    ...present.filter((member) => member.id !== mainId).map((member) => ({ ...titled(member), member }))
  ];
  return {
    chat,
    main: present.find((member) => member.id === mainId) ?? { id: mainId, handle: MAIN_SESSION_HANDLE },
    members: new Map(members.map((member) => [member.id, member])),
    rows,
    turns: all.filter((row) => row.role === "participant" && row.status === "pending"),
    messages,
    messagesById: new Map(messages.map((message) => [message.id, message])),
    index: buildSessionsViewIndex(messages, mainId),
    names: sessionsNamesOf(chat, messages),
    statuses,
    activity: sessionsMemberActivity(messages),
    waiting: sessionsMembersWaitingSince(messages, waiting.map(({ requesterParticipantId, holdsTurn, createdAt }) => ({ status: "pending", requesterParticipantId, holdsTurn, createdAt }))),
    asking: sessionsMembersWaitingOnOwnRequests(messages),
    tasks: latestTaskByMember(messages)
  };
};

/** What a chat with a main session calls its members: their tasks, never a handle. Undefined for a chat without one. */
export const sessionsNamesOf = (chat: Chat, messages?: readonly ChatMessage[]): SessionsViewNames | undefined =>
  sessionsViewNamesOf({ metadata: { mainSessionParticipantId: chat.mainSessionParticipantId, participants: chat.members as Partial<ChatParticipant>[] | undefined }, messages });

/** What each member does now, as far as its rows say. */
const statusesOf = (rows: readonly Row[], messages: readonly ChatMessage[]): Map<string, ChatParticipantRosterStatus> => {
  const statuses = new Map<string, ChatParticipantRosterStatus>();
  rows.forEach((row, position) => {
    if (row.role !== "participant" || !row.participantId) return;
    const known = statuses.get(row.participantId);
    if (row.status === "pending") statuses.set(row.participantId, row.compacting || known === "compacting" ? "compacting" : "running");
    else if (!known && messages[position]?.metadata?.pendingChoice) statuses.set(row.participantId, "pending");
  });
  return statuses;
};

/**
 * Tasks as they stand now. A message above the newest page is not read again,
 * so the task it gave would run for ever: the member's own answer to it is
 * newer and says how it ended. Not while the member waits for her, nor while
 * that answer waits for requests of its own: a later one ends the task.
 */
export const withTaskEnds = (messages: readonly ChatMessage[], waiting: ReadonlySet<string>): ChatMessage[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  // What a member asks others in the middle of its turn is no answer.
  const answers = new Map(messages.filter((message) => message.role === "participant" && !message.metadata?.participantRequest)
    .map((message) => [`${message.metadata?.sourceMessageId} ${message.participantId}`, message]));
  const asItStands = (item: ChatParticipantRequestItem, requestId: string): ChatParticipantRequestItem => {
    if (item.status !== "running" || waiting.has(item.targetParticipantId)) return item;
    const answer = byId.get(item.replyMessageId ?? "") ?? answers.get(`${requestId} ${item.targetParticipantId}`);
    if (!answer || answer.status === "pending" || answer.metadata?.requestAnswer?.state === "interim") return item;
    if (answer.status === "error") return { ...item, status: answer.metadata?.terminalReason === "user-stopped" ? "interrupted" : "failed" };
    return { ...item, status: "answered", replyMessageId: answer.id };
  };
  return messages.map((message) => {
    const batch = message.metadata?.participantRequest;
    return batch ? { ...message, metadata: { ...message.metadata, participantRequest: { ...batch, items: batch.items.map((item) => asItStands(item, message.id)) } } } : message;
  });
};

/** The member whose session a message stands in; undefined: it stands in the chat itself. */
export const sessionHolding = (sessions: Sessions, messageId: string): string | undefined => {
  const message = sessions.messagesById.get(messageId);
  const lane = message && sessionsViewLane(message, sessions.index);
  return lane?.kind === "member" && sessions.members.has(lane.participantId) ? lane.participantId : undefined;
};

/** Where a tap on a task goes: its answer, one on its way, or else the task itself. */
export const taskLanding = (sessions: Pick<Sessions, "messages">, requestId: string, item: Pick<ChatParticipantRequestItem, "replyMessageId" | "targetParticipantId">): string =>
  item.replyMessageId ?? sessions.messages.filter((message) => message.role === "participant" && message.participantId === item.targetParticipantId &&
    message.metadata?.sourceMessageId === requestId && !message.metadata.participantRequest).at(-1)?.id ?? requestId;

/** Whom an `@handle` in a text means, for the chip that stands for it. Undefined: the main session, or nobody here. */
export const memberNamed = (sessions: Sessions, handle: string): (SessionMember & { messageId?: string }) | undefined => {
  const wanted = handle.replace(/^@/, "").toLowerCase();
  // One in the chat stands behind a removed one of the same handle.
  const member = [...sessions.members.values()].filter((candidate) => candidate.handle.toLowerCase() === wanted).at(-1);
  const task = member && sessions.tasks.get(member.id);
  return member && { ...member, messageId: task && taskLanding(sessions, task.messageId, task.item) };
};

/** How a member's session stands: the line under its title. */
export interface SessionState {
  /** What it runs on and where; for one that left, that it did. */
  detail: string;
  status: SessionsWorkStatus;
  /** Nothing for one that has nothing to do. */
  words?: string;
  /** While it runs. */
  since?: string;
}

export const sessionState = (sessions: Sessions, { id, member }: SessionMember): SessionState => {
  const task = sessions.tasks.get(id)?.item;
  if (!member) {
    const status = sessionsFormerMemberStatus(task);
    return { detail: SESSIONS_REMOVED_MEMBER_DETAIL, status, ...wordsOf(status) };
  }
  const doing = sessions.statuses.get(id);
  const asking = sessions.asking.get(id);
  const status = sessionsMemberStatus(doing, task, sessions.activity.finishedAt.get(id), sessions.waiting.has(id), asking !== undefined);
  const waitsForOthers = asking && status === "waiting" && !sessions.waiting.has(id) && doing !== "pending";
  const since = status === "running" ? memberRunningSince(id, sessions.messages) ?? (task && sessionsTaskRunningSince(task, sessions.messages)) : undefined;
  return {
    detail: [detailOf(member), placeOf(member)].filter(Boolean).join(", "),
    status,
    ...wordsOf(status, waitsForOthers ? sessionsViewText(sessionsOwnRequestWaitLabel(asking), sessions.names) : sessionsMemberStatusLabel(doing, status)),
    since
  };
};

const wordsOf = (status: SessionsWorkStatus, own?: string): Pick<SessionState, "words"> =>
  status === "idle" ? {} : { words: own ?? SESSIONS_WORK_STATUS_LABELS[status] };

const detailOf = ({ kind, runtime, participant }: Member): string =>
  sessionsMemberDetail({ provider: PLAN_USAGE_CLI_NAMES[kind], model: runtime?.model ?? participant?.model, effort: runtime?.effort, mode: runtime?.mode }, ", ");

const placeOf = ({ homeMachineId, homeMachineName, cloudRun }: Member): string =>
  homeMachineId ? homeMachineName ?? "Another machine" : cloudRun ? "Cloud run" : "Local";

/** What a Stop of a member stops: every turn of it that has not ended, and what it asked of others. Nothing of one that left. */
export interface Stoppable {
  turns: readonly Row[];
  requestIds: readonly string[];
}

export const stoppableOf = (sessions: Sessions, memberId: string): Stoppable => sessions.members.get(memberId)?.member ? {
  turns: sessions.turns.filter((row) => row.participantId === memberId && row.runId),
  requestIds: sessions.asking.get(memberId)?.requestMessageIds ?? []
} : { turns: [], requestIds: [] };

/** Whether her Stop of a run or a request is on its way, until the server shows it ended; one it refused is over. */
export const isStopping = (entries: readonly QueueEntry[], { turns, requestIds }: Stoppable): boolean => {
  const runs = new Set(turns.map((row) => row.runId));
  return entries.some((entry) => entry.status !== "refused" && (
    isKind(entry, "turn.stop") ? !entry.payload.sendNow && runs.has(entry.payload.rowRunId ?? entry.payload.runId)
      : isKind(entry, "request.stop") && requestIds.includes(entry.payload.requestMessageId)));
};
