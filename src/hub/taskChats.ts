import type { ChatMessage, Conversation } from "../shared/types";
import { isServerCard, type HubCardOutcome } from "../shared/hubCards";
import type { HubCard } from "../shared/hubOps";
import { paperNoticeOf } from "../shared/paperNotices";
import { TASK_APP_ACTOR, appMoveColumn, workColumn, type TaskBoard } from "../shared/tasks";
import type { HubOpApplied } from "./hubOps/types";
import { quote } from "./memoryRows";
import { isTurnReply, type TaskCards, type TaskCardsStore } from "./taskCards";
import type { TaskPapers } from "./taskPapers";
import { memberIds, partTurnEndSql, removedMembersSql } from "./taskMembers";
import { TASK_BUMP_SQL, TASK_FROM, TASK_FULL_COLUMNS, TASK_SEQ_SQL, cardsJson, rowCards, rowHistory, rowMembers, withHistory, type StoredTaskCard, type TaskRow } from "./taskRows";
import { taskTurnEnds, type TaskTurnEnd } from "./taskTurnEnds";
import { blockedForWait, partBlockedForWait } from "./taskWaits";

/** The server's chats as the tasks follow them (HubOps). */
export interface ChatChanges {
  onApplied: (listener: (applied: HubOpApplied) => void) => void;
}

interface TaskChatsDependencies {
  store: TaskCardsStore;
  cards: TaskCards;
  papers: TaskPapers;
  ready: () => Promise<void>;
  serialize: <T>(work: () => Promise<T>) => Promise<T>;
  unfollowRemoved: (conversationId: string, removed: readonly string[]) => Promise<void>;
}

/** What a chat's change does to its tasks: a member's turn that began,
 *  stopped or failed, an answered card, a member removed, the chat archived
 *  or deleted. */
export class TaskChats {
  constructor(private readonly deps: TaskChatsDependencies) {}

  /** Takes every chat change the server applies (HubOps). */
  follow(ops: ChatChanges): void {
    ops.onApplied((applied) => {
      const work = this.workOf(applied);
      if (!work) return;
      void this.deps.serialize(async () => {
        await this.deps.ready();
        await work.does();
      }).catch((error) => this.deps.store.log(work.failed, { message: error instanceof Error ? error.message : String(error) }));
    });
  }

  private workOf({ entry, conversation, before, previous }: HubOpApplied): { does: () => Promise<unknown>; failed: string } | undefined {
    const { cards, papers } = this.deps;
    const changed = papers.namedBy(entry.effect);
    if (changed.length) return { does: () => papers.changed(changed), failed: "hub.tasks.papers-error" };
    const effect = entry.effect as { kind: string; metadata?: Record<string, unknown>; message?: ChatMessage; messageId?: string; card?: HubCard; last?: boolean };
    if (effect.kind === "message.update" || effect.kind === "message.create") {
      // An archived chat's tasks go back to the backlog (chatChanged).
      if (!conversation || !effect.message || conversation.metadata?.archived === true) return undefined;
      const message = effect.message;
      // A member's turn (a request's, or one of its own) was stopped or
      // failed: it cannot move its task, so the server does (turnsEnded).
      const ends = effect.kind === "message.update" ? taskTurnEnds(previous, message, conversation.messages) : [];
      if (ends.length) return { does: () => this.turnsEnded(conversation.id, ends), failed: "hub.tasks.turn-ended-error" };
      // It began one: a task whose cards are answered is at work again.
      const began = isTurnReply(message) && message.status !== "error" && !(previous && isTurnReply(previous as ChatMessage));
      if (!began) return undefined;
      const paper = paperNoticeOf(conversation.messages.find(({ id }) => id === message.metadata?.sourceMessageId) ?? {});
      if (!paper && !cards.mayHold(conversation.id)) return undefined;
      return { does: async () => {
        await cards.started(conversation, message);
        if (paper) await cards.startedByPaper(conversation, message, paper.artifactId);
      }, failed: "hub.tasks.turn-began-error" };
    }
    if (effect.kind === "message.remove") {
      return conversation && cards.mayHold(conversation.id) ? { does: () => cards.broughtAgain(conversation, effect.messageId!), failed: "hub.tasks.answer-again-error" } : undefined;
    }
    if (effect.kind === "card.settle") {
      const card = effect.card;
      return card && isServerCard(card) && (card.outcome as HubCardOutcome | undefined)?.result === "applied"
        ? { does: () => cards.answered(card), failed: "hub.tasks.card-answered-error" } : undefined;
    }
    // A chat came from another server: its tasks' cards are raised here, and what their papers ask.
    if (effect.kind === "chat.import") {
      return effect.last ? { does: async () => {
        if (cards.mayHold(entry.conversationId)) await cards.reconcile(entry.conversationId);
        await papers.ofChat(entry.conversationId);
      }, failed: "hub.tasks.cards-error" } : undefined;
    }
    if (effect.kind === "conversation.delete") return { does: () => this.chatDeleted(entry.conversationId), failed: "hub.tasks.chat-changed-error" };
    if (effect.kind !== "conversation.update" || !conversation || !effect.metadata) return undefined;
    const change = membersChange(effect.metadata, conversation, before);
    return change && { does: () => this.chatChanged(conversation.id, change), failed: "hub.tasks.chat-changed-error" };
  }

  /** A chat's members or its archive changed (the User, 2026-12-02): its
   *  tasks in their board's work column (the first open one) whose assignee
   *  was removed from the chat, or all of them once the chat is archived, go
   *  back to the backlog, unassigned, with a line in their history; Start or
   *  a new assignee takes them on from there. So do those that wait on a
   *  card, which closes (the User, 2026-12-26). Tasks in other columns stay
   *  where they are; an unarchive moves nothing back. Done here, as the
   *  server takes the chat's change, for members here and on machines alike. */
  async chatChanged(conversationId: string, change: { archived: boolean; removed: readonly string[] }): Promise<number> {
    const { store, cards } = this.deps;
    await this.deps.ready();
    // Members removed from it do their parts no more (removedMembersSql); first, as the moves below check versions.
    for (const found of change.removed.length ? await store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
      where t.conversation_id = ${quote(conversationId)} and t.members_json is not null;`) : []) {
      const sql = removedMembersSql(found, change.removed, store.now().toISOString());
      if (!sql) continue;
      await store.run(sql);
      for (const card of rowCards(found)) {
        if (card.toId !== found.assigneeId && change.removed.includes(card.toId)) await cards.close(conversationId, [card], `@${card.to} left the chat`);
      }
    }
    const rows = await store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
      where t.conversation_id = ${quote(conversationId)} and t.assignee_id is not null;`);
    let moved = 0;
    for (const found of rows) {
      if (!change.archived && !change.removed.includes(found.assigneeId ?? "")) continue;
      const why = change.archived ? "Chat archived" : `Assignee @${found.assigneeHandle ?? "?"} removed from the chat`;
      if (await this.unassigned(found, why, change.archived)) {
        moved += 1;
        store.log("hub.tasks.unassigned", { taskId: found.id, conversationId, reason: change.archived ? "archived" : "member-removed" });
      }
      await cards.close(conversationId, rowCards(found), change.archived ? "The chat was archived" : `@${found.assigneeHandle ?? "?"} left the chat`);
    }
    // A member out of the chat follows no task from it any more (an archived
    // chat's members keep following: it may be restored, and a comment says
    // it did not reach them meanwhile).
    if (change.removed.length) {
      await this.deps.unfollowRemoved(conversationId, change.removed);
      // What their papers still ask is asked of the task's assignee now.
      await this.deps.papers.ofChat(conversationId, change.removed);
    }
    return moved;
  }

  /** A deleted chat's tasks that waited on a card wait on nothing now: its
   *  cards went with it. So did its papers, off the tasks of other chats. */
  private async chatDeleted(conversationId: string): Promise<void> {
    await this.deps.papers.chatDeleted(conversationId);
    for (const found of await this.deps.cards.rowsOf(conversationId)) await this.unassigned(found, "Chat deleted", true);
  }

  /** A task nobody can work on any more: at work or waiting for an answer,
   *  it goes back to the backlog, unassigned. Whether it moved. */
  private async unassigned(found: TaskRow, why: string, chatGone: boolean): Promise<boolean> {
    const { store } = this.deps;
    const board = await store.board(found.project);
    const work = workColumn(board);
    const held = rowCards(found);
    const waits = held.length > 0 && kindOf(board, found.columnId) === "blocked";
    if (!work || (found.columnId !== work.id && !blockedForWait(found) && !waits)) {
      if (held.length) await store.run(`${TASK_BUMP_SQL} update hub_tasks set cards_json = null, change_seq = ${TASK_SEQ_SQL} where id = ${quote(found.id)};`);
      return false;
    }
    // A board with no Backlog column: it stays, unassigned, its card says why.
    const backlog = appMoveColumn(board, "backlog");
    const target = backlog ?? (waits ? board.columns.find((column) => column.id === found.columnId)! : work);
    const at = store.now().toISOString();
    const parts = rowMembers(found).map((member) => `@${member.handle}`);
    const text = `${backlog ? `${why}: back in ${backlog.name}${chatGone ? ", unassigned" : ""}` : `${why}: unassigned, stays in ${target.name} (the board has no Backlog column)`}${parts.length ? `; the parts of ${parts.join(", ")} end` : ""}`;
    const history = withHistory(rowHistory(found), [{ at, by: TASK_APP_ACTOR, text }]);
    await store.run(`${TASK_BUMP_SQL} update hub_tasks set column_id = ${quote(target.id)}, column_at = ${quote(at)}, column_seq = ${TASK_SEQ_SQL},
      moved_by = ${quote(TASK_APP_ACTOR)}, column_note = ${backlog ? "null" : quote(why)}, column_note_at = ${backlog ? "null" : quote(at)}, assignee_id = null, assignee_handle = null, live_json = null,
      members_json = null, plan_json = null, cards_json = null,
      history_json = ${quote(JSON.stringify(history))}, version = version + 1, updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)},
      change_seq = ${TASK_SEQ_SQL} where id = ${quote(found.id)} and version = ${Number(found.version)} and column_id = ${quote(found.columnId)};`);
    return this.wrote(found, target.id);
  }

  /** Tasks whose assignee's turn on them was stopped or failed (the User,
   *  2026-12-02: "stopped, error, limit" are not In progress, and the
   *  assignee, which moves its own task, cannot then): the task its request
   *  was given with, or for a turn given without one every task of that
   *  assignee in that chat, still in its board's Working column, goes to the
   *  Paused column after a Stop and to the first Blocked one after a
   *  failure, a usage limit, the turn's time limit or a quit, with a card
   *  that says why and Continue (TaskCards.failed; the User, 2026-12-26); so
   *  does one still in the Backlog, whose assignee's turn on it failed before
   *  it moved it. A board with no column of that kind keeps it where it is, its card saying
   *  why. Tasks in any other column (the project's own, Other) are never
   *  moved. Done here, as the server takes the chat's change, for members on
   *  the computer and on machines alike. */
  async turnsEnded(conversationId: string, ends: readonly TaskTurnEnd[]): Promise<number> {
    const { store } = this.deps;
    await this.deps.ready();
    let moved = 0;
    for (const end of ends) {
      const rows = end.taskId ? [await store.row(end.taskId)] : await store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
        where t.conversation_id = ${quote(conversationId)} and (t.assignee_id = ${quote(end.participantId)}
        or instr(coalesce(t.members_json, ''), ${quote(`"participantId":${JSON.stringify(end.participantId)}`)}) > 0);`);
      for (const found of rows) if (found?.conversationId === conversationId && await this.turnEndedOn(found, end)) moved += 1;
    }
    return moved;
  }

  /** One task of an ended turn: whether it (or the member's part) moved. */
  private async turnEndedOn(found: TaskRow, end: TaskTurnEnd): Promise<boolean> {
    const { store, cards } = this.deps;
    const mine = rowCards(found).filter((card) => card.toId === end.participantId);
    // A turn on something else leaves the task and its questions as they are;
    // so does a Stop while one waits (the User, 2026-12-26).
    if (mine.length && !end.taskId && !mine.some((card) => card.runId && card.runId === end.runId)) return false;
    if (end.to === "paused" && mine.some((card) => card.state === "open")) return false;
    const board = await store.board(found.project);
    const work = workColumn(board);
    const part = found.assigneeId === end.participantId ? undefined : rowMembers(found).find((member) => member.participantId === end.participantId);
    // In Blocked while it waited for her answer, it was at work all the same (taskWaits).
    const atWork = part ? part.column === work?.id || partBlockedForWait(part, board) : found.assigneeId === end.participantId && (found.columnId === work?.id || blockedForWait(found));
    const notBegun = end.to === "blocked" && Boolean(end.taskId) && kindOf(board, part?.column ?? found.columnId) === "backlog";
    if (!work || (!atWork && !notBegun && !mine.length)) return false;
    // A split task is its members' work, not the main session's that leads it (taskFocus): its turn ends move it not.
    if (!part && !mine.length && rowMembers(found).length) return false;
    if (end.to === "blocked" && await cards.failed(found, end)) return true;
    if (part) return this.partTurnEnded(found, end, mine);
    const moveTo = appMoveColumn(board, end.to);
    const target = moveTo?.id ?? found.columnId;
    const at = store.now().toISOString();
    const history = withHistory(rowHistory(found), [{ at, by: TASK_APP_ACTOR, text: moveTo
      ? `${end.note}: moved to ${moveTo.name}` : `${end.note}: stays in ${board.columns.find((column) => column.id === found.columnId)?.name ?? work.name} (the board has no ${end.to === "paused" ? "Paused" : "Blocked"} column)` }]);
    const moveSql = moveTo ? `column_id = ${quote(moveTo.id)}, column_at = ${quote(at)}, column_seq = ${TASK_SEQ_SQL}, moved_by = ${quote(TASK_APP_ACTOR)},` : "";
    await store.run(`${TASK_BUMP_SQL} update hub_tasks set ${moveSql}${withoutCards(found, mine)}
      column_note = ${quote(end.note)}, column_note_at = ${quote(at)}, history_json = ${quote(JSON.stringify(history))}, version = version + 1,
      updated_at = ${quote(at)}, updated_by = ${quote(TASK_APP_ACTOR)}, change_seq = ${TASK_SEQ_SQL}
      where id = ${quote(found.id)} and version = ${Number(found.version)} and column_id = ${quote(found.columnId)};`);
    if (!await this.wrote(found, target)) return false;
    store.log("hub.tasks.turn-ended", { taskId: found.id, conversationId: found.conversationId, to: target, note: end.note });
    // Its followers hear of a move to a blocked column, by AccordAgents.
    const after = moveTo && await store.row(found.id);
    if (after) await store.told(after);
    return Boolean(moveTo);
  }

  /** A member's turn on its part was stopped or failed (partTurnEndSql). Whether its part moved. */
  private async partTurnEnded(found: TaskRow, end: TaskTurnEnd, mine: readonly StoredTaskCard[]): Promise<boolean> {
    const { store } = this.deps;
    const change = partTurnEndSql(found, end, await store.board(found.project), store.now().toISOString(), withoutCards(found, mine));
    if (!change) return false;
    await store.run(change.sql);
    const moved = await this.wrote(found);
    if (moved) store.log("hub.tasks.part-turn-ended", { taskId: found.id, to: change.to, note: end.note });
    return moved;
  }

  /** Whether the change of a task as `found` was written (nothing else changed it meanwhile). */
  private async wrote(found: TaskRow, columnId?: string): Promise<boolean> {
    const after = await this.deps.store.row(found.id);
    return Boolean(after && after.version === Number(found.version) + 1 && (columnId === undefined || after.columnId === columnId));
  }
}

/** Only what a chat's change did: an archive, or members that were in the
 *  server's copy of the chat and are not now. A member the main session has
 *  just added may have its task here before the chat's copy names it (the
 *  task's assignee is taken on the main session's word): a change that does
 *  not list it yet has not removed it. */
function membersChange(metadata: Record<string, unknown>, conversation: Conversation, before: HubOpApplied["before"]): { archived: boolean; removed: string[] } | undefined {
  const archived = metadata.archived === true && before?.metadata.archived !== true;
  const now = memberIds(conversation.metadata);
  const removed = metadata.participants === undefined || !before ? [] : [...memberIds(before.metadata)].filter((id) => !now.has(id));
  return archived || removed.length ? { archived, removed } : undefined;
}

/** SQL: the task without a member's answered cards, if it has any (put before the change's other columns). */
function withoutCards(found: TaskRow, gone: readonly StoredTaskCard[]): string {
  if (!gone.length) return "";
  const kept = cardsJson(rowCards(found).filter((card) => !gone.some((item) => item.id === card.id)));
  return ` cards_json = ${kept === null ? "null" : quote(kept)},`;
}

function kindOf(board: TaskBoard, columnId: string): string | undefined {
  return board.columns.find((column) => column.id === columnId)?.kind;
}
