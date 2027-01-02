import type { ArtifactDecision, ArtifactLock, ArtifactResult, DecisionCard, RemovedQuestion } from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { answerText, decisionCards, decisionCardsProblem, decisionsOf, questionsReworded, sameCard } from "../../../shared/decisionCards";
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
  /** All of them that are out of this Draft now; none when there are none. */
  out: RemovedQuestion[] | undefined;
}

/** The questions of a new text (`locks`: as it keeps them) with what the User
 *  answered already, or why that text is not accepted: a member never changes
 *  a question it asked, or her answer would stand under one she never saw (the
 *  User, 2026-12-31). It takes the question out and asks another one. One it
 *  took out comes back only word for word, with the answer it had. */
export function carriedDecisions(
  record: ArtifactRecord, actor: string, before: string, after: string, locks: readonly ArtifactLock[], at: string
): ArtifactResult<CarriedDecisions> {
  const problem = decisionCardsProblem(after);
  if (problem) return invalid(problem);
  const cards = decisionCards(after);
  const stood = decisionCards(before);
  const taken = (record.paper?.removed ?? []).filter(({ id }) => !stood.some((card) => card.id === id));
  const now = ({ id }: RemovedQuestion): DecisionCard | undefined => cards.find((card) => card.id === id);
  const back = taken.filter((question) => question.was && now(question) && sameCard(question.was.card, now(question)));
  const reworded = actor === ARTIFACT_USER_MEMBER ? []
    : [...questionsReworded(before, cards), ...taken.filter((question) => now(question) && !back.includes(question)).map(({ question }) => question)];
  if (reworded.length > 0) {
    return fail({
      code: "decision_made",
      message: `Nothing was saved: "${record.name}" has asked User another question, or other options, under the same id:\n${reworded.map((question) => `- "${question}"`).join("\n")}\n` +
        "A question is never changed. Put its card back exactly as it was, or take it out and ask in a new card with an id of its own."
    });
  }
  const removed = actor === ARTIFACT_USER_MEMBER ? [] : (record.decisions ?? []).flatMap((decision): RemovedQuestion[] => {
    const { id, question, answer } = decision;
    const card = cards.some((one) => one.id === id) ? undefined : stood.find((one) => one.id === id);
    return answer && card ? [{ id, question, answer: answerText(answer), by: actor, at, was: { card, decision } }] : [];
  });
  const out = [...taken.filter((question) => !now(question)), ...removed];
  return ok({ decisions: askedDecisions(after, locks, [...(record.decisions ?? []), ...back.map(({ was }) => was!.decision)]), removed, out: out.length ? out : undefined });
}

/** What the paper's card in the chat says of the questions a member took out that she had answered. */
export const sayRemoved = (removed: readonly RemovedQuestion[]): string =>
  removed.map(({ question, answer }) => `Removed the question "${question}", which you answered "${answer.replace(/\s+/g, " ").trim()}".`).join(" ");
