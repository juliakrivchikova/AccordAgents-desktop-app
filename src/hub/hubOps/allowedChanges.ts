import { validateContent } from "../../main/services/artifacts/validation";
import { inDraft, type PaperAt, withLocks, withText } from "../../main/services/artifacts/paperMoves";
import { artifactReference, artifactMemberLabel } from "../../shared/artifacts";
import { withoutRequest, withPieceMade } from "../../shared/askedPiece";
import { ALLOWED_CHANGE_NOTE, allowsLockedChange, askedDecisions, askedLockOf, letsPieceChange, madeChangeAnswer } from "../../shared/lockedChange";
import type { ArtifactLock, DecisionComment, LockedPieceAsked } from "../../shared/types";

/** What came of the changes of locked text that the User's answers let through. */
export interface AllowedChanges {
  /** The paper with them in its Draft. */
  at: PaperAt;
  /** The answers whose change is in it, by the member that asked for it. */
  made: { by: string; ids: string[] }[];
  /** Their requests, in the order the changes were made. */
  requests: string[];
  /** Those whose change was made before this message, by the answer's id. */
  earlier: Record<string, { version: number; draft?: true }>;
  /** Why a change is in no text, by the answer's id. */
  problems: Record<string, { problem: string }>;
  /** What the chat says of those. */
  lines: string[];
}

interface Allowed { answer: DecisionComment; asked: LockedPieceAsked }

const pieceOf = (locks: readonly ArtifactLock[] | undefined, { place }: DecisionComment): LockedPieceAsked | undefined => {
  const id = askedLockOf(locks, place)?.asked.id;
  return locks?.flatMap(({ asks }) => asks ?? []).find((ask) => ask.id === id);
};

/**
 * Puts the pieces of locked text that `answers` let change in their places,
 * word for word as she allowed them: no member writes them, so nothing else
 * changes with them. They are one change of the Draft, whoever asked. Nothing
 * when the answers are about no piece. `before`: the paper with the answers
 * in it. Locked text that one member asks to change whole stays that
 * member's to change (allowedWordings).
 */
export function allowedChanges(before: PaperAt, answers: readonly DecisionComment[], given: { at: string; messageId: string }): AllowedChanges | undefined {
  const { record: { id, name, headVersion, paper, locks: known = [] } } = before;
  const reference = artifactReference(id, name);
  const [earlier, problems, lines]: [AllowedChanges["earlier"], AllowedChanges["problems"], string[]] = [{}, {}, []];
  const failed = (answer: DecisionComment, problem: string, by?: string): void => {
    problems[answer.id] = { problem };
    lines.push(notMadeLine(reference, problem, by));
  };
  const allowed = answers.flatMap((answer): Allowed[] => {
    const asked = pieceOf(known, answer);
    if (asked) return allowsLockedChange(answer.place) ? [{ answer, asked }] : [];
    // Another answer of hers let it through before this one came.
    const done = madeChangeAnswer(known, answer.place);
    if (done) earlier[answer.id] = { version: done.version, ...(paper.head === "draft" && done.version === headVersion ? { draft: true as const } : {}) };
    else if (letsPieceChange(answer) && !askedLockOf(known, answer.place)) failed(answer, NOT_ASKED);
    return [];
  });
  const made = new Map<string, string[]>();
  const requests: string[] = [];
  let at = before;
  let [content, locks] = [before.head.content, known];
  for (const { answer, asked } of allowed) {
    at = inDraft(at, asked.by, given.at);
    const { confirmation } = answer;
    const next = withPieceMade(content, locks, asked.id, { version: at.record.headVersion, base: before.from.head, ...given, ...(confirmation ? { confirmation } : {}) });
    const problem = next ? validateContent(next.content) : "that text is written differently now";
    if (next && !problem) {
      ({ content, locks } = next);
      made.set(asked.by, [...made.get(asked.by) ?? [], answer.id]);
      requests.push(asked.id);
    } else {
      locks = withoutRequest(locks, asked.id);
      failed(answer, problem!, asked.by);
    }
  }
  if (allowed.length === 0 && Object.keys(earlier).length + Object.keys(problems).length === 0) return undefined;
  const decisions = askedDecisions(content, locks, at.record.decisions);
  const author = [...made.keys()].at(-1);
  return {
    at: author === undefined ? withLocks(at, locks, decisions) : withText(at, { content, author, note: ALLOWED_CHANGE_NOTE, locks, decisions }, given.at),
    made: [...made].map(([by, ids]) => ({ by, ids })), requests, earlier, problems, lines
  };
}

const NOT_ASKED = "nobody asks for it any more";

const notMadeLine = (reference: string, problem: string, by?: string): string =>
  `The change of locked text allowed in ${reference} was not made: ${problem.replace(/\.$/, "")}.${by ? ` ${artifactMemberLabel(by)} has to ask again.` : ""}`;

/** The same for a paper that takes no changes now: deleted, archived or back in drafts. */
export function changesNotMade(answers: readonly DecisionComment[], problem: string): Pick<AllowedChanges, "problems" | "lines"> {
  const allowed = answers.filter(letsPieceChange);
  return {
    problems: Object.fromEntries(allowed.map(({ id }) => [id, { problem }])),
    lines: allowed.map(({ place }) => notMadeLine(artifactReference(place.artifactId, place.name), problem))
  };
}
