import { type AppText, appSentence } from "./i18n/appText";
import { allowedWordings } from "./lockedChange";
import { approvedText } from "./lockedPieces";
import { publishBlockers, type PaperAsRead } from "./paperStatus";
import type { PaperBlocker } from "./types";

/** What of the User's on a paper the paper itself does not hold. */
export interface HersOnPaper {
  /** Her comments that wait to be sent. */
  unsentComments?: number;
  /** The ones she is only writing. */
  begunComments?: number;
  /** New answers she is giving to questions that have one. */
  begunAnswers?: number;
  /** Sent, and not taken off by the member they went to. */
  openComments?: number;
  /** She changed its text and has not saved it. */
  isEdited?: boolean;
}

export interface PaperProgress {
  /** How much of its text she approved and locked. */
  percent: number;
  /** What there is still to do until 100. */
  left: AppText[];
  /** Nothing waits, or only what of hers has not gone anywhere: a comment or an answer that is not sent, an edit that is not saved. Given up, the paper is as it was. */
  isDone: boolean;
}

/** What a paper's progress is worked out from. `isNewest`: its newest text; an older one is done with, whatever waits in the paper now. */
export interface PaperAtHand extends PaperAsRead, HersOnPaper {
  isNewest: boolean;
}

const LEFT: Record<PaperBlocker["kind"], (count: number) => AppText> = {
  change: (count) => appSentence(`${count} change to accept or decline`),
  question: (count) => appSentence(`${count} ${count === 1 ? "question" : "questions"}`),
  "locked-text": (count) => appSentence(`${count} ${count === 1 ? "change" : "changes"} to locked text`),
  picture: (count) => appSentence(`${count} ${count === 1 ? "picture" : "pictures"} missing`),
  "unsent-answer": (count) => appSentence(`${count} ${count === 1 ? "answer" : "answers"} not sent`)
};

/**
 * How far the User is with a paper, everywhere it is said. 100 only once all
 * of its text is approved and nothing in the paper waits, for her or for a
 * member (the User, 2027-01-02); until then 99 at most, with what is left. Undefined while none of its text
 * is approved.
 */
export function paperProgress({ isNewest, change, unsentComments = 0, begunComments = 0, begunAnswers = 0, openComments = 0, isEdited = false, ...paper }: PaperAtHand): PaperProgress | undefined {
  const approved = approvedText(paper.content, paper.locks);
  if (!approved) return undefined;
  const { percent, places } = approved;
  const blockers = publishBlockers({ ...paper, ...(isNewest ? { change } : {}) }, "member").map(({ kind }) => kind);
  const [unsent, sent] = isNewest ? [unsentComments + begunComments, openComments] : [0, 0];
  // A change of a whole lock she has let through is its member's to make: until then the old words stand there.
  const unmade = Array.from(allowedWordings(paper.locks, paper.decisions), () => "locked-text" as const);
  const waits = [...blockers, ...unmade, ...Array.from({ length: isNewest ? begunAnswers : 0 }, () => "unsent-answer" as const)];
  const left = [
    ...(places ? [appSentence(`${places} ${places === 1 ? "place" : "places"} not locked`)] : []),
    ...[...new Set(waits)].map((kind) => LEFT[kind](waits.filter((other) => other === kind).length)),
    ...(unsent ? [appSentence(`${unsent} ${unsent === 1 ? "comment" : "comments"} not sent`)] : []),
    ...(sent ? [appSentence(`${sent} ${sent === 1 ? "comment" : "comments"} not handled yet`)] : []),
    ...(isNewest && isEdited ? ["your edit is not saved" as const] : [])
  ];
  return { percent: left.length ? Math.min(99, percent) : percent, left, isDone: places + unmade.length + sent === 0 && blockers.every((kind) => kind === "unsent-answer") };
}
