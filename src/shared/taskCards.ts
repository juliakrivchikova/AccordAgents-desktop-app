/**
 * Cards that block a task (the User, 2026-12-26): a task stands in a Blocked
 * column because it waits for an answer, and it always has a card with that
 * question. A member blocks its task with app_tasks_block, naming the cards;
 * the app adds one itself only after a failed turn (why, and Continue).
 *
 * The User's server owns them. It raises each as a question card of the chat
 * (ChatAppToolApproval with `request.blocksTask`), takes the first answer from
 * wherever it is given, sends it to the member and starts it. The task keeps
 * a short line of each card (TaskCard) for the board. Shared by the devices
 * and the server; nothing here imports Node.
 */
import type { ChatAppToolApproval, ChatTaskBlock, ChatUserQuestionAnswers, ChatUserQuestionOption, ChatUserQuestionSet, DecisionPlace, LaterChanges, LockedChangeOutcome } from "./types";
import { laterChanged, paperAnswersNote, paperOf, signedForTask } from "./paperAnswerNote";
import { isStoredChatImage } from "./chatAttachments";
import { asRecord } from "./stableJson";
import type { TaskColumnKind } from "./tasks";
import { URGENT_ALERT_SERVER_WRITER } from "./urgentAlerts";
import { USER_QUESTION_LABEL_MAX_CHARS, chatUserQuestionSet, userQuestionAnswerText } from "./userQuestions";

/** Cards one task holds open at once, at most. */
export const TASK_OPEN_CARDS_MAX = 12;
/** Questions of its papers one task asks at once, at most: beside those, and one row for each paper where they are shown. */
export const TASK_OPEN_PAPER_CARDS_MAX = 50;
/** A card's question or answer on the task itself (the card has it whole). */
export const TASK_CARD_LINE_MAX_CHARS = 300;
const TEXT_MAX_CHARS = 4_000;
const HEADER_MAX_CHARS = 80;
const DESCRIPTION_MAX_CHARS = 2_000;
const QUESTION_OPTIONS_MAX = 4;
const PROPOSAL_BUTTONS_MAX = 4;
/** The buttons of a step only the User can do. */
export const TASK_STEP_BUTTON = "Done";
export const TASK_STEP_DECLINE = "Not now";
/** The only button of the app's own card after a failure. */
export const TASK_CONTINUE_BUTTON = "Continue";
/** The id of a card's only question. */
export const TASK_CARD_QUESTION_ID = "q1";

/** A question with options or free text; a proposal with buttons, one of
 *  them a no; a step only the User can do, with Done and Not now; the
 *  app's own card after a failure. */
export type TaskCardKind = "question" | "proposal" | "step" | "failure";

/** A card on its task: open, or answered and not yet taken by its member. */
export interface TaskCard {
  /** The chat card's id (ChatAppToolApproval, HubCard). */
  id: string;
  kind: TaskCardKind;
  /** Its question, shortened (TASK_CARD_LINE_MAX_CHARS). */
  question: string;
  askedAt: string;
  /** The member that raised it: the card stands in its session. */
  byId: string;
  by: string;
  /** The member whose work it holds: the answer goes to it. */
  toId: string;
  to: string;
  state: "open" | "answered";
  answer?: string;
  /** "User" or "@handle". */
  answeredBy?: string;
  answeredAt?: string;
  /** The question of a paper attached to the task that it asks (taskPapers.ts). */
  paper?: DecisionPlace;
}

/** The cards of a task still waiting for an answer, oldest first. */
export function openTaskCards(task: { cards?: readonly TaskCard[] }): TaskCard[] {
  return (task.cards ?? []).filter((card) => card.state === "open");
}

/** The task a chat card blocks; none for any other card. */
export function taskBlockOf(approval: { request?: unknown } | undefined): ChatTaskBlock | undefined {
  const request = asRecord(approval?.request);
  if (request?.kind !== "userQuestion") return undefined;
  const block = asRecord(request.blocksTask);
  return block && typeof block.taskId === "string" && typeof block.participantId === "string" && typeof block.handle === "string" && typeof block.title === "string"
    ? block as unknown as ChatTaskBlock : undefined;
}

/** The paper such a card asks about, a question of it or a signature: only the User answers it. */
export const paperAsked = (block: Pick<ChatTaskBlock, "paper" | "signs"> | undefined): { artifactId: string; name: string } | undefined => block?.paper ?? block?.signs;

/** The card of a paper's question with what came of the change of locked text its answer let through. */
export function withChangeOutcome<T extends { request?: unknown }>(approval: T, outcome: LockedChangeOutcome | undefined): T {
  const block = taskBlockOf(approval);
  return outcome && block?.paper ? { ...approval, request: { ...asRecord(approval.request), blocksTask: { ...block, paper: { ...block.paper, outcome } } } } : approval;
}

export function shortened(value: string, max = TASK_CARD_LINE_MAX_CHARS): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Which kind of card a question set is. */
export function taskCardKind(set: ChatUserQuestionSet, block?: Pick<ChatTaskBlock, "failure">): TaskCardKind {
  if (block?.failure) return "failure";
  if (!set.proposal) return "question";
  return set.questions[0]?.options[0]?.label === TASK_STEP_BUTTON ? "step" : "proposal";
}

/** The answer to a card, in one line. */
export function taskCardAnswer(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers | undefined): string {
  return shortened(userQuestionAnswerText(answers?.[set.questions[0]?.id ?? ""]));
}

/** The app's own card after a member's turn on its task failed. */
export function taskFailureCard(handle: string, why: string): ChatUserQuestionSet {
  return {
    proposal: true,
    questions: [{ id: TASK_CARD_QUESTION_ID, question: `@${handle} stopped: ${why}.`, options: [{ label: TASK_CONTINUE_BUTTON }], multiSelect: false, allowsOther: false }]
  };
}

function text(value: unknown, max: number, what: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} has a text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Error(`${what} is too long: at most ${max} characters.`);
  return trimmed;
}

function cardOptions(raw: unknown, what: string, max: number): ChatUserQuestionOption[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error(`${what}: options is a list of { label }.`);
  if (raw.length > max) throw new Error(`${what} has at most ${max} options.`);
  const seen = new Set<string>();
  return raw.map((entry) => {
    const item = asRecord(entry);
    const label = text(typeof entry === "string" ? entry : item?.label, USER_QUESTION_LABEL_MAX_CHARS, `${what}: each option`);
    if (seen.has(label)) throw new Error(`${what}: two options are called "${label.slice(0, 60)}".`);
    seen.add(label);
    const description = item?.description === undefined ? undefined : text(item.description, DESCRIPTION_MAX_CHARS, `${what}: an option's description`);
    const picture = item?.picture;
    if (picture !== undefined && !isStoredChatImage(picture)) throw new Error(`${what}: the picture of "${label.slice(0, 60)}" could not be read.`);
    return { label, ...(description ? { description } : {}), ...(picture ? { picture } : {}), ...(item?.declines === true ? { declines: true as const } : {}) };
  });
}

/** A proposal as a member gives it: a few sentences that end with one
 *  question, and its buttons, the recommended one first. `refusable`: it
 *  holds a task, so one of its buttons says no. */
export function proposalFromInput(raw: { text?: unknown; options?: unknown }, what: string, refusable: boolean): ChatUserQuestionSet {
  const question = text(raw.text, TEXT_MAX_CHARS, what);
  const options = cardOptions(raw.options, what, PROPOSAL_BUTTONS_MAX);
  if (options.length === 0) throw new Error(`${what} has buttons: options, the recommended one first.`);
  if (options.some(({ picture }) => picture)) throw new Error(`${what} has buttons, and a button has no picture: ask a question to have User choose by pictures.`);
  if (options.every((option) => option.declines)) throw new Error(`${what} has a button that says yes to it.`);
  if (refusable && !options.some((option) => option.declines)) {
    throw new Error(`${what} has no button to say no with: add one and mark it declines: true (for example { "label": "Not now", "declines": true }).`);
  }
  return { proposal: true, questions: [{ id: TASK_CARD_QUESTION_ID, question, options, multiSelect: false, allowsOther: true }] };
}

/** One card of an app_tasks_block call, as the chat shows it. Throws with
 *  what is wrong with it. */
export function taskCardFromInput(raw: unknown, index: number): ChatUserQuestionSet {
  const card = asRecord(raw);
  const what = `Card ${index + 1}`;
  if (!card) throw new Error(`${what} is { kind, text }.`);
  switch (card.kind) {
    case "question": {
      const question = text(card.text, TEXT_MAX_CHARS, what);
      const header = card.header === undefined ? undefined : text(card.header, HEADER_MAX_CHARS, `${what}: header`);
      const options = cardOptions(card.options, what, QUESTION_OPTIONS_MAX).map(({ declines: _declines, ...option }) => option);
      return { questions: [{ id: TASK_CARD_QUESTION_ID, ...(header ? { header } : {}), question, options, multiSelect: card.multiSelect === true && options.length > 0, allowsOther: true }] };
    }
    case "proposal":
      return proposalFromInput(card, what, true);
    case "step":
      return { proposal: true, questions: [{ id: TASK_CARD_QUESTION_ID, question: text(card.text, TEXT_MAX_CHARS, what), options: [{ label: TASK_STEP_BUTTON }, { label: TASK_STEP_DECLINE, declines: true }], multiSelect: false, allowsOther: true }] };
    default:
      throw new Error(`${what}: kind is question, proposal or step.`);
  }
}

/** An answered card, as a member is told of it. */
export interface TaskCardAnswered {
  question: string;
  answer: string;
  askedAt: string;
  /** "User" or "@handle". */
  by: string;
  /** The question stands in a paper, which keeps the answer too. */
  paper?: DecisionPlace;
  /** She signed that paper: what she answered in it about later changes. */
  signed?: { later?: LaterChanges };
  /** She answered that on this card, and had signed the paper before. */
  laterChanged?: LaterChanges;
}

/**
 * What the server writes into a member's chat about cards that block a task,
 * never shown in the timeline: the message that starts the member
 * (ChatMessage metadata `taskNotice`, beside TaskNotice's kinds).
 * - `answer`: a card of its task was answered;
 * - `cards`: members' cards were raised (the chat's main session, once for
 *   all raised together);
 * - `no-cards`: tasks that stood blocked without a card when the server
 *   learned of cards (the chat's main session, once).
 */
export type TaskCardNotice = {
  taskId: string;
  project: string;
  taskTitle: string;
  column: string;
  columnKind?: TaskColumnKind;
  participantId: string;
} & (
  | { kind: "answer"; cardId: string; /** Several answered at once, in their paper: all of them, this one last; `earlier` has the others' answers. */ cardIds?: string[]; /** The run that raised the card, when this member did itself. */ runId?: string; cardKind: TaskCardKind; answered: TaskCardAnswered; /** Answered before and maybe not read (Continue after a failure). */ earlier?: TaskCardAnswered[]; /** Still unanswered. */ waiting: string[] }
  | { kind: "cards"; member: string; cards: Array<{ id: string; kind: TaskCardKind; question: string; options: string[]; /** What names the options' pictures (optionPicturesNote). */ pictures?: string }> }
  | { kind: "no-cards"; tasks: Array<{ id: string; title: string; why?: string }> }
);

/** A task card notice, only as the server wrote it (taskNoticeOfMessage). */
export function taskCardNoticeOf(message: { role?: string; metadata?: { serverWriter?: unknown; taskNotice?: unknown } }): TaskCardNotice | undefined {
  if (message.role !== "system" || message.metadata?.serverWriter !== URGENT_ALERT_SERVER_WRITER) return undefined;
  const notice = message.metadata.taskNotice as TaskCardNotice | undefined;
  return notice && typeof notice === "object" && (notice.kind === "answer" || notice.kind === "cards" || notice.kind === "no-cards") &&
    typeof notice.taskId === "string" && typeof notice.participantId === "string" ? notice : undefined;
}

/** The messages a member's reply answers or took into its turn. */
export function turnSourceIds(reply: { metadata?: { sourceMessageId?: unknown; parentMessageId?: unknown; combinedRequestMessageIds?: unknown } }): string[] {
  const { sourceMessageId, parentMessageId, combinedRequestMessageIds } = reply.metadata ?? {};
  return [sourceMessageId, parentMessageId, ...(Array.isArray(combinedRequestMessageIds) ? combinedRequestMessageIds : [])].filter((id): id is string => typeof id === "string");
}

/** What a line that has a member go on with its turn (after a compaction of its
 *  own) leads back to; none for any other message, nor a follow-up's wake. */
export function goesOnFrom(message: { role?: string; metadata?: { sourceMessageId?: unknown; participantRequest?: unknown; followUpWake?: unknown; serverWriter?: unknown; taskNotice?: unknown } }): string | undefined {
  const { sourceMessageId, participantRequest, followUpWake } = message.metadata ?? {};
  return message.role === "system" && !participantRequest && !followUpWake && !taskCardNoticeOf(message) && typeof sourceMessageId === "string" ? sourceMessageId : undefined;
}

function when(at: string): string {
  return at.replace("T", " ").replace(/\.\d+Z$|Z$/, " UTC");
}

/** What answers to questions of papers mean beside them. */
function paperQuestionsNote(places: readonly DecisionPlace[]): string {
  const papers = [...new Map(places.map((place) => [place.artifactId, paperOf(place)])).values()].join(" and ");
  return [`${places.length === 1 ? "It asks a question" : "They ask questions"} of ${papers}.`, ...paperAnswersNote(places)].join(" ");
}

/** The change of locked text a question asks for: a new text, which the member writes exactly so, or a piece of it. */
function newText({ paper }: TaskCardAnswered): string {
  if (paper?.wording === undefined) return "";
  const { wording, replaces } = paper;
  return replaces === undefined ? ` The new text, whole: "${wording}"` : ` The change, word for word: "${replaces}" ${wording ? `becomes "${wording}"` : "is taken out"}.`;
}

/** What the member is told with an answer; the answer itself comes after it,
 *  as the words of whoever gave it. */
export function taskAnswerNote(notice: Extract<TaskCardNotice, { kind: "answer" }>): string {
  const { answered, waiting, earlier = [], cardIds = [] } = notice;
  const task = `task ${notice.taskId} on the project's board`;
  const together = cardIds.length > 1;
  const asked = notice.cardKind === "failure"
    ? `Your last turn on ${task} was cut off, and ${answered.by} pressed ${TASK_CONTINUE_BUTTON}: go on with it from where it stands.`
    : `${answered.by} answered ${together ? `${cardIds.length} cards that block` : "a card that blocks"} ${task}. The ${together ? "last of them" : "card"}, raised ${when(answered.askedAt)}: "${answered.question}" The answer follows this note.${newText(answered)}`;
  const before = earlier.length
    ? ` ${together ? "The others, answered with it" : "Answers given before, in case you did not read them"}: ${earlier.map((item) => `"${item.question}" ${item.by} answered: ${item.answer}${newText(item)}`).join("; ")}.` : "";
  const places = [answered, ...earlier].flatMap(({ paper }) => (paper && !paper.sign ? [paper] : []));
  const signed = [answered, ...earlier].flatMap(({ paper, signed: by, laterChanged: later }) => (!paper ? [] : by ? [` ${signedForTask(paper, by.later)}`] : later ? [` ${laterChanged(paper, later)}`] : [])).join("");
  const papers = `${places.length ? ` ${paperQuestionsNote(places)}` : ""}${signed}`;
  const left = waiting.length
    ? ` Still unanswered: ${waiting.map((question) => `"${question}"`).join("; ")}. Do now only what this answer unblocks: do not guess the other answers, do nothing that depends on them, and do not ask them again. If it unblocks nothing, end your turn at once without a message. If a question is no longer needed, withdraw its card with app_tasks_block (withdraw). When you have done all you can, write where it stands in the task's notes and end your turn: the task stays blocked, and each answer starts you again.`
    : " No card of the task waits any more: go on with it.";
  return `${asked}${before}${papers}${left} Time has passed since you asked: check again what the answer rests on before you spend money or do anything that cannot be undone.`;
}

/** What the chat's main session is told of members' cards. */
export function taskCardsNote(notice: Extract<TaskCardNotice, { kind: "cards" }>): string {
  return `${notice.member} blocked task ${notice.taskId} ("${shortened(notice.taskTitle, 120)}") with the cards below; User sees them at the same moment. ` +
    `You may answer any of them with app_chat_answer_approval (approvalId, choice "answer", answers { "${TASK_CARD_QUESTION_ID}": { "selected": [an option's label] } } or { "${TASK_CARD_QUESTION_ID}": { "other": "own words" } }), now or later; the first answer counts. An answer of hers goes straight to the member, and you are not told of it. ` +
    "Which ones you answer is what you and User agreed (this chat, your instructions, your notes): follow that agreement. Without one that covers a card, leave it to User.";
}

/** What that note ends with, after the cards: some models tell User of cards they leave to her. */
export const TASK_CARDS_NOTE_END = "If you answer none of them, end your turn now without a message: User has these cards on screen, so do not write that they wait, and do not name or repeat them.";

/** The cards of that note, as data. */
export function taskCardsList(notice: Extract<TaskCardNotice, { kind: "cards" }>): string {
  return notice.cards.map((card) => `- approvalId ${card.id} (${card.kind}): ${card.question}${card.options.length ? `\n  Options: ${card.options.map((option) => `"${option}"`).join(", ")}.${card.pictures ?? ""}` : ""}`).join("\n");
}

/** What the main session is told once of tasks blocked without a card. */
export function tasksWithoutCardsNote(notice: Extract<TaskCardNotice, { kind: "no-cards" }>): string {
  return "A task in a Blocked column now always has a card with what it waits for, and these tasks of this chat have none. " +
    "For each one: if it still waits for an answer or a step of User, raise the card with app_tasks_block (taskId, cards); otherwise move it with app_tasks_update to the column where it belongs. This is asked once. End your turn without a message when it is done.";
}

export function tasksWithoutCardsList(notice: Extract<TaskCardNotice, { kind: "no-cards" }>): string {
  return notice.tasks.map((task) => `- ${task.id}: ${shortened(task.title, 200)}${task.why ? ` (was blocked: ${task.why})` : ""}`).join("\n");
}

/** Such a notice whole, for a program from before these cards, which shows
 *  its member the message's text. */
export function taskCardNoticeText(notice: TaskCardNotice): string {
  if (notice.kind === "answer") return `${taskAnswerNote(notice)}\n\n${notice.answered.by} answered: ${notice.answered.answer}`;
  return notice.kind === "cards" ? `${taskCardsNote(notice)}\n\n${taskCardsList(notice)}\n\n${TASK_CARDS_NOTE_END}` : `${tasksWithoutCardsNote(notice)}\n\n${tasksWithoutCardsList(notice)}`;
}

/** What an approval's question asks, if it is a card that blocks a task. */
export function taskCardSet(approval: Pick<ChatAppToolApproval, "request">): ChatUserQuestionSet | undefined {
  return taskBlockOf(approval) ? chatUserQuestionSet(approval.request) : undefined;
}
