import type { ChatParticipant } from "../shared/types";
import {
  TASK_APP_ACTOR, TASK_MEMBERS_MAX, appMoveColumn, backlogColumn, workColumn,
  type TaskBoard, type TaskColumn, type TaskError
} from "../shared/tasks";
import type { TaskCommentActor } from "./hubTaskComments";
import { quote } from "./memoryRows";
import type { TaskTurnEnd } from "./taskTurnEnds";
import { madeAfter } from "./taskPlans";
import { memberReason } from "./taskReasons";
import { blockedForWait, partBlockedForWait } from "./taskWaits";
import { TASK_BUMP_SQL, TASK_SEQ_SQL, cardsJson, checkedLive, checkedPlan, membersJson, rowCards, rowHistory, rowMembers, rowPlanOf, withHistory, type StoredMember, type TaskRow } from "./taskRows";

/**
 * A task split among members (the User, 2026-12-03): the chat's main
 * session is its assignee and leads it, each member does its part and keeps
 * its part's column. What the server's tasks store does with them.
 */

export function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@+/, "").toLowerCase();
}

/** What a chat the server keeps says of who may give parts of its tasks. */
export interface MemberChatAccess {
  mainSessionParticipantId?: unknown;
  participants?: unknown;
}

/**
 * A member given a part of a task (a delegation of a task already on the
 * board; the chat's main session or the User only): a task with no assignee
 * becomes the member's; its assignee or a member it has already changes
 * nothing (rework of its part); otherwise the work is split, the main session
 * leading it as its assignee and the earlier assignee doing its part, where
 * the task stood (the User, 2026-12-03). Sets the row's assignee; gives the
 * members after it and what the history says.
 */
export function memberAdded(row: TaskRow, members: StoredMember[], raw: unknown, board: TaskBoard, actor: TaskCommentActor,
  access: MemberChatAccess | undefined): { members: StoredMember[]; notes: string[] } | TaskError {
  const bad = (message: string): TaskError => ({ code: "invalid_request", message });
  const named = raw as { participantId?: unknown; handle?: unknown } | null;
  if (!named || typeof named !== "object" || typeof named.participantId !== "string" || !named.participantId || typeof named.handle !== "string" || !named.handle.trim()) {
    return bad("A member has an id and a handle.");
  }
  if (!row.conversationId) return bad("A task gets members once it has a chat (Start it from the board).");
  const participants = (Array.isArray(access?.participants) ? access.participants : []) as ChatParticipant[];
  // The chat's main session leads a split task, given by itself or by the User.
  const main = participants.find((item) => item?.id === access?.mainSessionParticipantId);
  const lead = actor.kind === "member" ? (actor.conversationId === row.conversationId && main?.id === actor.participantId ? actor : undefined)
    : main && { participantId: main.id, handle: normalizeHandle(main.handle) };
  if (actor.kind !== "owner" && !lead) return bad("Only the chat's main session gives a part of a task to a member.");
  const found = participants.find((item) => item?.id === named.participantId);
  const member = { participantId: named.participantId, handle: normalizeHandle(found?.handle ?? named.handle) };
  const notes: string[] = [];
  if (!row.assigneeId) {
    row.assigneeId = member.participantId;
    row.assigneeHandle = member.handle;
    notes.push(`Assigned to @${member.handle}`);
    // No earlier plan is its (assigneesPlan); its part, if it had one, goes with its plan (partsWithoutAssignee).
    row.planJson = null;
    return { members, notes };
  }
  if (row.assigneeId === member.participantId || members.some((item) => item.participantId === member.participantId)) return { members, notes };
  if (!lead) return bad("A task is split among members under its chat's main session; this chat has none.");
  let next = [...members];
  // Split: the main session leads it, its assignee until now does its part. One the app held in Blocked for
  // its answer is back at work, its part in the working column (taskWaits holds the part from now on).
  if (row.assigneeId !== lead.participantId) {
    const work = workColumn(board);
    if (work && blockedForWait(row)) {
      row.columnId = work.id;
      row.columnNote = null;
      notes.push(`Moved to ${work.name}`);
    }
    // Its own blocked reason and its plan (its CLI's or its own) go with its part (taskReasons); the lead's plan is its own.
    const plan = rowPlanOf(row);
    next.push({ participantId: row.assigneeId, handle: normalizeHandle(row.assigneeHandle ?? "?"), column: row.columnId,
      ...(row.columnNote && memberReason(row, board) ? { note: row.columnNote } : {}),
      ...(plan?.steps.length ? { plan: plan.steps } : {}), ...(plan?.by ? { planBy: plan.by, ...(plan.at ? { planAt: plan.at } : {}) } : {}) });
    row.planJson = null;
    notes.push(`@${row.assigneeHandle ?? "?"} works on a part`);
    row.assigneeId = lead.participantId;
    row.assigneeHandle = lead.handle;
    notes.push(`Assigned to @${lead.handle}`);
  }
  if (member.participantId !== row.assigneeId) {
    next = next.filter((item) => item.participantId !== member.participantId);
    next.push({ participantId: member.participantId, handle: member.handle, column: backlogColumn(board).id });
    notes.push(`@${member.handle} works on a part`);
  }
  if (next.length > TASK_MEMBERS_MAX) return bad(`A task has at most ${TASK_MEMBERS_MAX} members besides its assignee.`);
  // Split, it has no plan of its own: its parts have theirs (one the lead wrote for it alone included).
  if (next.length) row.planJson = null;
  return { members: next, notes };
}

/** A member moves its part (never the task: its assignee owns the task's
 *  column). Work on a part is work on the task: a part going to the working
 *  column puts the task in it. Gives the members after it and the lines. */
export function partMoved(row: TaskRow, members: StoredMember[], part: StoredMember, column: TaskColumn, board: TaskBoard, reason?: string):
  { members: StoredMember[]; notes: string[] } {
  const notes: string[] = [];
  let next = members;
  // Moved, or its blocked reason said again otherwise (taskReasons): the
  // reason goes with a blocked part, and any move clears the old one.
  if (column.id !== part.column || (reason && reason !== part.note)) {
    // The app's wait on it (taskWaits) ends too: the member said where it stands.
    const { note: _note, waits: _waits, ...rest } = part;
    next = members.map((member) => member === part ? { ...rest, column: column.id, ...(reason ? { note: reason } : {}) } : member);
    notes.push(column.id !== part.column ? `@${part.handle}'s part: ${column.name}${reason ? ` (${reason})` : ""}` : `@${part.handle}'s part blocked: ${reason}`);
  }
  const work = workColumn(board);
  if (column.kind === "working" && work && row.columnId !== work.id) {
    row.columnId = work.id;
    row.columnNote = null;
    notes.push(`Moved to ${work.name}`);
  }
  return { members: next, notes };
}

/** A member's turn on its part was stopped or failed: its part, in the work
 *  column (or in Blocked while it waited for an answer, taskWaits), goes
 *  where the task would (HubTasks.turnEndedOn); the task stays where its
 *  assignee keeps it. `cardsSql`: the task without the part's answered cards,
 *  when it has any (taskChats). The change to write, or none. */
export function partTurnEndSql(found: TaskRow, end: TaskTurnEnd, board: TaskBoard, at: string, cardsSql = ""): { sql: string; to: string } | undefined {
  const work = workColumn(board);
  const part = rowMembers(found).find((member) => member.participantId === end.participantId);
  if (!work || !part || (part.column !== work.id && !partBlockedForWait(part, board) && !cardsSql)) return undefined;
  const moveTo = appMoveColumn(board, end.to);
  if (!moveTo) return undefined;
  const { waits: _waits, ...moved } = part;
  // Why, on its row as on a task's card (a blocked part says why, taskReasons).
  const members = rowMembers(found).map((member) => member.participantId === part.participantId ? { ...moved, column: moveTo.id, note: end.note } : member);
  const history = withHistory(rowHistory(found), [{ at, by: TASK_APP_ACTOR, text: `${end.note}: @${part.handle}'s part moved to ${moveTo.name}` }]);
  const stored = membersJson(members);
  return {
    to: moveTo.id,
    sql: `${TASK_BUMP_SQL} update hub_tasks set${cardsSql} members_json = ${stored === null ? "null" : quote(stored)}, history_json = ${quote(JSON.stringify(history))},
      version = version + 1, updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)}, change_seq = ${TASK_SEQ_SQL}
      where id = ${quote(found.id)} and version = ${Number(found.version)};`
  };
}

/** Members removed from the task's chat do their parts no more: a part of
 *  theirs left in the work column would hold the task there for good, and
 *  comments would go on trying to reach them. The change to write, or none. */
export function removedMembersSql(found: TaskRow, removed: readonly string[], at: string): string | undefined {
  const members = rowMembers(found);
  const gone = members.filter((member) => removed.includes(member.participantId));
  if (!gone.length) return undefined;
  const history = withHistory(rowHistory(found), gone.map((member) => ({ at, by: TASK_APP_ACTOR, text: `@${member.handle} removed from the chat: no longer works on a part` })));
  const stored = membersJson(members.filter((member) => !removed.includes(member.participantId)));
  // The cards that held their parts go with them (taskCards).
  const cards = cardsJson(rowCards(found).filter((card) => !gone.some((member) => member.participantId === card.toId)));
  return `${TASK_BUMP_SQL} update hub_tasks set members_json = ${stored === null ? "null" : quote(stored)}, cards_json = ${cards === null ? "null" : quote(cards)}, history_json = ${quote(JSON.stringify(history))},
    version = version + 1, updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)}, change_seq = ${TASK_SEQ_SQL}
    where id = ${quote(found.id)} and version = ${Number(found.version)};`;
}

/** A task's stored members with a sync's plans and live states put in: the
 *  members it has only (a sync never adds one), the same text when nothing
 *  changed. */
export function syncedMembers(stored: string | null, synced: unknown): string | null {
  if (!Array.isArray(synced) || !stored) return stored;
  const members = rowMembers({ membersJson: stored });
  let changed = false;
  const next = members.map((member) => {
    const entry = (synced as Array<{ participantId?: unknown; plan?: unknown; planAt?: unknown; live?: unknown } | null>)
      .find((item) => item?.participantId === member.participantId);
    if (!entry) return member;
    const updated: StoredMember = { ...member };
    // Its CLI's list takes the place of any plan but the one the member wrote
    // itself after the list was made; its clearing takes only its own (taskPlans).
    const keepsOwn = Boolean(member.planBy) && (entry.plan === null || !madeAfter(entry.planAt, member.planAt));
    if (entry.plan !== undefined && !keepsOwn) {
      const plan = entry.plan === null ? undefined : checkedPlan(entry.plan) ?? [];
      delete updated.planBy;
      delete updated.planAt;
      if (plan) updated.plan = plan;
      else delete updated.plan;
    }
    if (entry.live !== undefined) {
      const live = entry.live === null ? undefined : checkedLive(entry.live);
      if (live) updated.live = live;
      else delete updated.live;
    }
    if (JSON.stringify(updated) !== JSON.stringify(member)) changed = true;
    return updated;
  });
  return changed ? membersJson(next) : stored;
}

/** The ids of a chat's members, as its metadata lists them. */
export function memberIds(metadata: unknown): Set<string> {
  const listed = (metadata as { participants?: unknown } | undefined)?.participants;
  return new Set((Array.isArray(listed) ? listed as Array<{ id?: unknown }> : [])
    .map((member) => member?.id).filter((id): id is string => typeof id === "string"));
}

/** SQL: the task has this member (by id or handle) among its members. */
export function memberMatch(id: string, handle: string): string {
  // Handles whatever their case (a member split off an old task kept its assignee's).
  return `(instr(coalesce(t.members_json, ''), ${quote(`"participantId":${JSON.stringify(id)}`)}) > 0
    or instr(lower(coalesce(t.members_json, '')), ${quote(`"handle":${JSON.stringify(handle.toLowerCase())}`)}) > 0)`;
}
