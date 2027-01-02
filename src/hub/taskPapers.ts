import type { ArtifactRecord, ArtifactStore } from "../main/services/artifactStore";
import { artifactAddressee } from "../shared/artifacts";
import { summaryFromRecord } from "../main/services/artifacts/artifactViews";
import { concerned } from "../main/services/artifacts/paperGate";
import { decisionKey, sentAnswers } from "../shared/chatComments";
import { answerOf, decisionsOf, openDecisionCount, sentAnswer } from "../shared/decisionCards";
import { askedCards, isLockedChange, madeChangeAnswer } from "../shared/lockedChange";
import { TASK_PAPERS_MAX, paperQuestionPlace, paperQuestionSet, SIGN_OPTIONS, signQuestionPlace, signQuestionSet, type TaskPaper } from "../shared/taskPapers";
import { TASK_OPEN_PAPER_CARDS_MAX } from "../shared/taskCards";
import type { TaskError, TaskFieldsChange } from "../shared/tasks";
import { ARTIFACT_USER_MEMBER } from "../shared/types";
import type { Conversation, DecisionAnswer, DecisionCard, DecisionPlace } from "../shared/types";
import { quote } from "./memoryRows";
import { seededId } from "./seededId";
import type { PaperAnswerGiven, PaperQuestion, TaskCardChats, TaskCards, TaskCardsStore } from "./taskCards";
import { normalizeHandle } from "./taskMembers";
import { TASK_BUMP_SQL, TASK_FROM, TASK_FULL_COLUMNS, TASK_SEQ_SQL, oneLine, papersJson, rowCards, rowMembers, rowPapers, type StoredTaskCard, type StoredTaskPaper, type TaskRow } from "./taskRows";

/** The server's papers, as tasks read them. */
export type TaskPaperStore = Pick<ArtifactStore, "getById" | "getVersion" | "standings">;

interface TaskPapersDependencies {
  store: TaskCardsStore;
  cards: TaskCards;
  /** The project of a chat the server has. */
  projectOf: (conversationId: string) => Promise<string | undefined>;
}

/** A question of an attached paper, as it stands now. */
interface Asked {
  question: Omit<PaperQuestion, "held">;
  /** The member that asks it, in the paper's chat, and the one the User's answer goes to. */
  handle: string;
  to: string;
  conversationId: string;
  answer?: DecisionAnswer;
}

/** What a paper asks with a card: another question once any of it reads differently. */
const questionKey = ({ lock, ...card }: DecisionCard): string => (lock ? card.id : seededId(JSON.stringify([card.id, card.question, card.options, card.recommended])));

/** What changes nothing of what a task shows or asks of its paper. */
const NO_NEWS = ["artifact.rationale"];

/**
 * The papers attached to tasks (shared/taskPapers.ts), as the server keeps
 * them, and the cards their open questions are. The cards follow the papers:
 * `sync` compares both and changes what differs, whatever changed. Every call
 * here runs in the tasks' queue (HubTasks.serialize).
 */
export class TaskPapers {
  private papers?: TaskPaperStore;
  private chats?: TaskCardChats;
  /** Papers attached to some task: only their changes are looked at. None before the first read. */
  private attached?: Set<string>;

  constructor(private readonly deps: TaskPapersDependencies) {}

  useChats(chats: TaskCardChats): void {
    this.chats = chats;
    this.papers = chats.artifacts.store;
  }

  /** The papers a chat's change names that some task may have. */
  namedBy(effect: { kind: string; artifactId?: string; artifactIds?: string[] }): string[] {
    if (!effect.kind.startsWith("artifact.") || NO_NEWS.includes(effect.kind)) return [];
    return [effect.artifactIds ?? effect.artifactId ?? []].flat().filter((id) => this.attached?.has(id) ?? true);
  }

  /** Whether a task somebody works on has this paper: what it asks of the User is that task's card. */
  async isOnTask(artifactId: string): Promise<boolean> {
    for (const row of await this.deps.store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where ${hasPaper(artifactId)};`)) {
      if (row.conversationId && await this.isWorkedOn(row)) return true;
    }
    return false;
  }

  /** Nobody works on a task that is closed or has no assignee: nobody would get the answer. */
  private async isWorkedOn(row: TaskRow): Promise<boolean> {
    const board = await this.deps.store.board(row.project);
    return Boolean(row.assigneeId) && board.columns.find((column) => column.id === row.columnId)?.kind !== "done";
  }

  /** Once at the server's start, and after tasks came from another server. */
  async reconcile(): Promise<void> {
    const rows = await this.deps.store.query<TaskRow>(`select ${TASK_FULL_COLUMNS} from ${TASK_FROM} where t.papers_json is not null;`);
    this.attached = new Set(rows.flatMap((row) => rowPapers(row).map(({ artifactId }) => artifactId)));
    for (const row of rows) await this.sync(row.id);
  }

  /** Papers changed: their questions on the tasks they are attached to, and what those tasks show of them. */
  async changed(artifactIds: readonly string[]): Promise<void> {
    if (artifactIds.length) await this.changedWhere(artifactIds.map(hasPaper).join(" or "));
  }

  /** A chat was deleted, and its papers with it. */
  async chatDeleted(conversationId: string): Promise<void> {
    await this.changedWhere(`instr(t.papers_json, ${quote(`"conversationId":${JSON.stringify(conversationId)}`)}) > 0`);
  }

  /** A chat came from another server: its tasks can ask in it now. Or members left it (`gone`): what was asked for them holds the assignee, unless that is one of them. */
  async ofChat(conversationId: string, gone: readonly string[] = []): Promise<void> {
    await this.changedWhere(`t.conversation_id = ${quote(conversationId)}${gone.length ? ` and t.assignee_id not in (${gone.map(quote).join(", ")})` : ""}`);
  }

  private async changedWhere(where: string): Promise<void> {
    for (const { id } of await this.deps.store.query<{ id: string }>(`select t.id from hub_tasks t where t.papers_json is not null and (${where});`)) {
      await this.sync(id);
      await this.deps.store.run(`begin immediate; ${TASK_BUMP_SQL} update hub_tasks set change_seq = ${TASK_SEQ_SQL} where id = ${quote(id)}; commit;`);
    }
  }

  /** The papers of a create's or a change's task, checked, written into its row. */
  async applied(row: TaskRow, change: Pick<TaskFieldsChange, "addPapers" | "removePapers">, note: (text: string) => void): Promise<TaskError | undefined> {
    const bad = (message: string): TaskError => ({ code: "invalid_request", message });
    const [add, remove] = [change.addPapers ?? [], change.removePapers ?? []];
    if (!add.length && !remove.length) return undefined;
    if ([add, remove].some((ids: unknown) => !Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) return bad("Papers are a list of artifactId.");
    let papers = rowPapers(row);
    for (const id of new Set(remove)) {
      if (!papers.some(({ artifactId }) => artifactId === id)) return bad(`The task has no paper ${oneLine(id, 64)}. ${papers.length ? `Its papers: ${papers.map(({ artifactId }) => artifactId).join(", ")}.` : "It has none."}`);
      papers = papers.filter(({ artifactId }) => artifactId !== id);
      if (row.version) note(`Paper taken off: ${(await this.papers?.getById(id))?.name ?? "deleted since"}`);
    }
    for (const id of new Set(add)) {
      if (papers.some(({ artifactId }) => artifactId === id)) continue;
      const record = await this.papers?.getById(id);
      if (!record || await this.deps.projectOf(record.conversationId) !== row.project) return bad(`There is no paper ${oneLine(id, 64)} in this project (app_paper_list lists a chat's papers).`);
      if (record.lifecycle !== "published") return bad(`The paper "${oneLine(record.name, 80)}" is still collecting drafts: attach it once it is published.`);
      papers.push({ artifactId: record.id, conversationId: record.conversationId });
      if (row.version) note(`Paper attached: ${oneLine(record.name, 120)}`);
    }
    if (papers.length > TASK_PAPERS_MAX) return bad(`A task keeps at most ${TASK_PAPERS_MAX} papers.`);
    row.papersJson = papersJson(papers);
    for (const { artifactId } of papers) this.attached?.add(artifactId);
    return undefined;
  }

  /** The task's papers as they are now; one deleted since is not among them. */
  async of(row: TaskRow): Promise<{ papers?: TaskPaper[] }> {
    const papers = (await Promise.all(rowPapers(row).map(async ({ artifactId, conversationId }): Promise<TaskPaper[]> => {
      const record = await this.papers?.getById(artifactId);
      const openDecisions = record && !record.archivedAt ? openDecisionCount(record.decisions) : 0;
      const status = record && summaryFromRecord(record, (await this.papers!.standings({ artifactId })).get(artifactId)).paper?.status;
      return record ? [{ artifactId, conversationId, name: record.name, version: record.headVersion, ...(status ? { status } : {}), ...(openDecisions ? { openDecisions } : {}) }] : [];
    }))).flat();
    return papers.length ? { papers } : {};
  }

  /** Makes the task's cards what its papers ask now. */
  async sync(taskId: string): Promise<void> {
    let row = await this.deps.store.row(taskId);
    if (!row?.conversationId || !this.papers) return;
    if (!rowPapers(row).length && !rowCards(row).some((card) => card.paper)) return;
    const { conversationId } = row;
    const asked = await this.isWorkedOn(row) ? await this.askedOf(rowPapers(row), conversationId) : [];
    const answered: Array<{ card: StoredTaskCard; answer: PaperAnswerGiven }> = [];
    const answeredHere = new Set<string>();
    const said = new Map<string, DecisionAnswer>();
    for (const card of rowCards(row).filter((item) => item.paper && item.state === "open")) {
      const now = asked.find(({ question }) => question.key === card.key && question.place.artifactId === card.paper!.artifactId);
      const signing = !now && card.paper!.sign ? await this.saidToSign(card, conversationId) : undefined;
      if (signing?.isTold) said.set(card.id, signing.answer);
      const answer = now ? now.answer
        // A change of locked text is asked no more once the server has made it, or she refused it.
        : card.paper!.sign ? signing?.isTold ? undefined : signing?.answer
        : madeChangeAnswer((await this.papers.getById(card.paper!.artifactId))?.locks, card.paper!) ?? await this.refusedIn(card.paper!, conversationId);
      // Answered on the task itself: the card's own answer says so (TaskCards.answered).
      if (answer?.messageId === card.id) answeredHere.add(card.id);
      else if (answer) answered.push({ card, answer });
    }
    if (answered.length) row = await this.deps.cards.answeredInPapers(row, answered);
    const chat = await this.chats!.chat(conversationId);
    if (!chat || chat.metadata?.archived === true) return;
    const open = asked.filter(({ answer }) => !answer);
    const isOf = (card: StoredTaskCard, { question }: Asked): boolean => card.key === question.key && card.paper?.artifactId === question.place.artifactId;
    const passed = new Set(rowPapers(row).flatMap((paper) => (paper.passed ?? []).map((key) => `${paper.artifactId} ${key}`)));
    const cards = rowCards(row);
    const waiting = cards.filter((card) => card.paper && card.state === "open");
    const gone = waiting.filter((card) => !open.some((item) => isOf(card, item)) && !answeredHere.has(card.id));
    const room = Math.max(0, TASK_OPEN_PAPER_CARDS_MAX - waiting.length + gone.length);
    const raised = open.filter((item) => !waiting.some((card) => isOf(card, item)) && !passed.has(`${item.question.place.artifactId} ${item.question.key}`))
      .slice(0, room).map((item): PaperQuestion => ({ ...item.question, held: this.heldBy(row!, item), ...askerOf(chat, item) }));
    await this.deps.cards.paperCards(row, chat, raised, gone.map((card) => ({ card, said: said.get(card.id) })));
  }

  /** Her answer to a request about locked text that is over: her message alone has it. */
  private async refusedIn(place: DecisionPlace, taskChat: string): Promise<DecisionAnswer | undefined> {
    if (!isLockedChange(place)) return undefined;
    const chat = await this.chats!.chat(place.conversationId ?? taskChat);
    const answer = sentAnswers(chat?.messages ?? []).find((one) => decisionKey(one.place) === decisionKey(place));
    return answer && answerOf(answer, answer.messageId);
  }

  /** Her signature, or her Not now, given in the paper itself. `isTold`: the member the card holds hears it from the paper (PaperNotices), as the one that asked, or whom her signature concerns. */
  private async saidToSign({ paper, to }: StoredTaskCard, taskChat: string): Promise<{ answer: DecisionAnswer; isTold: boolean } | undefined> {
    const { artifactId, sign, conversationId = taskChat } = paper!;
    const record = await this.papers!.getById(artifactId);
    if (!record) return undefined;
    const isTold = (members: readonly string[]): boolean => conversationId === taskChat && members.includes(normalizeHandle(to));
    const { notNow } = record.paper ?? {};
    if (notNow?.id === sign!.requestId) return { answer: { option: SIGN_OPTIONS.notNow, at: notNow.at, messageId: "" }, isTold: isTold([sign!.by]) };
    const { inForce, signatures } = (await this.papers!.standings({ artifactId })).get(artifactId) ?? { signatures: [] };
    const signed = inForce?.version === sign!.version && signatures.find(({ signer, versionEventId }) => signer === ARTIFACT_USER_MEMBER && versionEventId === inForce.versionEventId);
    return signed ? { answer: { option: SIGN_OPTIONS.sign, at: signed.signedAt, messageId: "" }, isTold: isTold(concerned(record, sign!.by)) } : undefined;
  }

  private async askedOf(papers: readonly StoredTaskPaper[], taskChat: string): Promise<Asked[]> {
    const asked: Asked[] = [];
    for (const { artifactId } of papers) {
      const record: ArtifactRecord | undefined = await this.papers!.getById(artifactId);
      if (!record || record.archivedAt || record.lifecycle !== "published") continue;
      const version = await this.papers!.getVersion(artifactId, record.headVersion);
      const cards = version ? askedCards(version.content, record.locks) : [];
      // What she picked and has not sent is no answer yet: the task waits for it.
      const answers = decisionsOf(cards, record.decisions).map(sentAnswer);
      const paper = { artifactId, name: record.name, version: record.headVersion, ...(record.paper?.head === "draft" ? { draft: true as const } : {}), ...(record.conversationId === taskChat ? {} : { conversationId: record.conversationId }) };
      asked.push(...cards.map((card, index): Asked => ({
        question: { key: questionKey(card), set: paperQuestionSet(card, record.name, version!.content), place: paperQuestionPlace(card, paper) },
        handle: normalizeHandle(card.lock?.asked.by ?? version!.author), to: normalizeHandle(card.lock?.asked.by ?? artifactAddressee(record)),
        conversationId: record.conversationId, ...(answers[index] ? { answer: answers[index] } : {})
      })));
      const request = record.paper?.signRequest;
      if (request) {
        const by = normalizeHandle(request.by);
        asked.push({ question: { key: `sign ${request.id}`, set: signQuestionSet(record.name, request.version), place: signQuestionPlace(paper, { ...request, by }) }, handle: by, to: by, conversationId: record.conversationId });
      }
    }
    return asked;
  }

  /** Whose work a question holds: that of the member the answer goes to, when it works on the task, else the assignee's. */
  private heldBy(row: TaskRow, { to, conversationId }: Asked): PaperQuestion["held"] {
    const part = conversationId === row.conversationId && to !== normalizeHandle(row.assigneeHandle ?? "") ? rowMembers(row).find((member) => normalizeHandle(member.handle) === to) : undefined;
    return part ? { participantId: part.participantId, handle: part.handle, part } : { participantId: row.assigneeId!, handle: row.assigneeHandle ?? "" };
  }
}

const hasPaper = (artifactId: string): string => `instr(t.papers_json, ${quote(`"artifactId":${JSON.stringify(artifactId)}`)}) > 0`;

/** The member the card stands with: the one that asks, while it is in the task's chat. */
function askerOf(chat: Conversation, { handle, conversationId }: Asked): Pick<PaperQuestion, "asker"> {
  const members = Array.isArray(chat.metadata?.participants) ? chat.metadata.participants as Array<{ id: string; handle: string }> : [];
  const asker = conversationId === chat.id ? members.find((member) => normalizeHandle(member.handle) === handle) : undefined;
  return asker ? { asker: { participantId: asker.id, handle } } : {};
}

/** The task's papers with the questions of these cards passed over: the User moved it on without them. */
export function passedPapers(row: Pick<TaskRow, "papersJson">, cards: readonly StoredTaskCard[]): string | null {
  return papersJson(rowPapers(row).map((paper) => {
    const keys = cards.flatMap((card) => (card.paper?.artifactId === paper.artifactId && card.key ? [card.key] : []));
    return keys.length ? { ...paper, passed: [...new Set([...(paper.passed ?? []), ...keys])] } : paper;
  }));
}
