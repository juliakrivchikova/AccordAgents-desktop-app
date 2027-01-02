import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_ARTIFACT_SIGN_TOOL, APP_CHAT_ASK_USER_TOOL } from "./appMcpToolContracts/toolNames";
import { allowsLockedChange, isLockedChange } from "./lockedChange";
import { versionName } from "./paperStatus";
import type { DecisionPlace, LockedChangeOutcome, PaperSentOutcome } from "./types";

/** What a member is told of the User's answers to a paper's questions, sent
 *  as a message of hers or given on a task's card. */

const named = ({ artifactId, name }: { artifactId: string; name?: string }): string => `the paper ${name === undefined ? "" : `"${name}" `}(artifactId ${artifactId})`;
export const paperOf = ({ version, draft, ...paper }: Pick<DecisionPlace, "artifactId" | "name" | "version" | "draft">): string =>
  `${draft ? "the Draft" : versionName(version, false)} of ${named(paper)}`;

/** What a member's signature says (the User, 2027-01-01: nobody is to sign without thinking). */
export const yourSignature = (version: number): string =>
  `Your signature on v${version} says that you have read it and agree with all of it. If you do, sign it with \`${APP_ARTIFACT_SIGN_TOOL}\`. If its text still has to follow what she answered or asked for, publish the next version with that change and sign that one. If you do not agree, do not sign: start a new Draft with \`${APP_ARTIFACT_REVISE_TOOL}\` ` +
  "and ask User there, in a decision block right under the place it is about, what is wrong, why, and which ways there are.";

/** Once she signed: the one question the papers skill has its author ask then. */
export const firstSigned = (artifactId: string): string => "If you will work by this paper, have not asked this about it before, and neither your instructions, skills and notes nor an earlier answer of hers say which changes of a signed paper need her approval first, ask her that before you begin: " +
  `\`${APP_CHAT_ASK_USER_TOOL}\` with \`signedPaperChanges: true\` and \`artifactId: ${JSON.stringify(artifactId)}\`. Then begin at once: the card does not hold you, and "A signed paper has to change" in the \`papers\` skill says what each answer has you do. ` +
  `When a step cannot be done as the paper says, change the paper before you do it another way, and read it again for that with \`${APP_ARTIFACT_READ_TOOL}\`: lockedText names what she has locked, often after you wrote it, and that changes only with her permission.`;

/** What a message of hers published, and signed, as her server says it. */
export const paperSentNote = (paper: { artifactId: string; name?: string }, { version, signed }: PaperSentOutcome): string =>
  `With this message User published ${versionName(version, false)} of ${named(paper)}${signed ? " and signed it" : ""}. Read it with \`${APP_ARTIFACT_READ_TOOL}\`. If you are among its signers: ${yourSignature(version)}${signed ? ` ${firstSigned(paper.artifactId)}` : ""}`;

/** What a member asked to change in locked text, whole. */
export const requestedChange = ({ replaces, wording = "" }: DecisionPlace): string => (replaces === undefined ? `The new text you asked for:\n\n${wording}`
  : `The piece you asked about:\n\n${replaces}\n\nWhat you asked to put in its place:\n\n${wording || "(nothing: the piece goes)"}`);

const NAMED = 80;
const pieceOf = ({ replaces = "" }: DecisionPlace): string => JSON.stringify(replaces.length > NAMED ? `${replaces.slice(0, NAMED)}…` : replaces);

const madeIn = ({ version, draft }: Extract<LockedChangeOutcome, { version: number }>): string => (draft ? "the Draft" : versionName(version, false));

/** What a member is told of pieces of locked text that User let change: the app changes them itself (hub/hubOps/allowedChanges.ts). */
function pieceChangesNote(places: readonly DecisionPlace[]): string[] {
  const told = (text: (place: DecisionPlace) => string | undefined): string => places.flatMap((place) => text(place) ?? []).join("; ");
  const made = told((place) => (place.outcome && "version" in place.outcome ? `the change of ${pieceOf(place)} is in ${madeIn(place.outcome)}` : undefined));
  const failed = told((place) => (place.outcome && "problem" in place.outcome ? `the change of ${pieceOf(place)}: ${place.outcome.problem.replace(/\.$/, "")}` : undefined));
  const waiting = told((place) => (place.outcome ? undefined : pieceOf(place)));
  return [
    ...(made ? [`User lets the locked text change, and the app has made the change itself, exactly as quoted above: ${made}. Do not make it again. The lock stays on the new text. Before you write another version, read the paper again with \`${APP_ARTIFACT_READ_TOOL}\`.`] : []),
    ...(waiting ? [`User lets the locked text change: ${waiting}. The app makes the change itself, exactly as quoted above: do not make it. Before you write another version, read the paper again with \`${APP_ARTIFACT_READ_TOOL}\`.`] : []),
    ...(failed ? [`User lets the locked text change, but the app could not make the change: ${failed}. Read the paper again with \`${APP_ARTIFACT_READ_TOOL}\`; when the change is still needed, ask for it with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\` as the text is written now.`] : [])
  ];
}

/** What a member is told of requests User did not let through: to leave it at that, or to do it the way she wrote instead (@main, 2027-01-02). */
function declinedNote(declined: readonly AnsweredPlace[]): string[] {
  if (declined.length === 0) return [];
  return [[
    "User did not let the locked text change as you asked: it stays exactly as it is.",
    ...(declined.some(({ isOwn }) => isOwn !== true) ? ["Where she says no more than that (\"Decline\", \"Keep as it is\"), leave the text and do not ask for the same change again."] : []),
    ...(declined.some(({ isOwn }) => isOwn !== false) ? [`Where she wrote an answer of her own, do it the way she writes: ask for that wording with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\`, for only her answer to a request lets locked text change. When she writes to leave the text, leave it.`] : [])
  ].join(" ")];
}

/** What an answer was given to. `isOwn`: whether she answered in words of her own; absent, her answer beside it says so. */
export type AnsweredPlace = DecisionPlace & { isOwn?: boolean };

/** What to do with them now. The questions, and new wordings of locked text, stand quoted above it. */
export function paperAnswersNote(places: readonly AnsweredPlace[]): string[] {
  const [answers, changes] = [places.filter((place) => !isLockedChange(place)), places.filter(isLockedChange)];
  const one = answers.length === 1;
  const pieces = changes.filter((place) => allowsLockedChange(place) && place.replaces !== undefined);
  // Kept as it is by this answer, but let through by one before it.
  const before = changes.flatMap((place) => (!allowsLockedChange(place) && place.outcome && "version" in place.outcome ? [`the change of ${pieceOf(place)} is in ${madeIn(place.outcome)}`] : []));
  return [
    ...(answers.length > 0 ? [`User made ${one ? "the decision quoted above" : `the ${answers.length} decisions quoted above`}, and the paper has ${one ? "it" : "them"} already: read it again with \`${APP_ARTIFACT_READ_TOOL}\`, which lists every question with its answer. ` +
      `Go on by ${one ? "it" : "them"} now. ${one ? "Its card stays" : "Their cards stay"} in the text and show${one ? "s" : ""} what she chose: do not take ${one ? "it" : "them"} out or write the answer in ${one ? "its" : "their"} place, and change the text only where something else follows from it. Only User changes an answer. No question is ever reworded: what you still need to know is a new question with an id of its own.`] : []),
    ...answers.flatMap(({ question, before }) => (before === undefined ? [] : [`She changed her answer to ${JSON.stringify(question)}: it was ${JSON.stringify(before)}. Go through the text and your work for what rests on the former one.`])),
    ...pieceChangesNote(pieces),
    ...(changes.some((place) => allowsLockedChange(place) && place.replaces === undefined) ? [`User lets the locked text change. Make the change now: revise the paper with \`${APP_ARTIFACT_REVISE_TOOL}\`, with exactly the text quoted above in the place of the locked text. This lets that one change through; the lock stays on the new text.`] : []),
    ...(before.length ? [`An earlier answer of User had let it change before this one came: ${before.join("; ")}. Tell her so in your reply.`] : []),
    ...declinedNote(changes.filter((place) => !allowsLockedChange(place) && !place.outcome))
  ];
}
