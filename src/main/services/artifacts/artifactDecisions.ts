import type { ArtifactDecision, ArtifactLock, ArtifactResult, RemovedQuestion } from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { answerText, decisionCards, decisionCardsProblem, decisionsOf, questionsReworded } from "../../../shared/decisionCards";
import { askedDecisions } from "../../../shared/lockedChange";
import type { ArtifactRecord } from "../artifactStore";
import { fail, invalid, ok } from "./results";

/** The questions a first version asks the User, or why they cannot be asked. */
export function firstDecisions(content: string): ArtifactResult<ArtifactDecision[]> {
  const problem = decisionCardsProblem(content);
  return problem ? invalid(problem) : ok(decisionsOf(decisionCards(content), undefined));
}

export interface CarriedDecisions {
  decisions: ArtifactDecision[];
  /** Those she had answered and the new text does not ask any more. */
  removed: RemovedQuestion[];
}

/** The questions of a new text (`locks`: as it keeps them) with what the User
 *  answered already, or why that text is not accepted: a member never changes
 *  a question it asked, or her answer would stand under one she never saw (the
 *  User, 2026-12-31). It takes the question out and asks another one. */
export function carriedDecisions(
  record: ArtifactRecord, actor: string, before: string, after: string, locks: readonly ArtifactLock[], at: string
): ArtifactResult<CarriedDecisions> {
  const problem = decisionCardsProblem(after);
  if (problem) return invalid(problem);
  const cards = decisionCards(after);
  const taken = new Set(record.paper?.removed?.map(({ id }) => id));
  const reworded = actor === ARTIFACT_USER_MEMBER ? [] : [...questionsReworded(before, cards), ...cards.filter(({ id }) => taken.has(id)).map(({ question }) => question)];
  if (reworded.length > 0) {
    return fail({
      code: "decision_made",
      message: `Nothing was saved: "${record.name}" has asked User another question, or other options, under the same id:\n${reworded.map((question) => `- "${question}"`).join("\n")}\n` +
        "A question is never changed. Put its card back exactly as it was, or take it out and ask in a new card with an id of its own."
    });
  }
  const isAsked = new Set(cards.map(({ id }) => id));
  const gone = new Set(decisionCards(before).filter(({ id }) => !isAsked.has(id)).map(({ id }) => id));
  const removed = actor === ARTIFACT_USER_MEMBER ? [] : (record.decisions ?? []).flatMap(({ id, question, answer }) =>
    (answer && gone.has(id) ? [{ id, question, answer: answerText(answer), by: actor, at }] : []));
  return ok({ decisions: askedDecisions(after, locks, record.decisions), removed });
}

/** What the paper's card in the chat says of the questions a member took out that she had answered. */
export const sayRemoved = (removed: readonly RemovedQuestion[]): string =>
  removed.map(({ question, answer }) => `Removed the question "${question}", which you answered "${answer.replace(/\s+/g, " ").trim()}".`).join(" ");
