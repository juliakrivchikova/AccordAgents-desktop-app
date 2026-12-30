import type { ArtifactDecision, ArtifactResult } from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { decisionCards, decisionCardsProblem, decisionsOf, madeDecisionsTouched } from "../../../shared/decisionCards";
import type { ArtifactRecord } from "../artifactStore";
import { fail, invalid, ok } from "./results";

/** The questions a first version asks the User, or why they cannot be asked. */
export function askedDecisions(content: string): ArtifactResult<ArtifactDecision[]> {
  const problem = decisionCardsProblem(content);
  return problem ? invalid(problem) : ok(decisionsOf(decisionCards(content), undefined));
}

/** The questions of a new version with what the User answered already, or why
 *  that version is not accepted: a decision she made is hers to change. */
export function carriedDecisions(record: ArtifactRecord, actor: string, before: string, after: string): ArtifactResult<ArtifactDecision[]> {
  const problem = decisionCardsProblem(after);
  if (problem) return invalid(problem);
  const cards = decisionCards(after);
  const touched = actor === ARTIFACT_USER_MEMBER ? [] : madeDecisionsTouched(before, record.decisions, cards);
  if (touched.length === 0) return ok(decisionsOf(cards, record.decisions));
  return fail({
    code: "decision_made",
    message: `Nothing was saved: this version of "${record.name}" changes or removes a question User has answered:\n${touched.map((question) => `- "${question}"`).join("\n")}\n` +
      "Only User changes a decision she made. Put its card back exactly as it was and revise again. If it has to be decided anew, ask in a new card with an id of its own."
  });
}
