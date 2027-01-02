import { fenceEnd, openingFence } from "./codeFence";
import { markdownBlocks, type MarkdownBlock } from "./markdownBlocks";
import { fileNameKey, namesMeant } from "./fileNames";
import { placedInline } from "./markdownInline";
import type { ArtifactDecision, DecisionAnswer, DecisionCard, DecisionComment, DecisionOption, DecisionPlace } from "./types";

/**
 * A question to the User that stands in a paper, right under the text it is
 * about: a code block of this language in the paper's own markdown. So it
 * moves, is compared and is kept with every version as the text is, and a
 * program that does not draw it still shows it readable.
 *
 *     ```decision
 *     id: format
 *     question: Which format should a chat be saved in?
 *     option: Markdown and a folder of images | Reads in GitHub and in any editor
 *     option: One HTML file | Looks like the chat, with the images inside
 *     recommended: 1
 *     ```
 *
 * An option she has to see before she picks it ends with a picture of the
 * paper: `option: A bar at the bottom | Always in sight | ![bar](bar.png)`. It
 * stands in the option's own line, for an app from before shows a question with
 * a line it does not know as code, with nothing to answer.
 *
 * What the User answered is not in the text: it is the paper's own field
 * (ArtifactDecision), written by the server.
 */
export const DECISION_CARD_LANGUAGE = "decision";

const OPTIONS_MAX = 12;
const WORDS_MAX = 2_000;
const FIELD = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/s;

/** "Label | what it means", as an option is written in a card and in a chat's choice. */
export function choiceOptionText(value: string): DecisionOption {
  const [label = "", ...rest] = value.split(/\s+\|\s+/);
  const description = rest.join(" | ").trim();
  return { label: label.trim(), ...(description ? { description } : {}) };
}

/** An option of a paper's question: its words, and its picture wherever in the line it stands. */
function optionOf(value: string): DecisionOption | string {
  const pictures = value.includes("![") ? placedInline(value, { pictures: true }).flatMap((node) => (node.type === "picture" ? [node] : [])) : [];
  const [picture] = pictures;
  if (!picture) return choiceOptionText(value);
  if (pictures.length > 1) return `an option shows one picture, and "${value.slice(0, 80)}" has ${pictures.length}`;
  const words = `${value.slice(0, picture.at)}${value.slice(picture.end)}`.split(/(?:^|\s+)\|(?=\s|$)/).map((part) => part.trim()).filter(Boolean);
  return { ...choiceOptionText(words.join(" | ")), picture: picture.name };
}

/** A card's block read, or what is wrong with it, for the agent that wrote it. */
function readCard(content: string): DecisionCard | string {
  const card: DecisionCard = { id: "", question: "", options: [] };
  let recommended: string | undefined;
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    const [, name = "", value = ""] = FIELD.exec(line) ?? [];
    if (value.length > WORDS_MAX) return `a line is longer than ${WORDS_MAX} characters`;
    switch (name.toLowerCase()) {
      case "id": card.id = value; break;
      case "question": card.question = value; break;
      case "option": {
        const option = optionOf(value);
        if (typeof option === "string") return option;
        card.options.push(option);
        break;
      }
      case "recommended": recommended = value; break;
      default: return `the line "${line.trim().slice(0, 80)}" is none of id, question, option, recommended`;
    }
  }
  if (!/^\S{1,64}$/.test(card.id)) return "it needs an id: a short word of its own, without spaces";
  if (!card.question) return "it needs a question";
  if (card.options.length < 2 || card.options.length > OPTIONS_MAX) return `it needs 2 to ${OPTIONS_MAX} options, each on its own line`;
  const labels = card.options.map(({ label }) => label);
  if (labels.some((label) => !label) || new Set(labels).size < labels.length) return "every option needs a label of its own, in words";
  // However each is written: in the viewer one file would be one option.
  const pictures = card.options.flatMap(({ picture }) => (picture ? fileNameKey(namesMeant(picture)[2]) : []));
  if (new Set(pictures).size < pictures.length) return "two options show the same picture";
  if (recommended) {
    const index = /^\d+$/.test(recommended) ? Number(recommended) - 1 : labels.indexOf(recommended);
    if (!card.options[index]) return `recommended names no option: give its number (1 to ${labels.length}) or its label`;
    card.recommended = index;
  }
  return card;
}

/** The card a block is, when it is one. */
export function decisionCardOf(block: MarkdownBlock): DecisionCard | undefined {
  if (block.type !== "code" || block.language !== DECISION_CARD_LANGUAGE) return undefined;
  const card = readCard(block.content);
  return typeof card === "string" ? undefined : card;
}

/** The cards of a paper, top to bottom. */
export const decisionCards = (content: string): DecisionCard[] => markdownBlocks(content).flatMap((block) => decisionCardOf(block) ?? []);

/** Why a paper's cards cannot be asked as they are written. */
export function decisionCardsProblem(content: string): string | undefined {
  const seen = new Set<string>();
  const problemIn = (blocks: readonly MarkdownBlock[], quoted: boolean): string | undefined => {
    for (const block of blocks) {
      if (block.type === "quote") {
        const problem = problemIn(block.blocks, true);
        if (problem) return problem;
      }
      if (block.type !== "code" || block.language !== DECISION_CARD_LANGUAGE) continue;
      const card = readCard(block.content);
      const fault = typeof card === "string" ? card : quoted ? "it stands inside a quote" : seen.has(card.id) ? "another card has the same id" : undefined;
      if (fault) return `The \`${DECISION_CARD_LANGUAGE}\` card${typeof card === "string" ? "" : ` "${card.id}"`} cannot be asked: ${fault}.`;
      seen.add((card as DecisionCard).id);
    }
    return undefined;
  };
  return problemIn(markdownBlocks(content), false);
}

const OPTION_LINE = /^\s*option\s*:\s*\S/i;

/** Whether the example of a question in a block ends that block: then what stands after it, a real question too, becomes code. */
const isEndedByExample = (block: MarkdownBlock): boolean => {
  const lines = block.type === "code" && block.language !== DECISION_CARD_LANGUAGE ? block.content.split("\n") : [];
  return lines.some((line, at) => {
    const fence = openingFence(line);
    return fence?.language === DECISION_CARD_LANGUAGE && fenceEnd(lines, at + 1, fence) === lines.length;
  });
};

/** What an agent is told that wrote a question's lines without the block around them (Haiku did, 2026-12-31): the User would see plain text and nothing to press. */
export function looseOptionsProblem(content: string): string | undefined {
  const blocks = markdownBlocks(content);
  if (blocks.some(isEndedByExample)) {
    return "An example of a question ends the code block it stands in, so what comes after it reads as code. Open and close the block around the example with more backticks than the example has.";
  }
  const loose = blocks.some((block) =>
    (block.type === "paragraph" ? block.lines : block.type === "ul" || block.type === "ol" ? block.items : []).filter((line) => OPTION_LINE.test(line)).length > 1);
  return loose
    ? `The options of a question stand in the paper as plain text, so User has no card to answer. Write each question as a block of its own, fences included (an example goes in another code block, opened and closed with more backticks):\n\`\`\`${DECISION_CARD_LANGUAGE}\nid: a-short-word\nquestion: …\noption: … | what it means\noption: … | what it means\nrecommended: 1\n\`\`\``
    : undefined;
}

/** Whether an answer still answers the card: her own words do while the question is the same. */
export const isAnswerTo = (card: DecisionCard, question: string, { option }: Pick<DecisionAnswer, "option">): boolean =>
  card.question === question && (option === undefined || card.options.some(({ label }) => label === option));

/** The questions of these cards with what is answered of them already. */
export function decisionsOf(cards: readonly DecisionCard[], known: readonly ArtifactDecision[] | undefined): ArtifactDecision[] {
  return cards.map(({ id, question }, index) => {
    const before = known?.find((decision) => decision.id === id);
    const answers = (answer: DecisionAnswer | undefined): boolean => answer !== undefined && isAnswerTo(cards[index]!, before!.question, answer);
    const sent = answers(before?.sent) ? { sent: before!.sent! } : {};
    return { id, question, ...(answers(before?.answer) ? { answer: before!.answer!, ...sent } : {}) };
  });
}

/** The questions once the User answers one of them; undefined when these cards
 *  no longer ask it as she answered it. */
export function decisionsWith(
  cards: readonly DecisionCard[], known: readonly ArtifactDecision[] | undefined, { decisionId, question }: Pick<DecisionPlace, "decisionId" | "question">, answer: DecisionAnswer | undefined
): ArtifactDecision[] | undefined {
  const card = cards.find(({ id }) => id === decisionId);
  if (!card || (answer && !isAnswerTo(card, question, answer))) return undefined;
  return decisionsOf(cards, known).map((decision) => (decision.id === decisionId ? { id: decision.id, question: decision.question, ...(answer ? { answer } : {}) } : decision));
}

/** What its member knows of her answer: the last one she sent. */
export const sentAnswer = ({ answer, sent }: Pick<ArtifactDecision, "answer" | "sent">): DecisionAnswer | undefined => (answer?.unsent ? sent : answer);

/** The questions once she picks an answer to one of them, or takes her pick back (`undefined`): its member is not told. The answer she sent before is hers again when she picks it again. */
export function decisionsPicked(decisions: readonly ArtifactDecision[], decisionId: string, pick: AnswerWords | undefined, at: string): ArtifactDecision[] {
  return decisions.map((decision) => {
    if (decision.id !== decisionId) return decision;
    const { id, question } = decision;
    const sent = sentAnswer(decision);
    if (!pick || (sent && answerText(sent) === answerText(pick))) return { id, question, ...(sent ? { answer: sent } : {}) };
    return { id, question, answer: { ...pick, at, messageId: "", unsent: true }, ...(sent ? { sent } : {}) };
  });
}

/** What she said, without when and where. */
export type AnswerWords = Pick<DecisionAnswer, "option" | "words" | "why">;

/** Between an option and what she wrote about it: it reads in one line of a list too. */
const WHY = ":\n\n";

/** An answer as one text, which a program that knows no `why` shows whole. */
export const answerText = ({ option, words = "", why = "" }: AnswerWords): string => (option === undefined ? words : why.trim() ? `${option}${WHY}${why.trim()}` : option);

/** What the User's answer says. */
export function answerWords({ place: { option }, text }: Pick<DecisionComment, "place" | "text">): AnswerWords {
  if (!option) return { words: text };
  const why = text.startsWith(`${option.label}${WHY}`) ? text.slice(option.label.length + WHY.length) : "";
  return { option: option.label, ...(why ? { why } : {}) };
}

/** What she wrote herself in an answer: all of it, or what she would change instead of a change of locked text. */
export function typedIn(answer: Pick<DecisionComment, "place" | "text">): string {
  const { why = "", words = "" } = answerWords(answer);
  return why.trim() || words.trim();
}

/** An answer as the paper keeps it. */
export const answerOf = (comment: DecisionComment, messageId: string): DecisionAnswer =>
  ({ ...answerWords(comment), at: comment.createdAt, messageId, ...(comment.confirmation ? { confirmation: comment.confirmation } : {}) });

/** Which of two answers to one question stands: what the paper keeps, or what
 *  she sent and the device's copy of the paper may not have yet. */
export const laterAnswer = (kept: DecisionAnswer | undefined, sent: DecisionAnswer | undefined): DecisionAnswer | undefined =>
  sent && (!kept || sent.at > kept.at) ? sent : kept;

/** Whether two cards ask the same thing. */
export const sameCard = (one: DecisionCard, other: DecisionCard | undefined): boolean =>
  other?.question === one.question && other.options.length === one.options.length &&
  one.options.every(({ label, description, picture }, index) => {
    const same = other.options[index]!;
    return same.label === label && same.description === description && same.picture === picture;
  });

/** The questions that stand in both texts under one id and ask something else in the second. */
export function questionsReworded(before: string, after: readonly DecisionCard[]): string[] {
  return decisionCards(before).filter((card) => {
    const now = after.find(({ id }) => id === card.id);
    return now !== undefined && !sameCard(card, now);
  }).map(({ question }) => question);
}

export const openDecisionCount = (decisions: readonly ArtifactDecision[] | undefined): number => (decisions ?? []).filter(({ answer }) => !answer).length;
