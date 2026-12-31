import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "./appMcpToolContracts/toolNames";
import { allowsLockedChange, isLockedChange } from "./lockedChange";
import type { DecisionPlace } from "./types";

/** What a member is told of the User's answers to a paper's questions, sent
 *  as a message of hers or given on a task's card. */

export const paperOf = ({ artifactId, name, version }: Pick<DecisionPlace, "artifactId" | "name" | "version">): string =>
  `version ${version} of the paper "${name}" (artifactId ${artifactId})`;

/** What to do with them now. The questions, and new wordings of locked text, stand quoted above it. */
export function paperAnswersNote(places: readonly DecisionPlace[]): string[] {
  const [answers, changes] = [places.filter((place) => !isLockedChange(place)), places.filter(isLockedChange)];
  const one = answers.length === 1;
  return [
    ...(answers.length > 0 ? [`User made ${one ? "the decision quoted above" : `the ${answers.length} decisions quoted above`}. The paper keeps ${one ? "it" : "each"} on its card: leave ${one ? "that card" : "those cards"} in place and unchanged in later versions, since only User changes a decision. ` +
      `\`${APP_ARTIFACT_READ_TOOL}\` lists every question of the paper with its answer.`] : []),
    ...(changes.some(allowsLockedChange) ? [`User lets the locked text change. Make the change now: revise the paper with \`${APP_ARTIFACT_REVISE_TOOL}\`, with exactly the text quoted above in the place of the locked text. This lets that one change through; the lock stays on the new text.`] : []),
    ...(changes.some((place) => !allowsLockedChange(place)) ? ["User did not let the locked text change as you asked: it stays exactly as it is" +
      (changes.some(({ option }) => !option) ? `. If what she wrote asks for another wording, ask for that one with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\`: only her answer to a request lets locked text change.` : ".")] : [])
  ];
}
