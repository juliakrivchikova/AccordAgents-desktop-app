import { attachedTogether } from "../shared/attached";
import { randomUUID } from "node:crypto";
import { NOTICE_EXISTS, NOTICE_REMOVED } from "./hubOps/constants";
import type { TaskCardRaise, TaskCardsChange } from "./hubOps/serverCards";
import type { HubCard } from "../shared/hubOps";
import type { HubCardOutcome } from "../shared/hubCards";
import {
  TASK_OPEN_CARDS_MAX, shortened, taskBlockOf, taskCardAnswer, taskCardFromInput, taskCardKind, taskCardNoticeText,
  taskFailureCard, turnSourceIds, type TaskCardAnswered, type TaskCardNotice
} from "../shared/taskCards";
import { RequestIndex, TASK_WAITS_NOTE } from "../shared/taskLive";
import {
  TASK_APP_ACTOR, TASK_BLOCKED_REASON_MAX_CHARS, appMoveColumn, workColumn,
  type HubTasksRequest, type TaskBlocked, type TaskBoard, type TaskCardsAsked, type TaskColumn, type TaskError, type TaskHistoryEntry, type TaskRecord, type TaskResult
} from "../shared/tasks";
import { decisionKey, sentAnswers } from "../shared/chatComments";
import { answerText } from "../shared/decisionCards";
import { chatMessageAddressees } from "../shared/mainSession";
import type { Attached, ChatMessage, ChatTaskBlock, ChatUserQuestionAnswers, ChatUserQuestionSet, Conversation, DecisionAnswer, DecisionPlace } from "../shared/types";
import { answeredInPaper } from "../shared/taskPapers";
import { chatUserQuestionSet, optionPicturesNote, userQuestionAnswerText, userQuestionAsk } from "../shared/userQuestions";
import { isWaitingReply } from "../shared/waitingMessages";
import type { TaskCommentActor, TaskNoticeWriter } from "./hubTaskComments";
import { quote } from "./memoryRows";
import { seededId } from "./seededId";
import { normalizeHandle } from "./taskMembers";
import { pauseSql, tellPaused, type PauseTold } from "./taskFocus";
import { passedPapers, type TaskPaperStore } from "./taskPapers";
import { answersOf, taskTurnEnds, type TaskAnswerNotice } from "./taskTurnEnds";
import { blockedForWait } from "./taskWaits";
import {
  TASK_BUMP_SQL, TASK_FROM, TASK_FULL_COLUMNS, TASK_SEQ_SQL, cardsJson, membersJson, moverChat, oneLine, rowCards, rowHistory, rowLive, rowMembers, withHistory,
  type StoredMember, type StoredTaskCard, type TaskRow
} from "./taskRows";

/** The server's chats, as the tasks' cards use them (HubOps). */
export interface TaskCardChats extends TaskNoticeWriter {
  changeTaskCards(conversationId: string, change: TaskCardsChange): Promise<{ seq?: number } | { refused: string }>;
  /** The server's copy of a chat; none when it has none. */
  chat(conversationId: string): Promise<Conversation | undefined>;
  /** Cards the server raised, by id, and those of them still open. */
  taskCard(cardId: string): Promise<HubCard | undefined>;
  openTaskCards(conversationId?: string): Promise<HubCard[]>;
  /** The server's papers (taskPapers). */
  readonly artifacts: { readonly store: TaskPaperStore };
}

/** What the cards need of the tasks' store (HubTasks). */
export interface TaskCardsStore {
  query<T>(sql: string): Promise<T[]>;
  run(sql: string): Promise<void>;
  row(taskId: string): Promise<TaskRow | undefined>;
  board(project: string): Promise<TaskBoard>;
  full(row: TaskRow, board: TaskBoard): Promise<TaskRecord>;
  now(): Date;
  log(event: string, payload: Record<string, unknown>): void;
  told: PauseTold;
}

type MemberActor = Extract<TaskCommentActor, { kind: "member" }>;
type Block = Extract<HubTasksRequest, { action: "block" }>;

/** The member whose work a card holds: the task's assignee, or a member doing a part of it. */
interface Held { participantId: string; handle: string; part?: StoredMember }

/** A question of a paper attached to a task (taskPapers), as a card of the task asks it. */
export interface PaperQuestion {
  key: string;
  set: ChatUserQuestionSet;
  place: DecisionPlace;
  held: Held;
  /** The member that asks it; none that is in the task's chat, the one whose work it holds. */
  asker?: { participantId: string; handle: string };
}

/** An answer to a card. `whole`: as it was given, `answer` is its line on the board.
 *  `inPaper`: given there, so the card itself still waits, and closes with these. */
interface GivenAnswer { card: StoredTaskCard; answer: string; whole: string; by: string; at: string; attached?: Attached; option?: DecisionPlace["option"]; outcome?: DecisionPlace["outcome"]; inPaper?: ChatUserQuestionAnswers }

/** An answer given in a paper. `version`: the change of locked text it let through is in that one. */
export type PaperAnswerGiven = DecisionAnswer & { version?: number };

/** A card the task's papers ask no more. `said`: what she answered in the paper itself, which told its member; none, the question is not needed. */
export interface GoneCard { card: StoredTaskCard; said?: DecisionAnswer }

const answeredLine = ({ question }: StoredTaskCard, answer: string): string => `Answered “${oneLine(question, 80)}”: ${oneLine(answer, 120)}`;

/** What a card says of the paper it asks about: a question of it, or her signature. */
function paperOf({ paper }: StoredTaskCard): Pick<ChatTaskBlock, "paper" | "signs"> {
  if (!paper?.sign) return paper ? { paper } : {};
  const { artifactId, name, sign: { requestId, version }, conversationId } = paper;
  return { signs: { artifactId, name, version, requestId, ...(conversationId ? { conversationId } : {}) } };
}

/** Why a task's open cards close when the task leaves them (their rows say it). */
export const CARD_NOT_NEEDED = "No longer needed";

/**
 * The cards that block tasks (the User, 2026-12-26; shared/taskCards.ts), as
 * the tasks keep them. A card and its task change in one transaction
 * (HubOps.changeTaskCards), so neither ever stands without the other. Every
 * call here runs in the tasks' queue (HubTasks.serialize).
 */
export class TaskCards {
  private chats?: TaskCardChats;
  /** Chats with a task that has cards: only their replies are looked at. None before the first read. */
  private holding?: Set<string>;

  constructor(private readonly store: TaskCardsStore) {}

  useChats(chats: TaskCardChats): void {
    this.chats = chats;
  }

  /** Whether a chat may have a task with cards (cheap: asked for every reply). */
  mayHold(conversationId: string): boolean {
    return this.holding?.has(conversationId) ?? true;
  }

  async load(): Promise<void> {
    const rows = await this.store.query<{ id: string }>("select distinct conversation_id as id from hub_tasks where cards_json is not null and conversation_id is not null;");
    this.holding = new Set(rows.map((row) => row.id));
  }

  /** app_tasks_block: raises cards on a task and blocks it, or takes back
   *  cards no longer needed. The same call sent again changes nothing twice. */
  async block(actor: TaskCommentActor, found: TaskRow, request: Block, key: string): Promise<TaskResult<TaskBlocked>> {
    if (actor.kind !== "member") return invalid("Only a member blocks a task with cards.");
    if (!found.conversationId || found.conversationId !== actor.conversationId) return invalid("This task is worked in another chat: only its members there block it.");
    if (!this.chats) return invalid("Your server cannot raise cards yet.");
    const board = await this.store.board(found.project);
    const chat = await this.chats.chat(found.conversationId);
    const mainId = chat?.metadata?.mainSessionParticipantId;
    const cards = rowCards(found);
    const batchId = seededId(`task-block\n${key}`);
    const raisedBefore = cards.filter((card) => card.batchId === batchId);
    if (found.lastRequest === key || raisedBefore.length) return { ok: true, value: { task: await this.store.full(found, board), raised: raisedBefore } };
    if (board.columns.find((column) => column.id === found.columnId)?.kind === "done") return invalid("The task is closed: move it to a column of open work before you block it.");
    let sets: ChatUserQuestionSet[];
    try {
      sets = (Array.isArray(request.cards) ? request.cards : []).map(taskCardFromInput);
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error));
    }
    const withdrawn = withdrawnCards(cards, request.withdraw, actor);
    if ("code" in withdrawn) return { ok: false, error: withdrawn };
    // Only taken back: whose work the cards hold is known without a name.
    const held = withdrawn.length && !sets.length && !request.member ? heldOf(found, withdrawn[0]!) : heldMember(found, actor, request.member, actor.participantId === mainId);
    if ("code" in held) return { ok: false, error: held };
    if (withdrawn.some((card) => card.toId !== held.participantId)) return invalid("One call is about one member's cards: these hold the work of others too. Take back each member's cards in a call of their own.");
    if (!sets.length && !withdrawn.length) return invalid("Name at least one card: a task is blocked only with a card that says what it waits for (cards: [{ kind, text }]).");
    // The same question asked again while its card waits is that card.
    const waiting = new Set(cards.filter((card) => card.state === "open" && !withdrawn.includes(card)).map((card) => `${card.toId}\n${card.set.questions[0]!.question}`));
    const asked = sets.flatMap((set, index) => waiting.has(`${held.participantId}\n${set.questions[0]!.question}`) ? [] : [{ set, id: seededId(`task-card\n${key}\n${index}`) }]);
    // Raised by this call before, answered and taken since: nothing to do again.
    for (const { id } of asked) if (await this.chats.taskCard(id)) return { ok: true, value: { task: await this.store.full(found, board), raised: [] } };
    const at = this.store.now().toISOString();
    const runId = held.participantId === actor.participantId && chat ? turnNow(chat, actor.participantId)?.metadata?.runId : undefined;
    const raised = asked.map(({ set, id }): StoredTaskCard => ({
      id, kind: taskCardKind(set), question: shortened(userQuestionAsk(set)), askedAt: at,
      byId: actor.participantId, by: actor.handle, toId: held.participantId, to: held.handle, state: "open", set, batchId, ...(runId ? { runId } : {})
    }));
    const next = [...cards.filter((card) => !withdrawn.includes(card)), ...raised];
    const open = openOf(next, held);
    if (next.filter((card) => card.state === "open" && !card.paper).length > TASK_OPEN_CARDS_MAX) return invalid(`A task holds at most ${TASK_OPEN_CARDS_MAX} open cards.`);
    const by = actor.by;
    const history = [
      ...withdrawn.map((card) => ({ at, by, text: `${CARD_NOT_NEEDED}: ${oneLine(card.question, 120)}` })),
      ...raised.map((card) => ({ at, by, text: `Waits for an answer: ${oneLine(card.question, 160)}` }))
    ];
    // No card waits any more: whoever asked goes on with it now; for another member it is put aside, not at work.
    const goesOn = held.participantId === actor.participantId || Boolean(chat && this.worksOn(chat, found, held, cards));
    const to = open.length ? appMoveColumn(board, "blocked") : withdrawn.length && !next.some((card) => card.toId === held.participantId && card.state === "answered")
      ? goesOn ? workColumn(board) : appMoveColumn(board, "paused") : undefined;
    const outcome = await this.write({
      found, board, cards: next, held, at, by, history, request: key, ...(to ? { to } : {}),
      raise: raised.map((card) => this.raiseOf(card, found, actor.participantId)), close: withdrawn.map((card) => ({ cardId: card.id, why: CARD_NOT_NEEDED }))
    }, actor);
    if ("refused" in outcome) return invalid(`The cards were not raised: ${outcome.refused}.`);
    this.store.log("hub.tasks.blocked-with-cards", { taskId: found.id, raised: raised.length, withdrawn: withdrawn.length, open: open.length });
    if (raised.length) await this.tellMain(outcome.row, chat, raised, board);
    return { ok: true, value: { task: await this.store.full(outcome.row, board), raised } };
  }

  /** A card's answer was taken: the task has it, and the member whose work
   *  it holds is told and started. Again after a restart: told once. */
  async answered(card: HubCard): Promise<void> {
    const approval = (card.outcome as HubCardOutcome | undefined)?.approval;
    const block = taskBlockOf(approval);
    const set = approval && chatUserQuestionSet(approval.request);
    const found = block && await this.store.row(block.taskId);
    if (!approval || !block || !set || !found) return;
    const cards = rowCards(found);
    const entry = cards.find((item) => item.id === card.cardId);
    if (!entry || entry.state !== "open") return;
    const words = approval.questionAnswers?.[set.questions[0]!.id];
    const picked = entry.paper && set.questions[0]!.options.find(({ label }) => label === words?.selected[0]);
    await this.settle(found, [{
      card: entry, answer: taskCardAnswer(set, approval.questionAnswers), whole: words?.other && !words.selected.length && !words.note && !words.attached ? words.other : userQuestionAnswerText(words),
      by: approval.answeredBy ? `@${normalizeHandle(approval.answeredBy.handle)}` : "User", at: approval.updatedAt, ...(words?.attached ? { attached: words.attached } : {}), ...(picked ? { option: { label: picked.label, ...(picked.description ? { description: picked.description } : {}) } } : {}), ...(block.paper?.outcome ? { outcome: block.paper.outcome } : {})
    }]);
  }

  /** The User answered these questions in their papers, with messages of hers:
   *  the cards close, and their member goes on with the answers, once for all given together. */
  async answeredInPapers(found: TaskRow, given: ReadonlyArray<{ card: StoredTaskCard; answer: PaperAnswerGiven }>): Promise<TaskRow> {
    const chat = await this.chats?.chat(found.conversationId!);
    const sent = new Map<string, { told?: string; answers: GivenAnswer[] }>();
    for (const { card, answer } of given) {
      const message = chat?.messages.find(({ id }) => id === answer.messageId);
      // Sent to this very member, her message brings it the answers itself.
      const told = message && chatMessageAddressees(message).includes(card.toId) ? message.id : undefined;
      const whole = answerText(answer);
      const key = `${card.toId}\n${told ?? ""}`;
      const group = sent.get(key) ?? { ...(told ? { told } : {}), answers: [] };
      group.answers.push({
        card, answer: shortened(whole), whole, by: "User", at: answer.at, inPaper: answeredInPaper(card.set, answer),
        ...(answer.option === undefined ? {} : { option: { label: answer.option } }), ...(answer.version === undefined ? {} : { outcome: { version: answer.version } })
      });
      sent.set(key, group);
    }
    let row = found;
    // What a notice says still waits leaves out what her own messages brought.
    for (const { told, answers } of [...sent.values()].sort((left, right) => Number(Boolean(right.told)) - Number(Boolean(left.told)))) row = await this.settle(row, answers, told) ?? row;
    return row;
  }

  /** The task has the answers to these cards of one member, and it goes on with them.
   *  `told`: the User's message that brings them to it; without one the server writes it. */
  private async settle(found: TaskRow, given: readonly GivenAnswer[], told?: string): Promise<TaskRow | undefined> {
    const last = given.at(-1)!.card;
    const cards = rowCards(found);
    const chat = await this.chats?.chat(found.conversationId!);
    const board = await this.store.board(found.project);
    const held = heldOf(found, last);
    const failure = last.kind === "failure";
    // Continue after a failure says again what was answered and maybe not read.
    const untaken = failure ? cards.filter((item) => item.id !== last.id && item.toId === last.toId && item.state === "answered") : [];
    const earlier = [...(last.earlier ?? []), ...untaken.map(answeredOf)];
    const noticeId = told ?? answerNoticeId(last.id);
    const settled = given.map(({ card, answer, whole, by, at, attached, option, outcome }): StoredTaskCard => ({
      ...card, state: "answered", answer, ...(whole !== answer ? { answerWhole: whole } : {}), answeredBy: by, answeredAt: at, noticeId, ...(attached ? { attached } : {}),
      ...(card.paper && option ? { paper: { ...card.paper, option, ...(outcome ? { outcome } : {}) } } : {}), ...(card === last && earlier.length ? { earlier } : {})
    }));
    const answered = new Map(settled.map((card) => [card.id, card]));
    // At work on it now, the member takes the answers into that turn (or right after it).
    const onIt = Boolean(chat && this.worksOn(chat, found, held, [...cards, ...settled]));
    const rest = cards.filter((item) => !answered.has(item.id) && !untaken.includes(item));
    const open = openOf(rest, held);
    const toWork = onIt && !open.length;
    const next = toWork ? rest.filter((item) => item.toId !== last.toId) : onIt ? rest : cards.filter((item) => !untaken.includes(item)).map((item) => answered.get(item.id) ?? item);
    // A permission it asks for in that turn holds the task still, as any wait of a turn does (taskWaits).
    const waits = toWork && (held.part ? held.part.live : rowLive(found))?.state === "waiting";
    const work = toWork && !waits ? workColumn(board) : undefined;
    const close = given.flatMap(({ card, inPaper }) => (inPaper ? [{ cardId: card.id, answers: inPaper }] : []));
    const outcome = await this.write({
      found, board, cards: next, held, at: this.store.now().toISOString(), by: TASK_APP_ACTOR, ...(waits ? { waits } : {}),
      history: given.map(({ card, answer, by, at }) => ({ at, by, text: failure ? `Continue pressed` : answeredLine(card, answer) })),
      request: `task-answer:${last.id}`, ...(work ? { to: work } : {}), ...(close.length ? { close } : {})
    });
    if ("refused" in outcome) return undefined;
    if (told) return outcome.row;
    await this.tellAnswers(outcome.row, board, settled, open);
    return this.store.row(found.id);
  }

  /** The questions of the task's papers that wait now (`raised`), and the
   *  cards of those that do not any more: the task is blocked with the first,
   *  and leaves Blocked with the last of the others, as app_tasks_block does it. */
  async paperCards(found: TaskRow, chat: Conversation, raised: readonly PaperQuestion[], gone: readonly GoneCard[]): Promise<void> {
    const holders = new Map([...gone.map(({ card }) => heldOf(found, card)), ...raised.map(({ held }) => held)].map((held) => [held.participantId, held]));
    let row = found;
    for (const held of holders.values()) {
      const [asks, leaves] = [raised.filter((question) => question.held.participantId === held.participantId), gone.filter(({ card }) => card.toId === held.participantId)];
      const board = await this.store.board(row.project);
      const [cards, at, batchId] = [rowCards(row), this.store.now().toISOString(), randomUUID()];
      const runId = turnNow(chat, held.participantId)?.metadata?.runId;
      const asked = asks.map(({ key, set, place, asker }): StoredTaskCard => ({
        id: randomUUID(), kind: "question", question: shortened(userQuestionAsk(set)), askedAt: at, byId: (asker ?? held).participantId, by: normalizeHandle((asker ?? held).handle),
        toId: held.participantId, to: normalizeHandle(held.handle), state: "open", set, batchId, key, paper: place, ...(runId && asker?.participantId === held.participantId ? { runId } : {})
      }));
      // An answer the User took back before its member read it is asked again, not kept beside the question.
      const kept = cards.filter((card) => !leaves.some((left) => left.card.id === card.id) && !asked.some(({ key, paper }) => card.state === "answered" && card.key === key && card.paper?.artifactId === paper!.artifactId));
      const next = [...kept, ...asked];
      const stands = board.columns.find((column) => column.id === (held.part ? held.part.column : row.columnId))?.kind;
      const free = stands === "blocked" && !next.some((card) => card.toId === held.participantId);
      const to = openOf(next, held).length ? appMoveColumn(board, "blocked") : free ? this.worksOn(chat, row, held, cards) ? workColumn(board) : appMoveColumn(board, "paused") : undefined;
      const [first] = asked;
      const outcome = await this.write({
        found: row, board, cards: next, held, at, by: first ? `@${first.by}` : TASK_APP_ACTOR,
        history: [
          ...leaves.map(({ card, said }) => (said ? { at: said.at, by: "User", text: answeredLine(card, answerText(said)) } : { at, by: TASK_APP_ACTOR, text: `${CARD_NOT_NEEDED}: ${oneLine(card.question, 120)}` })),
          ...asked.map((card) => ({ at, by: `@${card.by}`, text: `Waits for an answer: ${oneLine(card.question, 160)}` }))
        ],
        // The change it follows stays the task's last: sent again, that one is known by it (HubTasks.update).
        request: row.lastRequest ?? `task-papers:${batchId}`, ...(to ? { to } : {}),
        raise: asked.map((card) => this.raiseOf(card, row, card.byId)), close: leaves.map(({ card, said }) => ({ cardId: card.id, ...(said ? { answers: answeredInPaper(card.set, said) } : { why: CARD_NOT_NEEDED }) }))
      }, first && { kind: "member", conversationId: row.conversationId!, participantId: first.byId });
      if ("refused" in outcome) {
        this.store.log("hub.tasks.paper-cards-refused", { taskId: row.id, reason: outcome.refused });
        continue;
      }
      this.store.log("hub.tasks.paper-cards", { taskId: row.id, raised: asked.length, withdrawn: leaves.length });
      row = outcome.row;
    }
  }

  /** The message that brings answers given together to their member, which
   *  starts it. One that cannot reach it becomes a card saying why, with Continue. */
  private async tellAnswers(row: TaskRow, board: TaskBoard, answered: readonly StoredTaskCard[], open: readonly StoredTaskCard[]): Promise<void> {
    const last = answered.at(-1)!;
    const earlier = [...(last.earlier ?? []), ...answered.slice(0, -1).map(answeredOf)];
    const notice: TaskAnswerNotice = {
      kind: "answer", ...taskFields(row, board), participantId: last.toId, cardId: last.id, ...(answered.length > 1 ? { cardIds: answered.map((card) => card.id) } : {}),
      ...(last.runId ? { runId: last.runId } : {}), cardKind: last.kind, answered: answeredOf(last), ...(earlier.length ? { earlier } : {}), waiting: open.map((item) => item.question)
    };
    const refused = await this.tell(row.conversationId!, last.noticeId!, notice);
    if (!refused) return;
    this.store.log("hub.tasks.answer-not-delivered", { taskId: row.id, reason: refused });
    const fresh = await this.store.row(row.id);
    if (fresh) await this.failed(fresh, { participantId: last.toId, note: `Did not start: ${refused}`, answer: notice });
  }

  /** The chat's main session hears of members' cards, once for those raised together. */
  private async tellMain(row: TaskRow, chat: Conversation | undefined, raised: readonly StoredTaskCard[], board: TaskBoard): Promise<void> {
    const mainId = chat?.metadata?.mainSessionParticipantId;
    // A paper's question is the User's alone.
    const theirs = raised.filter((card) => card.kind !== "failure" && card.byId !== mainId && !card.paper);
    if (!mainId || !theirs.length) return;
    const refused = await this.tell(row.conversationId!, seededId(`task-cards\n${theirs[0]!.batchId}`), {
      kind: "cards", ...taskFields(row, board), participantId: mainId, member: `@${theirs[0]!.by}`,
      cards: theirs.map(({ id, kind, set: { questions } }) => {
        const pictures = optionPicturesNote(questions);
        return { id, kind, question: questions[0]!.question, options: questions[0]!.options.map((option) => option.label), ...(pictures ? { pictures } : {}) };
      })
    }, [theirs[0]!.byId]);
    if (refused) this.store.log("hub.tasks.cards-main-not-told", { taskId: row.id, reason: refused });
  }

  /** Writes a notice with the turn that starts its member; why not, if it could not be.
   *  `from`: the members it comes from (ChatMessageMetadata.fromMemberIds). */
  private async tell(conversationId: string, id: string, notice: TaskCardNotice, from?: string[]): Promise<string | undefined> {
    const message: ChatMessage = {
      id, role: "system", content: taskCardNoticeText(notice), createdAt: this.store.now().toISOString(), status: "done",
      metadata: { taskNotice: notice, askedParticipantIds: [notice.participantId], hiddenFromTimeline: true, ...(from ? { fromMemberIds: from } : {}),
        ...(notice.kind === "answer" ? attachedTogether([notice.answered, ...notice.earlier ?? []].map(({ attached }) => attached)) : undefined) }
    };
    const outcome = await this.chats!.writeServerNotice(conversationId, message, notice.participantId)
      .catch((error: unknown) => ({ refused: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200) }));
    return "refused" in outcome && outcome.refused !== NOTICE_EXISTS && outcome.refused !== NOTICE_REMOVED ? outcome.refused : undefined;
  }

  /** A member's turn began (`reply`): on a task whose cards are all answered,
   *  the task is back at work; the app's failure card closes, as its member
   *  went on. */
  async started(conversation: Conversation, reply: ChatMessage): Promise<void> {
    const participantId = reply.participantId;
    if (!participantId || !this.chats) return;
    const tasks = new RequestIndex(conversation.messages).ofReply(reply);
    const sources = new Set(turnSourceIds(reply));
    const source = conversation.messages.find((message) => message.id === reply.metadata?.sourceMessageId);
    const byUser = !tasks.length && (source?.role === "user" || Boolean(source?.metadata?.goesOnAfterRestart));
    for (const found of await this.rowsOf(conversation.id)) {
      const cards = rowCards(found);
      const mine = cards.filter((card) => card.toId === participantId);
      if (!mine.length) continue;
      const held = heldOf(found, mine[0]!);
      const onTask = tasks.includes(found.id) || mine.some((card) => (card.runId && card.runId === reply.metadata?.runId) || (card.noticeId && sources.has(card.noticeId)));
      // The User wrote to it after a failure, or has it go on after a restart of the app: it goes on with what it was at, unless it is at another task now.
      const goesOn = byUser && mine.every((card) => card.kind === "failure" || card.state === "answered") && !await this.atWorkElsewhere(found, participantId);
      if (!onTask && !goesOn) continue;
      const failures = mine.filter((card) => card.kind === "failure" && card.state === "open");
      const open = mine.filter((card) => card.state === "open" && !failures.includes(card));
      const next = cards.filter((card) => card.toId !== participantId || open.includes(card) || (open.length > 0 && card.state === "answered" && !sources.has(card.noticeId!)));
      if (next.length === cards.length) continue;
      const board = await this.store.board(found.project);
      const work = open.length ? undefined : workColumn(board);
      const at = this.store.now().toISOString();
      await this.write({
        found, board, cards: next, held, at, by: TASK_APP_ACTOR, history: [], request: `task-started:${reply.id}:${found.id}`, ...(work ? { to: work } : {}),
        close: failures.map((card) => ({ cardId: card.id }))
      });
    }
  }

  /** A message of hers that brought answers left the chat, for her next one
   *  brings them too (paperStatus.ts isSaidAgain): the turn that one starts takes them. */
  async broughtAgain(conversation: Conversation, messageId: string): Promise<void> {
    const sent = sentAnswers(conversation.messages);
    for (const found of await this.rowsOf(conversation.id)) {
      const cards = rowCards(found);
      const next = cards.map((card) => {
        const now = card.noticeId === messageId && card.paper ? sent.find(({ place }) => decisionKey(place) === decisionKey(card.paper!)) : undefined;
        return now ? { ...card, noticeId: now.messageId } : card;
      });
      const moved = next.find((card, index) => card !== cards[index]);
      if (moved) await this.write({
        found, board: await this.store.board(found.project), cards: next, held: heldOf(found, moved), at: this.store.now().toISOString(), by: TASK_APP_ACTOR, history: [], request: `task-answer-again:${messageId}`
      });
    }
  }

  /** A member's turn began as text it asked to change was unlocked
   *  (paperNotices): that question's card closed without an answer, and the
   *  app put the task with the paper aside. It is at work again. */
  async startedByPaper(conversation: Conversation, reply: ChatMessage, artifactId: string): Promise<void> {
    const ofTurn = new RequestIndex(conversation.messages).ofReply(reply);
    const aside: Array<{ found: TaskRow; board: TaskBoard; held: Held }> = [];
    for (const found of await this.store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM}
      where t.conversation_id = ${quote(conversation.id)} and instr(t.papers_json, ${quote(`"artifactId":${JSON.stringify(artifactId)}`)}) > 0;`)) {
      const part = rowMembers(found).find((member) => member.participantId === reply.participantId);
      if (!part && found.assigneeId !== reply.participantId) continue;
      const board = await this.store.board(found.project);
      const stands = board.columns.find(({ id }) => id === (part ? part.column : found.columnId))?.kind;
      const waits = rowCards(found).some((card) => card.toId === reply.participantId && card.state === "open");
      if (stands !== "paused" || waits || (!part && found.movedBy !== TASK_APP_ACTOR)) continue;
      aside.push({ found, board, held: { participantId: reply.participantId!, handle: part?.handle ?? found.assigneeHandle ?? "", ...(part ? { part } : {}) } });
    }
    const one = aside.find(({ found }) => ofTurn.includes(found.id)) ?? aside[0];
    const work = one && workColumn(one.board);
    if (!work) return;
    await this.write({ ...one, cards: rowCards(one.found), at: this.store.now().toISOString(), by: TASK_APP_ACTOR, history: [], request: `task-started:${reply.id}:${one.found.id}`, to: work });
  }

  /** A member's turn on its task failed, or its answer could not start it:
   *  the task (or its part) is blocked, with a card that says why and
   *  Continue. */
  async failed(found: TaskRow, end: { participantId: string; note: string; answer?: TaskAnswerNotice }): Promise<TaskRow | undefined> {
    const board = await this.store.board(found.project);
    const part = found.assigneeId === end.participantId ? undefined : rowMembers(found).find((member) => member.participantId === end.participantId);
    if (!this.chats || !found.conversationId || (!part && found.assigneeId !== end.participantId)) return undefined;
    const held: Held = { participantId: end.participantId, handle: part?.handle ?? found.assigneeHandle ?? "", ...(part ? { part } : {}) };
    const cards = rowCards(found);
    const earlierCard = cards.find((card) => card.kind === "failure" && card.state === "open" && card.toId === held.participantId);
    const at = this.store.now().toISOString();
    const set = taskFailureCard(held.handle, end.note);
    // The answers of the turn that failed go again with Continue.
    const earlier = [...(earlierCard?.earlier ?? []), ...(end.answer ? answersOf(end.answer) : [])];
    const sentAgain = new Set(end.answer ? end.answer.cardIds ?? [end.answer.cardId] : []);
    const card: StoredTaskCard = {
      id: randomUUID(), kind: "failure", question: shortened(set.questions[0]!.question), askedAt: at, byId: held.participantId, by: held.handle,
      toId: held.participantId, to: held.handle, state: "open", set, batchId: randomUUID(), ...(earlier.length ? { earlier } : {})
    };
    const blocked = appMoveColumn(board, "blocked");
    const outcome = await this.write({
      found, board, cards: [...cards.filter((item) => item !== earlierCard && !sentAgain.has(item.id) && !(item.kind === "failure" && item.state === "answered" && item.toId === held.participantId)), card],
      held, at, by: TASK_APP_ACTOR, note: end.note,
      history: [{ at, by: TASK_APP_ACTOR, text: blocked ? `${end.note}: ${part ? `@${part.handle}'s part moved` : "moved"} to ${blocked.name}` : `${end.note} (the board has no Blocked column)` }],
      request: `task-failed:${card.id}`, ...(blocked ? { to: blocked } : {}), raise: [this.raiseOf(card, found, held.participantId)],
      ...(earlierCard ? { close: [{ cardId: earlierCard.id }] } : {})
    });
    if ("refused" in outcome) {
      this.store.log("hub.tasks.failure-card-refused", { taskId: found.id, reason: outcome.refused });
      return undefined;
    }
    return outcome.row;
  }

  /** Closes cards whose task no longer has them (the User moved it, it was
   *  given to another, its chat was archived): the task's own change was
   *  written before. */
  async close(conversationId: string | null, cards: readonly StoredTaskCard[], why: string): Promise<void> {
    if (!cards.length || !conversationId || !this.chats) return;
    await this.chats.changeTaskCards(conversationId, { close: cards.map((card) => ({ cardId: card.id, ...(card.kind === "failure" ? {} : { why }) })) })
      .catch((error: unknown) => this.store.log("hub.tasks.cards-close-error", { message: error instanceof Error ? error.message : String(error) }));
  }

  /**
   * Once at the server's start, and after tasks or a chat came from another
   * server (that chat's only): what a stop between two writes left undone. A card open with no task of
   * its own closes; a task's card the chat has not is raised again; an answer
   * its member was not told of is told; the main session hears of cards it
   * was not told of.
   */
  async reconcile(conversationId?: string): Promise<void> {
    await this.load();
    if (!this.chats) return;
    const rows = conversationId ? await this.rowsOf(conversationId) : await this.store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where t.cards_json is not null;`);
    const known = new Set(rows.flatMap((row) => rowCards(row).filter((card) => card.state === "open").map((card) => card.id)));
    for (const card of await this.chats.openTaskCards(conversationId)) {
      if (!known.has(card.cardId)) await this.chats.changeTaskCards(card.conversationId, { close: [{ cardId: card.cardId, why: CARD_NOT_NEEDED }] });
    }
    for (const one of rows) {
      if (!one.conversationId) continue;
      const chat = await this.chats.chat(one.conversationId);
      const row = await this.takenSince(one, chat);
      if (!row?.conversationId) continue;
      const board = await this.store.board(row.project);
      const missing: StoredTaskCard[] = [];
      const answered = rowCards(row).filter((card) => card.state === "answered");
      for (const noticeId of new Set(answered.map((card) => card.noticeId))) {
        const together = answered.filter((card) => card.noticeId === noticeId);
        const last = together.find((card) => answerNoticeId(card.id) === noticeId) ?? together.find((card) => !card.paper);
        // None: her own message to the member brought these answers (answeredInPapers).
        if (last) await this.tellAnswers(row, board, [...together.filter((card) => card !== last), last], openOf(rowCards(row), last));
      }
      for (const card of rowCards(row)) {
        if (card.state === "answered") continue;
        const held = await this.chats.taskCard(card.id);
        if (!held) missing.push(card);
        else if (held.state === "settled") await this.answered(held);
      }
      if (missing.length) await this.chats.changeTaskCards(row.conversationId, { raise: missing.map((card) => ({ ...this.raiseOf(card, row, card.byId), raisedAt: card.askedAt })) });
      for (const batchId of new Set(rowCards(row).filter((card) => card.state === "open").map((card) => card.batchId))) {
        await this.tellMain(row, chat, rowCards(row).filter((card) => card.batchId === batchId), board);
      }
    }
  }

  /** The task once the turns its answered cards started are counted, those
   *  that began, or failed, while a stop kept the server from it. */
  private async takenSince(row: TaskRow, chat: Conversation | undefined): Promise<TaskRow | undefined> {
    const told = new Set(rowCards(row).flatMap((card) => card.state === "answered" && card.noticeId ? [card.noticeId] : []));
    const taken = told.size && chat ? chat.messages.filter((message) => isTurnReply(message) && turnSourceIds(message).some((id) => told.has(id))) : [];
    for (const reply of taken) {
      if (reply.status !== "error") await this.started(chat!, reply);
      else for (const end of taskTurnEnds({ ...reply, status: "pending" }, reply, chat!.messages)) {
        const now = end.taskId === row.id && end.to === "blocked" ? await this.store.row(row.id) : undefined;
        if (now) await this.failed(now, end);
      }
    }
    return taken.length ? this.store.row(row.id) : row;
  }

  /**
   * A device whose members have app_tasks_block says so (announceTaskCards):
   * the main session of each of its chats not archived is given that chat's
   * tasks that stand blocked without a card, from before cards, to raise one
   * or move the task (the User, 2026-12-26). One chat per call, and once per
   * device: a task the User blocks by hand later is hers, without a card.
   */
  async askForCards(deviceId: string, runsHere: (chat: Conversation, participantId: string) => Promise<boolean>): Promise<TaskCardsAsked> {
    const done = `cards-asked:${deviceId}`;
    if (!this.chats || await this.noted(done)) return { asked: 0, left: 0 };
    const rows = await this.store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where t.conversation_id is not null and t.cards_json is null;`);
    const byChat = new Map<string, TaskRow[]>();
    for (const row of rows) {
      // Held by the app for a card its member's turn waits on now (taskWaits): it has that card.
      if (row.movedBy === TASK_APP_ACTOR && row.columnNote === TASK_WAITS_NOTE) continue;
      const board = await this.store.board(row.project);
      if (board.columns.find((column) => column.id === row.columnId)?.kind === "blocked") byChat.set(row.conversationId!, [...(byChat.get(row.conversationId!) ?? []), row]);
    }
    const toAsk: Array<{ chat: Conversation; mainId: string; tasks: TaskRow[] }> = [];
    for (const [conversationId, tasks] of byChat) {
      if (await this.noted(`cards-asked:${conversationId}`)) continue;
      const chat = await this.chats.chat(conversationId);
      const mainId = chat?.metadata?.mainSessionParticipantId;
      if (chat && mainId && chat.metadata.archived !== true && await runsHere(chat, mainId)) toAsk.push({ chat, mainId, tasks });
    }
    const next = toAsk[0];
    if (next) {
      const refused = await this.tell(next.chat.id, seededId(`tasks-without-cards\n${next.chat.id}`), {
        kind: "no-cards", ...taskFields(next.tasks[0]!, await this.store.board(next.tasks[0]!.project)), participantId: next.mainId,
        tasks: next.tasks.map((task) => ({ id: task.id, title: task.title, ...(task.columnNote ? { why: task.columnNote } : {}) }))
      });
      if (refused) this.store.log("hub.tasks.without-cards-not-told", { conversationId: next.chat.id, reason: refused });
      await this.note(`cards-asked:${next.chat.id}`);
    }
    if (toAsk.length <= 1) await this.note(done);
    return { asked: next ? 1 : 0, left: Math.max(0, toAsk.length - 1) };
  }

  private async noted(key: string): Promise<boolean> {
    return (await this.store.query<{ key: string }>(`select key from hub_task_counter where key = ${quote(key)};`)).length > 0;
  }

  private note(key: string): Promise<unknown> {
    return this.store.run(`insert or ignore into hub_task_counter(key, value) values (${quote(key)}, 1);`);
  }

  /** This chat's tasks that have cards. */
  rowsOf(conversationId: string): Promise<TaskRow[]> {
    return this.store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where t.conversation_id = ${quote(conversationId)} and t.cards_json is not null;`);
  }

  /** Whether the member's turn running now is on the task. */
  private worksOn(chat: Conversation, task: TaskRow, held: Held, cards: readonly StoredTaskCard[]): boolean {
    const turn = turnNow(chat, held.participantId);
    if (!turn) return false;
    const sources = turnSourceIds(turn);
    return cards.some((card) => card.toId === held.participantId && ((card.runId && card.runId === turn.metadata?.runId) || (card.noticeId && sources.includes(card.noticeId)))) || new RequestIndex(chat.messages).ofReply(turn).includes(task.id);
  }

  private async atWorkElsewhere(task: TaskRow, participantId: string): Promise<boolean> {
    const work = workColumn(await this.store.board(task.project));
    if (!work) return false;
    const rows = await this.store.query<{ id: string }>(`select id from hub_tasks where project = ${quote(task.project)} and id <> ${quote(task.id)}
      and assignee_id = ${quote(participantId)} and column_id = ${quote(work.id)} limit 1;`);
    return rows.length > 0;
  }

  private raiseOf(card: StoredTaskCard, task: TaskRow, participantId: string): TaskCardRaise {
    return {
      cardId: card.id, participantId, set: card.set,
      block: { taskId: task.id, title: task.title, participantId: card.toId, handle: card.to, batchId: card.batchId, ...(card.runId ? { runId: card.runId } : {}), ...(card.kind === "failure" ? { failure: true as const } : {}), ...paperOf(card) }
    };
  }

  /** Writes the task's cards and where it (or the held member's part) goes,
   *  with the chat's cards, as one change; then those that a move concerns
   *  are told. */
  private async write(change: CardsWrite, actor?: Pick<MemberActor, "kind" | "conversationId" | "participantId">): Promise<{ row: TaskRow } | { refused: string }> {
    const { found, board, at, by, held, request } = change;
    const note = change.waits ? TASK_WAITS_NOTE : change.note ?? questionNote(change.cards, held);
    const members = rowMembers(found);
    const part = held.part && members.find((member) => member.participantId === held.participantId);
    const work = workColumn(board);
    const row: TaskRow = { ...found, cardsJson: cardsJson(change.cards) };
    const history = [...change.history];
    let moved = false;
    if (part) {
      const { note: _note, waits: _waits, ...rest } = part;
      const column = change.to?.id ?? part.column;
      const blocked = board.columns.find((entry) => entry.id === column)?.kind === "blocked";
      row.membersJson = membersJson(members.map((member) => member === part ? { ...rest, column, ...(change.waits ? { waits: true } : blocked && note ? { note } : {}) } : member));
      if (change.to && change.to.id !== part.column && !history.some((entry) => entry.text.includes(` to ${change.to!.name}`))) history.push({ at, by, text: `@${part.handle}'s part: ${change.to.name}` });
      // Work on a part is work on the task (taskMembers.partMoved).
      if (change.to && change.to.id === work?.id && row.columnId !== work.id) moved = true;
    } else if (change.to && change.to.id !== found.columnId) {
      moved = true;
      if (!history.some((entry) => entry.text.includes(` to ${change.to!.name}`))) history.push({ at, by, text: `Moved to ${change.to.name}` });
    }
    if (moved) row.columnId = change.to!.id;
    const standsBlocked = board.columns.find((column) => column.id === row.columnId)?.kind === "blocked";
    // Blocked by a card, the card's question is its reason (for a program from before cards); a split task's own column keeps its own.
    const columnNote = part ? (moved ? null : found.columnNote ?? null) : standsBlocked ? note : moved ? null : found.columnNote ?? null;
    const pause = await pauseSql(this.store, found, row, board, at, request);
    // A hold for a turn's own answer that a card takes over is a move there for its followers (HubTasks.update does the same with a reason).
    const claimed = !moved && !part && standsBlocked && Boolean(change.raise?.length) && blockedForWait(found);
    const owned = moved || claimed || (!part && standsBlocked && columnNote !== (found.columnNote ?? null) && (Boolean(change.raise?.length) || change.waits === true));
    const sql = `${TASK_BUMP_SQL} update hub_tasks set cards_json = ${nullable(row.cardsJson)}, members_json = ${nullable(row.membersJson)},
      column_note = ${nullable(columnNote)}, column_note_at = ${columnNote ? (columnNote === found.columnNote ? "column_note_at" : quote(at)) : "null"},
      ${moved ? `column_id = ${quote(row.columnId)}, column_at = ${quote(at)}, live_json = case when json_extract(live_json, '$.state') = 'background-stopped' then null else live_json end,` : ""}
      ${moved || claimed ? `column_seq = ${TASK_SEQ_SQL},` : ""} ${owned ? `moved_by = ${quote(by)}, moved_in = ${nullable(moverChat(actor))},` : ""}
      history_json = ${quote(JSON.stringify(withHistory(rowHistory(found), history)))}, version = version + 1, updated_at = ${quote(at)}, updated_by = ${quote(by)},
      last_request = ${quote(request)}, change_seq = ${TASK_SEQ_SQL} where id = ${quote(found.id)} and version = ${Number(found.version)};
      ${moved || claimed ? `insert or replace into hub_task_move_tells(task_id, version, request, told) select id, version, last_request, 0 from hub_tasks
        where id = ${quote(found.id)} and last_request = ${quote(request)};` : ""} ${pause.sql}`;
    if (!this.chats || !found.conversationId) return { refused: "the task has no chat" };
    const outcome = await this.chats.changeTaskCards(found.conversationId, { ...(change.raise ? { raise: change.raise } : {}), ...(change.close ? { close: change.close } : {}), alsoSql: sql });
    if ("refused" in outcome) return outcome;
    if (change.cards.length) this.holding?.add(found.conversationId);
    const after = await this.store.row(found.id);
    if (!after) return { refused: "the task was deleted meanwhile" };
    const causedBy = actor ? { conversationId: actor.conversationId, participantId: actor.participantId } : undefined;
    await tellPaused(this.store, found.id, actor ?? { kind: "app" }, request, this.store.told);
    if (moved || claimed) await this.store.told(after, causedBy);
    return { row: after };
  }
}

interface CardsWrite {
  found: TaskRow;
  board: TaskBoard;
  cards: StoredTaskCard[];
  held: Held;
  at: string;
  by: string;
  history: TaskHistoryEntry[];
  /** What the change is written as (last_request), one per change. */
  request: string;
  to?: TaskColumn;
  /** Why it stands there, when its card's question does not say it. */
  note?: string;
  /** No card holds it any more, but its member's turn waits for an answer of its own (taskWaits). */
  waits?: boolean;
  raise?: TaskCardRaise[];
  close?: TaskCardsChange["close"];
}

/**
 * A change of a task by the board (HubTasks.update) and the cards that block
 * it: a member never moves it, or its part, out of Blocked while a question
 * waits; the User's move, or giving the task to another, closes its cards,
 * and a task given away while blocked goes back to the backlog. Changes `row`;
 * the cards to close once it is written, or why the change is refused.
 */
export function cardsAfterChange(found: TaskRow, row: TaskRow, actor: TaskCommentActor, board: TaskBoard): { close: StoredTaskCard[]; note?: string } | TaskError {
  const cards = rowCards(found);
  if (!cards.length) return { close: [] };
  const kind = (column: string) => board.columns.find((entry) => entry.id === column)?.kind;
  const members = rowMembers(row);
  const stays = (card: StoredTaskCard) => row.conversationId === found.conversationId && (card.toId === row.assigneeId || members.some((member) => member.participantId === card.toId));
  const before = new Map(rowMembers(found).map((member) => [member.participantId, member.column]));
  const left = (card: StoredTaskCard): boolean => {
    const part = members.find((member) => member.participantId === card.toId);
    const was = part ? before.get(card.toId) ?? found.columnId : found.columnId;
    const now = part ? part.column : row.columnId;
    return (now !== was && kind(was) === "blocked" && kind(now) !== "blocked") || (row.columnId !== found.columnId && (kind(row.columnId) === "done" || (actor.kind === "owner" && kind(found.columnId) === "blocked" && kind(row.columnId) !== "blocked")));
  };
  const gone = cards.filter((card) => !stays(card) || left(card));
  if (!gone.length) return { close: [] };
  const waiting = gone.filter((card) => stays(card) && card.state === "open" && card.kind !== "failure");
  if (actor.kind === "member" && waiting.length) {
    return {
      code: "invalid_request",
      message: `The task waits for an answer, so it stays blocked: ${waiting.map((card) => `"${card.question}" (card ${card.id})`).join("; ")}. ` +
        "It goes back to work by itself once these are answered. A card that is no longer needed is taken back with app_tasks_block (withdraw)." +
        (waiting.some((card) => card.paper) ? ` ${PAPER_CARD_NOTE}` : "")
    };
  }
  const kept = cards.filter((card) => !gone.includes(card));
  row.cardsJson = cardsJson(kept);
  const close = gone.filter((card) => card.state === "open");
  // The User moved it on without its papers' answers: they block it no more. Given to another, it asks them again.
  row.papersJson = passedPapers(row, close.filter(stays));
  if (kept.length || row.columnId !== found.columnId || kind(row.columnId) !== "blocked") return { close };
  const backlog = appMoveColumn(board, "backlog");
  if (!backlog) return { close };
  row.columnId = backlog.id;
  row.columnNote = null;
  return { close, note: `Moved to ${backlog.name}` };
}

/** How a question of a paper is taken back. */
const PAPER_CARD_NOTE = "A question of a paper goes away once the paper asks it no more (app_paper_revise), or once the paper is taken off the task (app_tasks_update, removePapers).";

/** A member with app_tasks_block never moves a task into Blocked by a plain
 *  move: a task is blocked with the card that says what it waits for. */
export function needsCard(change: { blocksWithCards?: unknown }, column: TaskColumn, actor: TaskCommentActor, already: boolean): string | undefined {
  return actor.kind === "member" && change.blocksWithCards === true && column.kind === "blocked" && !already
    ? `${column.name} is for a task that waits for an answer, and it goes there with app_tasks_block (taskId, cards), which puts the question on a card. ` +
      "Work that waits for another member stays in the working column; for a check or a delivery use the project's own column for it."
    : undefined;
}

/** The turn a member runs now: its reply being written, not one waiting its turn. */
export function turnNow(chat: Pick<Conversation, "messages">, participantId: string): ChatMessage | undefined {
  return chat.messages.find((message) => message.participantId === participantId && isTurnReply(message) && message.status === "pending");
}

/** A member's reply whose turn began (running, or done since). */
export function isTurnReply(message: ChatMessage): boolean {
  return message.role === "participant" && !isWaitingReply(message) && message.metadata?.serverPlaceholder !== true && Boolean(message.metadata?.runId);
}

function openOf(cards: readonly StoredTaskCard[], held: { participantId?: string; toId?: string }): StoredTaskCard[] {
  const id = held.participantId ?? held.toId;
  return cards.filter((card) => card.state === "open" && card.toId === id);
}

function questionNote(cards: readonly StoredTaskCard[], held: Held): string | null {
  const first = openOf(cards, held).find((card) => card.kind !== "failure") ?? openOf(cards, held)[0] ?? cards.find((card) => card.toId === held.participantId);
  return first ? oneLine(first.question, TASK_BLOCKED_REASON_MAX_CHARS) : null;
}

function answeredOf(card: StoredTaskCard): TaskCardAnswered {
  return { question: card.set.questions[0]?.question ?? card.question, answer: card.answerWhole ?? card.answer ?? "", askedAt: card.askedAt, by: card.answeredBy ?? "User", ...(card.attached ? { attached: card.attached } : {}), ...(card.paper ? { paper: card.paper } : {}) };
}

/** The message that brings a card's answer to its member. */
const answerNoticeId = (cardId: string): string => seededId(`task-answer\n${cardId}`);

function heldOf(task: TaskRow, card: StoredTaskCard): Held {
  const part = task.assigneeId === card.toId ? undefined : rowMembers(task).find((member) => member.participantId === card.toId);
  return { participantId: card.toId, handle: card.to, ...(part ? { part } : {}) };
}

/** Whose work a block holds: the member's own task or part, or, blocked by
 *  the main session, its assignee's (a split task's member by name). */
function heldMember(task: TaskRow, actor: MemberActor, named: unknown, isMain: boolean): Held | TaskError {
  const bad = (message: string): TaskError => ({ code: "invalid_request", message });
  const parts = rowMembers(task);
  const partOf = (part: StoredMember): Held => ({ participantId: part.participantId, handle: part.handle, part });
  if (typeof named === "string" && named.trim()) {
    const handle = normalizeHandle(named);
    const part = parts.find((member) => normalizeHandle(member.handle) === handle);
    if (!isMain && handle !== actor.handle) return bad("Only the chat's main session blocks another member's work.");
    if (part) return partOf(part);
    if (normalizeHandle(task.assigneeHandle ?? "") !== handle) return bad(`@${handle} does not work on this task.`);
  }
  const own = parts.find((member) => member.participantId === actor.participantId);
  if (own && !named) return partOf(own);
  if (!task.assigneeId) return bad("The task has no assignee, so nobody would get the answer: assign it first (app_tasks_update, assignee).");
  if (task.assigneeId !== actor.participantId && !isMain) return bad("Only the task's assignee, a member doing a part of it or the chat's main session blocks it.");
  return { participantId: task.assigneeId, handle: normalizeHandle(task.assigneeHandle ?? "") };
}

/** The open cards a withdraw names: the member's own, or those that hold its work. */
function withdrawnCards(cards: readonly StoredTaskCard[], raw: unknown, actor: MemberActor): StoredTaskCard[] | TaskError {
  if (raw === undefined || raw === null) return [];
  const bad = (message: string): TaskError => ({ code: "invalid_request", message });
  if (!Array.isArray(raw)) return bad("withdraw is a list of card ids.");
  const mine = cards.filter((card) => card.byId === actor.participantId || card.toId === actor.participantId);
  const named: StoredTaskCard[] = [];
  for (const id of new Set(raw)) {
    const card = mine.find((item) => item.id === id);
    if (!card) return bad(`The task has no card ${oneLine(String(id), 64)} of yours. Open: ${mine.filter((item) => item.state === "open").map((item) => `${item.id} "${oneLine(item.question, 80)}"`).join("; ") || "none"}.`);
    if (card.paper) return bad(`"${oneLine(card.question, 80)}" stands in the paper "${oneLine(card.paper.name, 80)}". ${PAPER_CARD_NOTE}`);
    if (card.state === "answered") return bad(`"${oneLine(card.question, 80)}" was answered by ${card.answeredBy ?? "User"} already: ${card.answer ?? ""}`);
    named.push(card);
  }
  return named;
}

function taskFields(row: TaskRow, board: TaskBoard) {
  const column = board.columns.find((entry) => entry.id === row.columnId);
  return { taskId: row.id, project: row.project, taskTitle: row.title, column: column?.name ?? "", ...(column ? { columnKind: column.kind } : {}) };
}

function nullable(value: string | null | undefined): string {
  return value === null || value === undefined ? "null" : quote(value);
}

function invalid(message: string): { ok: false; error: TaskError } {
  return { ok: false, error: { code: "invalid_request", message } };
}
