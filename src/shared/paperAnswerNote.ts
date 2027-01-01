import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "./appMcpToolContracts/toolNames";
import { allowsLockedChange, isLockedChange } from "./lockedChange";
import type { DecisionPlace } from "./types";

/** What a member is told of the User's answers to a paper's questions, sent
 *  as a message of hers or given on a task's card. */

export const paperOf = ({ artifactId, name, version }: Pick<DecisionPlace, "artifactId" | "name" | "version">): string =>
  `version ${version} of the paper "${name}" (artifactId ${artifactId})`;

/** What a member asked to change in locked text, whole. */
export const requestedChange = ({ replaces, wording = "" }: DecisionPlace): string => (replaces === undefined ? `The new text you asked for:\n\n${wording}`
  : `The piece you asked about:\n\n${replaces}\n\nWhat you asked to put in its place:\n\n${wording || "(nothing: the piece goes)"}`);

const NAMED = 80;
const named = ({ replaces = "" }: DecisionPlace): string => JSON.stringify(replaces.length > NAMED ? `${replaces.slice(0, NAMED)}…` : replaces);

/** What a member is told of pieces of locked text that User let change: the app changes them itself (hub/hubOps/allowedChanges.ts). */
function pieceChangesNote(places: readonly DecisionPlace[]): string[] {
  const told = (text: (place: DecisionPlace) => string | undefined): string => places.flatMap((place) => text(place) ?? []).join("; ");
  const made = told((place) => (place.outcome && "version" in place.outcome ? `the change of ${named(place)} is in version ${place.outcome.version}` : undefined));
  const failed = told((place) => (place.outcome && "problem" in place.outcome ? `the change of ${named(place)}: ${place.outcome.problem.replace(/\.$/, "")}` : undefined));
  const waiting = told((place) => (place.outcome ? undefined : named(place)));
  return [
    ...(made ? [`User lets the locked text change, and the app has made the change itself, exactly as quoted above: ${made}. Do not make it again. The lock stays on the new text. Before you write another version, read the paper again with \`${APP_ARTIFACT_READ_TOOL}\`.`] : []),
    ...(waiting ? [`User lets the locked text change: ${waiting}. The app makes the change itself, exactly as quoted above: do not make it. Before you write another version, read the paper again with \`${APP_ARTIFACT_READ_TOOL}\`.`] : []),
    ...(failed ? [`User lets the locked text change, but the app could not make the change: ${failed}. Read the paper again with \`${APP_ARTIFACT_READ_TOOL}\`; when the change is still needed, ask for it with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\` as the text is written now.`] : [])
  ];
}

/** What to do with them now. The questions, and new wordings of locked text, stand quoted above it. */
export function paperAnswersNote(places: readonly DecisionPlace[]): string[] {
  const [answers, changes] = [places.filter((place) => !isLockedChange(place)), places.filter(isLockedChange)];
  const one = answers.length === 1;
  const pieces = changes.filter((place) => allowsLockedChange(place) && place.replaces !== undefined);
  // Kept as it is by this answer, but let through by one before it.
  const before = changes.flatMap((place) => (!allowsLockedChange(place) && place.outcome && "version" in place.outcome ? [`the change of ${named(place)} is in version ${place.outcome.version}`] : []));
  return [
    ...(answers.length > 0 ? [`User made ${one ? "the decision quoted above" : `the ${answers.length} decisions quoted above`}. The paper keeps ${one ? "it" : "each"} on its card: leave ${one ? "that card" : "those cards"} in place and unchanged in later versions, since only User changes a decision. ` +
      `\`${APP_ARTIFACT_READ_TOOL}\` lists every question of the paper with its answer.`] : []),
    ...pieceChangesNote(pieces),
    ...(changes.some((place) => allowsLockedChange(place) && place.replaces === undefined) ? [`User lets the locked text change. Make the change now: revise the paper with \`${APP_ARTIFACT_REVISE_TOOL}\`, with exactly the text quoted above in the place of the locked text. This lets that one change through; the lock stays on the new text.`] : []),
    ...(before.length ? [`An earlier answer of User had let it change before this one came: ${before.join("; ")}. Tell her so in your reply.`] : []),
    ...(changes.some((place) => !allowsLockedChange(place) && !place.outcome) ? ["User did not let the locked text change as you asked: it stays exactly as it is. What she wrote with that, if anything, is what is wrong with the change. " +
      `If the text still has to change, ask for another wording with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\`, not for the same one again: only her answer to a request lets locked text change.`] : [])
  ];
}
