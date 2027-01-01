import { artifactRevision, type ArtifactRevision } from "../../main/services/artifactRevisions";
import type { ArtifactRecord } from "../../main/services/artifactStore";
import { validateContent } from "../../main/services/artifacts/validation";
import { artifactMemberLabel, artifactReference } from "../../shared/artifacts";
import { withoutRequest, withPieceMade } from "../../shared/askedPiece";
import { allowsLockedChange, askedDecisions, askedLockOf, letsPieceChange, madeChangeAnswer } from "../../shared/lockedChange";
import type { ArtifactDecision, ArtifactLock, DecisionComment, LockedChangeOutcome, LockedPieceAsked } from "../../shared/types";

/** The note of a version the server made. */
const MADE_NOTE = "allowed change of locked text";

/** What came of the changes of locked text that the User's answers let through. */
export interface AllowedChanges {
  /** The versions they are in, each after the one before it. */
  revisions: ArtifactRevision[];
  decisions: ArtifactDecision[];
  locks: ArtifactLock[];
  /** By the answer's id. */
  outcomes: Record<string, LockedChangeOutcome>;
  /** What the chat says of each version, and of each change that is in none. */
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
 * changes with them. The changes one member asked for make one version of
 * its. Nothing when the answers are about no piece. `decisions`: with the
 * answers in them. Locked text that one member asks to change whole stays
 * that member's to change (allowedWordings).
 */
export function allowedChanges(
  record: ArtifactRecord, head: ArtifactRevision, decisions: ArtifactDecision[] | undefined, answers: readonly DecisionComment[], given: { at: string; messageId: string }
): AllowedChanges | undefined {
  const { locks: known = [], name } = record;
  const [outcomes, lines, revisions]: [AllowedChanges["outcomes"], string[], ArtifactRevision[]] = [{}, [], []];
  const reference = artifactReference(record.id, name);
  const failed = ({ id }: DecisionComment, problem: string, by?: string): void => {
    outcomes[id] = { problem };
    lines.push(notMadeLine(reference, problem, by));
  };
  const allowed = answers.flatMap((answer): Allowed[] => {
    const asked = pieceOf(known, answer);
    if (asked) return allowsLockedChange(answer.place) ? [{ answer, asked }] : [];
    // Another answer of hers let it through before this one came.
    const made = madeChangeAnswer(known, answer.place);
    if (made) outcomes[answer.id] = { version: made.version };
    else if (letsPieceChange(answer) && !askedLockOf(known, answer.place)) failed(answer, NOT_ASKED);
    return [];
  });
  let [base, locks] = [head, known];
  for (const by of new Set(allowed.map(({ asked }) => asked.by))) {
    const version = base.version + 1;
    let { content } = base;
    const made: DecisionComment[] = [];
    for (const { answer, asked } of allowed.filter((item) => item.asked.by === by)) {
      const { confirmation } = answer;
      const next = withPieceMade(content, locks, asked.id, { version, ...given, ...(confirmation ? { confirmation } : {}) });
      const problem = next ? validateContent(next.content) : "that text is written differently now";
      if (next && !problem) {
        ({ content, locks } = next);
        made.push(answer);
      } else {
        locks = withoutRequest(locks, asked.id);
        failed(answer, problem!, by);
      }
    }
    if (made.length === 0) continue;
    base = artifactRevision({
      artifactId: record.id, version, baseVersionEventId: base.versionEventId, content, author: by, note: MADE_NOTE, createdAt: given.at
    });
    revisions.push(base);
    for (const { id } of made) outcomes[id] = { version };
    lines.push(`${artifactMemberLabel(by)} revised ${reference} · v${version} — ${MADE_NOTE}`);
  }
  if (Object.keys(outcomes).length === 0) return undefined;
  return { revisions, locks, decisions: askedDecisions(base.content, locks, decisions), outcomes, lines };
}

const NOT_ASKED = "nobody asks for it any more";

const notMadeLine = (reference: string, problem: string, by?: string): string =>
  `The change of locked text allowed in ${reference} was not made: ${problem.replace(/\.$/, "")}.${by ? ` ${artifactMemberLabel(by)} has to ask again.` : ""}`;

/** The same for a paper that takes no changes now: deleted, archived or back in drafts. */
export function changesNotMade(answers: readonly DecisionComment[], problem: string): Pick<AllowedChanges, "outcomes" | "lines"> {
  const allowed = answers.filter(letsPieceChange);
  return {
    outcomes: Object.fromEntries(allowed.map(({ id }) => [id, { problem }])),
    lines: allowed.map(({ place }) => notMadeLine(artifactReference(place.artifactId, place.name), problem))
  };
}
