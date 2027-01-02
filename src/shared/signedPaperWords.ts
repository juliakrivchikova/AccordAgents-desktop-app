import { artifactReference } from "./artifacts";
import type { ChatUserQuestion } from "./types";

/** The answers of the card that asks which changes of a signed paper need the User's approval first (signedPaperQuestion.ts). */
export const ONLY_LOCKED_CHANGES = "Only locked text and new decisions";
export const EVERY_CHANGE = "Every change";
export const NO_CHANGES = "None";

/** What it asks, about the paper she signed: by its name, or by a link to it. */
export const signedPaperAsks = (paper: string): string =>
  `You signed ${paper}. If it has to change while I work, which changes need your approval first?\n\nWhile you decide, I keep working on everything else.`;

/** The same question with the paper it names as a link to it, for LinkedText; undefined when it names none. Words another version of the app put there stay as they came. */
export const linkedQuestion = ({ question, paper }: Pick<ChatUserQuestion, "question" | "paper">): string | undefined =>
  (paper && question === signedPaperAsks(paper.name) ? signedPaperAsks(artifactReference(paper.artifactId, paper.name)) : undefined);
