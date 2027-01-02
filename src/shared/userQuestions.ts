/**
 * A member's CLI asking the User with its own question tool, as one
 * question card on every device (the User, 2026-12-01). The member's turn
 * waits for the answer and goes on with it, as in the CLI.
 *
 * Read from the CLIs on 2026-12-01:
 *
 * - Claude Code 2.1.333, AskUserQuestion: 1-4 questions, each with a
 *   header, 2-4 options (label, description) and multiSelect; "Other" is
 *   always offered. It reaches the app's permission prompt tool; the answer
 *   is an allow whose input carries `answers` (question text -> the labels,
 *   joined with ", ", or her own words) and `annotations` (question text ->
 *   `{ notes }`). The CLI then tells the model "Your questions have been
 *   answered: ..." (or "The user answered: ..." for her own words). Its Esc
 *   rejects the call, as any of its dialogs does.
 * - Codex 0.171.0, request_user_input (Plan mode only): the app-server's
 *   `item/tool/requestUserInput`, questions `{ id, header, question,
 *   options | null, isOther, isSecret }`; the answer is `{ answers: { <id>:
 *   { answers: [...] } } }`, a note as "user_note: <text>".
 * - Grok Build 1.0.92, ask_user_question: ACP `_x.ai/ask_user_question`,
 *   questions `{ id?, question, options: [{ label, description? }],
 *   multiSelect? }`; the answer is `{ outcome: "accepted", answers: {
 *   <question text>: [labels] }, annotations?: { <question text>: { notes }
 *   } }` (her own words: "Other" with the words as notes) or `{ outcome:
 *   "cancelled" }`.
 */

import type {
  ChatImageAttachment, ChatProviderKind, ChatUserQuestion, ChatUserQuestionAnswer, ChatUserQuestionAnswers, ChatUserQuestionOption, ChatUserQuestionSet
} from "./types";
import { APP_CHAT_ASK_USER_TOOL } from "./appMcpToolContracts/toolNames";
import { attachedNames, attachedTogether, storedAttached, withAttachedNamed } from "./attached";
import { isStoredChatImage } from "./chatAttachments";
import { asRecord } from "./stableJson";
import type { AppText } from "./i18n/appText";

/** Claude Code's question tool. */
export const CLAUDE_ASK_USER_QUESTION_TOOL = "AskUserQuestion";

/** The app's own question tool, for a member whose CLI has none here. */
export const APP_ASK_USER_TOOL = APP_CHAT_ASK_USER_TOOL;

/** A member, as far as how it asks the User depends on it. */
export interface QuestionAsker {
  kind: ChatProviderKind | string | undefined;
  /** An added provider it runs through (Antigravity on a Gemini API key runs
   *  `agy --print`, which cannot ask). */
  hostId?: string;
  agentMode?: string;
  /** Claude Code's own modes (`cliApprovals`): its permission prompt, and so
   *  its AskUserQuestion, in every mode. */
  cliApprovals?: boolean;
}

/**
 * How a member asks the User (the User, 2026-12-01): with its CLI's own
 * question tool where the CLI has one here, and the turn waits for her
 * answer (Claude Code's AskUserQuestion through the app's permission prompt,
 * Grok's ask_user_question, Codex's request_user_input in Plan mode), or
 * ends and her answer is its next message (Antigravity's ask_question);
 * otherwise with the app's app_chat_ask_user, answered as its next message.
 */
export function memberQuestionWay(member: QuestionAsker): { own?: string; ownPlanOnly?: boolean; ownEndsTurn?: boolean; app: boolean } {
  switch (member.kind) {
    case "claude-code":
      // Its classic Plan and Full Access run without the permission prompt,
      // so the CLI offers no AskUserQuestion there (claudePermissionPromptTool).
      return member.cliApprovals === true || member.agentMode === undefined || member.agentMode === "default" || member.agentMode === "auto"
        ? { own: CLAUDE_ASK_USER_QUESTION_TOOL, app: false }
        : { app: true };
    case "grok-cli":
      return { own: "ask_user_question", app: false };
    case "codex-cli":
      return { own: "request_user_input", ownPlanOnly: true, app: true };
    case "gemini-cli":
      return member.hostId ? { app: true } : { own: "ask_question", ownEndsTurn: true, app: false };
    default:
      return { app: true };
  }
}

/** The question tool a member asks with in every mode: its CLI's own where
 *  it has one in every mode, else the app's. */
export function ownQuestionToolName(member: QuestionAsker): string | undefined {
  const way = memberQuestionWay(member);
  return way.own && !way.ownPlanOnly ? way.own : undefined;
}

/** The line that tells a member how to ask the User a question. */
export function questionToolInstruction(member: QuestionAsker): string {
  const way = memberQuestionWay(member);
  const app = `\`${APP_ASK_USER_TOOL}\`: User gets one card here and on her phone; end your turn after the call, and her answers come as your next message`;
  const seen = "For options she has to see (mockups, icons), ";
  if (!way.own) return `ask with ${app}. ${seen}give each its \`picture\`.`;
  if (way.ownPlanOnly) {
    return `ask with your CLI's own question tool (${way.own}) in Plan mode, where your turn waits for her answer; outside Plan mode, with ${app}. ${seen}use \`${APP_ASK_USER_TOOL}\` with a \`picture\` each.`;
  }
  const own = `ask with your CLI's own question tool (${way.own}): User gets one card here and on her phone`;
  // At length: with its own tool at hand, a CLI never reads what the app's takes (Haiku asked in words, 2027-01-02).
  const pictures = `When she has to see the options to choose (mockups, icons, layouts), your CLI's tool cannot show them: ask with \`${APP_ASK_USER_TOOL}\` instead, each option with its \`picture\` (the path of its file), and end your turn after the call.`;
  return `${own}${way.ownEndsTurn ? "; your turn ends there, and her answers come as your next message" : ", and your turn waits for her answer"}. ${pictures}`;
}

const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 12;
const MAX_TITLE = 200;
const MAX_HEADER = 80;
const MAX_QUESTION = 4_000;
/** The longest option label the card takes; a longer one is left out, never
 *  cut, as her pick goes back to the CLI as the label it gave. */
export const USER_QUESTION_LABEL_MAX_CHARS = 2_000;
const MAX_LABEL = USER_QUESTION_LABEL_MAX_CHARS;
const MAX_DESCRIPTION = 2_000;
/** The longest question id the card takes (Codex's own; the others are
 *  `q1`, `q2`, ...): the User's server takes answers by it. */
export const USER_QUESTION_ID_MAX_CHARS = 600;
/** The longest answer or note kept and sent. */
export const USER_QUESTION_ANSWER_MAX_CHARS = 20_000;

export const USER_QUESTION_CARD_TITLE = "Question";

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** The questions a card asks: those of a question card's request, from any
 *  CLI; undefined for any other card, and for questions not in the card's
 *  shape (a card from another device is read, never trusted). */
export function chatUserQuestionSet(request: unknown): ChatUserQuestionSet | undefined {
  const value = asRecord(request);
  if (!value || (value.kind !== "toolPermission" && value.kind !== "codexApproval" && value.kind !== "userQuestion")) return undefined;
  return isUserQuestionSet(value.userQuestion) ? value.userQuestion : undefined;
}

/** The pictures of the options these questions offer, or a tool call as it is given. */
export const optionPictures = (questions: unknown): ChatImageAttachment[] =>
  (Array.isArray(questions) ? questions : []).flatMap((question) => {
    const options = asRecord(question)?.options;
    return Array.isArray(options) ? options.flatMap((item) => { const picture = asRecord(item)?.picture; return isStoredChatImage(picture) ? [picture] : []; }) : [];
  });

/** Names the pictures of questions to a member that did not see its card; empty without any. */
export function optionPicturesNote(questions: ChatUserQuestionSet["questions"]): string {
  const named = questions.flatMap(({ options }) => options.flatMap(({ label, picture }) => (picture ? [`"${label}" ${picture.id}`] : [])));
  return named.length ? ` Options are shown by pictures, look at them before you answer (app_chat_read_attachment with the attachment ID): ${named.join(", ")}.` : "";
}

/** A question its member works on without: its card holds no turn and no
 *  task, and only the User answers or closes it. Reads the one field: the
 *  phone app's start script has no room for a question's whole check. */
export const keepsWorking = (approval: { request?: unknown } | undefined): boolean =>
  (approval?.request as { userQuestion?: Partial<ChatUserQuestionSet> } | undefined)?.userQuestion?.keepsWorking === true;

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

const isNamedPaper = (paper: Record<string, unknown> | undefined): boolean => typeof paper?.artifactId === "string" && typeof paper.name === "string";

function isUserQuestionSet(value: unknown): value is ChatUserQuestionSet {
  const set = asRecord(value);
  if (!set || !optionalString(set.title) || !Array.isArray(set.questions) || set.questions.length === 0 || set.questions.length > MAX_QUESTIONS) return false;
  if (set.proposal !== undefined && (set.proposal !== true || set.questions.length !== 1)) return false;
  if (set.keepsWorking !== undefined && set.keepsWorking !== true) return false;
  return set.questions.every((item) => {
    const question = asRecord(item);
    return Boolean(question) && typeof question!.id === "string" && typeof question!.question === "string" && optionalString(question!.header) &&
      typeof question!.multiSelect === "boolean" && typeof question!.allowsOther === "boolean" &&
      (question!.secret === undefined || typeof question!.secret === "boolean") &&
      (question!.paper === undefined || isNamedPaper(asRecord(question!.paper))) &&
      Array.isArray(question!.options) && question!.options.length <= MAX_OPTIONS && question!.options.every((choice) => {
        const option = asRecord(choice);
        return Boolean(option) && typeof option!.label === "string" && optionalString(option!.description) && (option!.declines === undefined || option!.declines === true) &&
          (option!.picture === undefined || isStoredChatImage(option!.picture));
      });
  });
}

/** A question card answered as its member's next message, not into a call
 *  that waits: the app's own question tool and Antigravity's, and a CLI's
 *  question its turn no longer waits on (questionDetachedAt). */
export function questionAnsweredAsMessage(approval: { toolName?: string; request?: unknown; questionDetachedAt?: string }): boolean {
  if (!chatUserQuestionSet(approval.request)) return false;
  return approval.toolName === APP_ASK_USER_TOOL || typeof approval.questionDetachedAt === "string";
}

/** What an open question card says when its member's call no longer waits
 *  on it (its turn ended, or its CLI stopped waiting). A secret answer is
 *  not passed on in a message, and the card says so before she types one. */
export function detachedQuestionNote(handle: string, set?: ChatUserQuestionSet): string {
  const note = `@${handle} is no longer waiting on this question. Your answer goes to it as a message.`;
  return set?.questions.some((question) => question.secret === true) ? `${note} ${SECRET_NOT_PASSED_ON}` : note;
}

const SECRET_NOT_PASSED_ON = "A secret answer is not passed on.";

/** The same in one short line, under the header of the task's box of what
 *  waits for her, which names the member already (mockup v5, 02). */
export function detachedQuestionLine(set?: ChatUserQuestionSet): AppText {
  return set?.questions.some((question) => question.secret === true)
    ? "No longer waiting: your answer goes as a message. A secret answer is not passed on."
    : "No longer waiting: your answer goes as a message.";
}

/** What the card is called: the CLI's heading, else the only question's
 *  chip, else "Question". */
export function userQuestionCardTitle(set: ChatUserQuestionSet): string {
  if (set.title) return set.title;
  if (set.questions.length === 1 && set.questions[0]!.header) return set.questions[0]!.header!;
  return USER_QUESTION_CARD_TITLE;
}

/** A proposal's text as its card shows it: its one question, and the rest of
 *  the text, what it is about. The question is its last sentence or line that
 *  asks (some put the reason after it), else its last one. */
export function proposalParts(text: string): { about?: string; ask: string } {
  const whole = text.trim();
  const ends = [...whole.matchAll(/(?:[.!?…]["'»”)\]]*\s+|[。！？]["'」』”）]*|\n)(?=\S)/gu)].map((end) => end.index + end[0].length);
  const pieces = [0, ...ends].map((from, index) => ({ from, to: ends[index] ?? whole.length }));
  const { from, to } = pieces.filter((piece) => /[?？؟]["'»”)\]」』）]*$/u.test(whole.slice(piece.from, piece.to).trim())).at(-1) ?? pieces.at(-1)!;
  const about = [whole.slice(0, from), whole.slice(to)].map((part) => part.trim()).filter(Boolean).join("\n");
  return { ...(about ? { about } : {}), ask: whole.slice(from, to).trim() };
}

/** What a card asks, without what a proposal says before it. */
export function userQuestionAsk(set: ChatUserQuestionSet): string {
  const question = set.questions[0]?.question ?? USER_QUESTION_CARD_TITLE;
  return set.proposal ? proposalParts(question).ask : question;
}

/** The answers given, as an answered card's line says them; none when none was. */
export function userQuestionAnswerLine(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers | undefined): string {
  return set.questions.flatMap((question) => {
    const answer = answers?.[question.id];
    const words = answer ? [...answer.selected, ...(answer.other ? [answer.other] : []), ...(answer.hidden ? ["(hidden)"] : [])].join(", ") || attachedNames(answer.attached) : "";
    return words ? [words] : [];
  }).join("; ");
}

/** The card's one-line summary: its first question. */
export function userQuestionSummary(set: ChatUserQuestionSet): string {
  const first = userQuestionAsk(set).replace(/\s+/g, " ");
  const more = set.questions.length > 1 ? ` (+${set.questions.length - 1} more)` : "";
  return `${first.length > 160 ? `${first.slice(0, 159)}…` : first}${more}`;
}

/** An option's label exactly as the CLI gave it (her pick goes back as it). */
function exactLabel(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= MAX_LABEL ? value : undefined;
}

function option(value: unknown): ChatUserQuestionOption | undefined {
  if (typeof value === "string") {
    const label = exactLabel(value);
    return label ? { label } : undefined;
  }
  const item = asRecord(value);
  const label = exactLabel(item?.label);
  if (!label) return undefined;
  const description = text(item?.description, MAX_DESCRIPTION);
  return { label, ...(description && description !== label ? { description } : {}) };
}

function options(value: unknown): ChatUserQuestionOption[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: ChatUserQuestionOption[] = [];
  for (const item of value.slice(0, MAX_OPTIONS)) {
    // An option the card cannot show as given is not dropped quietly: the
    // question cannot be asked, and the CLI is told.
    const raw = typeof item === "string" ? item : asRecord(item)?.label;
    if (typeof raw === "string" && raw.length > MAX_LABEL) throw new Error("An option is too long to show on the card.");
    const parsed = option(item);
    if (!parsed || seen.has(parsed.label)) continue;
    seen.add(parsed.label);
    result.push(parsed);
  }
  return result;
}

/** The questions as the card keeps them, each one's id by its place (`q1`,
 *  `q2`, ...) unless the CLI gives its own: the answer goes back by place. */
function questionSet(rawQuestions: unknown, read: (item: Record<string, unknown>, index: number) => ChatUserQuestion | undefined, title?: unknown): ChatUserQuestionSet {
  const list = Array.isArray(rawQuestions) ? rawQuestions.slice(0, MAX_QUESTIONS) : [];
  const questions: ChatUserQuestion[] = [];
  const ids = new Set<string>();
  list.forEach((item, index) => {
    const value = asRecord(item);
    const question = value ? read(value, index) : undefined;
    if (!question) throw new Error(`Question ${index + 1} could not be read.`);
    if (ids.has(question.id)) throw new Error(`Two questions have the id ${question.id}.`);
    ids.add(question.id);
    questions.push(question);
  });
  if (questions.length === 0) throw new Error("The question tool asked no question.");
  const heading = text(title, MAX_TITLE);
  return { ...(heading ? { title: heading } : {}), questions };
}

// ---- Claude Code ----------------------------------------------------------

export function claudeUserQuestionFromToolInput(toolInput: unknown): ChatUserQuestionSet {
  const input = asRecord(toolInput);
  return questionSet(input?.questions, (item, index) => {
    const question = text(item.question, MAX_QUESTION);
    if (!question) return undefined;
    const header = text(item.header, MAX_HEADER);
    // Its extended form's "text" and "number" questions take her words only.
    const choice = item.kind === undefined || item.kind === "choice";
    return {
      id: `q${index + 1}`,
      ...(header ? { header } : {}),
      question,
      options: choice ? options(item.options) : [],
      multiSelect: choice && item.multiSelect === true,
      allowsOther: true
    };
  }, input?.title);
}

/** The questions of the app's own tool, each option with its picture, once that is taken in (OptionPictures). */
export function appUserQuestionFromToolInput(toolInput: unknown): ChatUserQuestionSet {
  const set = claudeUserQuestionFromToolInput(toolInput);
  const asked = asRecord(toolInput)?.questions as unknown[];
  return { ...set, questions: set.questions.map((question, index) => {
    const given = asRecord(asked[index])?.options;
    const pictureOf = (label: string): unknown => Array.isArray(given) ? given.map(asRecord).find((item) => item?.label === label)?.picture : undefined;
    return { ...question, options: question.options.map((choice) => { const picture = pictureOf(choice.label); return isStoredChatImage(picture) ? { ...choice, picture } : choice; }) };
  }) };
}

/** An answer for a CLI that takes words alone: what is attached to it is named in them, in her own ones or in the note to what she picked. */
function inWords(answer: ChatUserQuestionAnswer | undefined): ChatUserQuestionAnswer | undefined {
  if (!answer?.attached) return answer;
  return answer.selected.length > 0 ? { ...answer, note: withAttachedNamed(answer.note, answer.attached) } : { ...answer, other: withAttachedNamed(answer.other, answer.attached) };
}

/** What is attached to these answers, for the message that brings them. */
export const answersAttached = (answers: ChatUserQuestionAnswers | undefined): ReturnType<typeof attachedTogether> => attachedTogether(Object.values(answers ?? {}).map(({ attached }) => attached));

/** The allow's input for Claude Code: what it asked, with her answers in
 *  its own shape (keyed by the question's text as it asked it). */
export function claudeAnsweredToolInput(toolInput: unknown, set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers): Record<string, unknown> {
  const input = asRecord(toolInput) ?? {};
  const asked = Array.isArray(input.questions) ? input.questions : [];
  const answerMap: Record<string, string> = {};
  const annotations: Record<string, { notes: string }> = {};
  set.questions.forEach((question, index) => {
    const answer = inWords(answers[question.id]);
    const key = asRecord(asked[index])?.question;
    if (!answer || typeof key !== "string") return;
    const words = [...answer.selected, ...(answer.other ? [answer.other] : [])].join(", ");
    if (words) answerMap[key] = words;
    if (answer.note) annotations[key] = { notes: answer.note };
  });
  return { ...input, answers: answerMap, ...(Object.keys(annotations).length > 0 ? { annotations } : {}) };
}

// ---- Antigravity ----------------------------------------------------------

/** agy's ask_question input (agy 1.5.21): `{ questions: [{ question,
 *  options: [strings], is_multi_select }] }`; her own words are offered as
 *  its next prompt is free text. */
export function antigravityUserQuestionFromInput(input: unknown): ChatUserQuestionSet {
  return questionSet(asRecord(input)?.questions, (item, index) => {
    const question = text(item.question, MAX_QUESTION);
    if (!question) return undefined;
    return { id: `q${index + 1}`, question, options: options(item.options), multiSelect: item.is_multi_select === true, allowsOther: true };
  });
}

// ---- Codex ----------------------------------------------------------------

export function codexUserQuestionFromParams(params: unknown): ChatUserQuestionSet {
  return questionSet(asRecord(params)?.questions, (item) => {
    const question = text(item.question, MAX_QUESTION);
    // Codex's own id goes back with her answer: kept exactly, never cut.
    const id = typeof item.id === "string" && item.id.trim() && item.id.length <= USER_QUESTION_ID_MAX_CHARS ? item.id : undefined;
    if (!question || !id) return undefined;
    const header = text(item.header, MAX_HEADER);
    const offered = options(item.options);
    return {
      id,
      ...(header ? { header } : {}),
      question,
      options: offered,
      multiSelect: false,
      // A question without options takes her words only.
      allowsOther: item.isOther === true || offered.length === 0,
      ...(item.isSecret === true ? { secret: true } : {})
    };
  });
}

export function codexUserInputResponse(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers): { answers: Record<string, { answers: string[] }> } {
  const result: Record<string, { answers: string[] }> = {};
  for (const question of set.questions) {
    const answer = inWords(answers[question.id]);
    if (!answer) continue;
    result[question.id] = {
      answers: [...answer.selected, ...(answer.other ? [answer.other] : []), ...(answer.note ? [`user_note: ${answer.note}`] : [])]
    };
  }
  return { answers: result };
}

/** Codex's request answered with nothing: the card was cancelled. */
export const CODEX_USER_INPUT_UNANSWERED = { answers: {} } as const;

// ---- Grok -----------------------------------------------------------------

/** Grok's request params, sent bare or wrapped in `{ method, params }`. */
function grokParams(params: unknown): Record<string, unknown> | undefined {
  const value = asRecord(params);
  return value && !Array.isArray(value.questions) && asRecord(value.params) ? asRecord(value.params) : value;
}

export function grokUserQuestionFromParams(params: unknown): ChatUserQuestionSet {
  return questionSet(grokParams(params)?.questions, (item, index) => {
    const question = text(item.question, MAX_QUESTION);
    if (!question) return undefined;
    return {
      id: `q${index + 1}`,
      question,
      options: options(item.options),
      multiSelect: item.multiSelect === true,
      allowsOther: true
    };
  });
}

export function grokAskUserQuestionResponse(params: unknown, set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers): Record<string, unknown> {
  const asked = grokParams(params)?.questions;
  const list = Array.isArray(asked) ? asked : [];
  const answerMap: Record<string, string[]> = {};
  const annotations: Record<string, { notes: string }> = {};
  set.questions.forEach((question, index) => {
    const answer = inWords(answers[question.id]);
    const key = asRecord(list[index])?.question;
    // A note alone answers nothing in Grok's shape: the question is left
    // unanswered, not given as "Other".
    if (!answer || typeof key !== "string" || (answer.selected.length === 0 && !answer.other)) return;
    // Her own words go as Grok's "Other", the words as its notes.
    answerMap[key] = answer.selected.length > 0 ? answer.selected : ["Other"];
    const notes = [answer.other, answer.note].filter((item): item is string => Boolean(item)).join("\n");
    if (notes) annotations[key] = { notes };
  });
  return { outcome: "accepted", answers: answerMap, ...(Object.keys(annotations).length > 0 ? { annotations } : {}) };
}

export const GROK_ASK_USER_QUESTION_CANCELLED = { outcome: "cancelled" } as const;

// ---- answers --------------------------------------------------------------

const ANSWER_NOT_READ = "This answer could not be read.";

function answerText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(ANSWER_NOT_READ);
  return text(value, USER_QUESTION_ANSWER_MAX_CHARS);
}

/** Her answers as the card takes them: only questions it asked, only
 *  options each offered (in the card's order), her own words only where
 *  the question takes them, one answer for a single-choice question, and at
 *  least one question answered. Throws with why otherwise. */
export function normalizeUserQuestionAnswers(set: ChatUserQuestionSet, raw: unknown): ChatUserQuestionAnswers {
  const value = asRecord(raw);
  if (!value) throw new Error(ANSWER_NOT_READ);
  const result: ChatUserQuestionAnswers = {};
  for (const [id, item] of Object.entries(value)) {
    const question = set.questions.find((candidate) => candidate.id === id);
    if (!question) throw new Error("This answer is for a question the card did not ask.");
    const answer = asRecord(item);
    if (!answer) throw new Error(ANSWER_NOT_READ);
    const picked = answer.selected ?? [];
    if (!Array.isArray(picked) || picked.some((label) => typeof label !== "string")) throw new Error(ANSWER_NOT_READ);
    const selected = question.options.map((choice) => choice.label).filter((label) => picked.includes(label));
    if (selected.length !== new Set(picked).size) throw new Error(`"${question.question.slice(0, 80)}" has no such option.`);
    const other = answerText(answer.other);
    const note = answerText(answer.note);
    const attached = question.secret ? undefined : storedAttached(answer.attached);
    if (other && !question.allowsOther) throw new Error(`"${question.question.slice(0, 80)}" takes one of its options only.`);
    if (attached && selected.length === 0 && !question.allowsOther) throw new Error(`"${question.question.slice(0, 80)}" takes one of its options only.`);
    if (!question.multiSelect && selected.length + (other ? 1 : 0) > 1) throw new Error(`"${question.question.slice(0, 80)}" takes one answer.`);
    // A note goes with an answer, as on the cards: alone it answers nothing
    // (Grok's and Codex's shapes have no place for it).
    if (selected.length === 0 && !other && !attached) {
      if (note) throw new Error(`"${question.question.slice(0, 80)}": pick an option or write an answer; a note goes with one.`);
      continue;
    }
    result[id] = { selected, ...(other ? { other } : {}), ...(note ? { note } : {}), ...(attached ? { attached } : {}) };
  }
  if (Object.keys(result).length === 0) throw new Error("Answer at least one question.");
  return result;
}

/** The answers the card keeps: a secret question's words are dropped. */
export function keptUserQuestionAnswers(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers): ChatUserQuestionAnswers {
  const kept: ChatUserQuestionAnswers = {};
  for (const [id, answer] of Object.entries(answers)) {
    const secret = set.questions.find((question) => question.id === id)?.secret === true;
    if (!secret || (!answer.other && !answer.note)) {
      kept[id] = answer;
      continue;
    }
    const { other: _other, note: _note, ...rest } = answer;
    kept[id] = { ...rest, hidden: true };
  }
  return kept;
}

/** One answer in words: the options, her words in quotes, a hidden one. */
export function userQuestionAnswerText(answer: ChatUserQuestionAnswer | undefined): string {
  if (!answer) return "not answered";
  const parts = [...answer.selected, ...(answer.other ? [`"${answer.other}"`] : []), ...(answer.hidden ? ["(hidden)"] : [])];
  const files = attachedNames(answer.attached);
  const words = parts.join(", ") || (files ? `attached: ${files}` : "no option picked");
  const more = [...(answer.note ? [`note: ${answer.note}`] : []), ...(files && parts.length > 0 ? [`attached: ${files}`] : [])];
  return more.length > 0 ? `${words} (${more.join("; ")})` : words;
}

/** Her answers in one line: each question (by its chip) and its answer. */
export function userQuestionAnswersSummary(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers | undefined): string {
  return set.questions
    .filter((question) => answers?.[question.id])
    .map((question) => {
      const label = question.header ?? question.question;
      return `${label.length > 60 ? `${label.slice(0, 59)}…` : label}: ${userQuestionAnswerText(answers?.[question.id])}`;
    })
    .join("; ");
}
