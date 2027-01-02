import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REQUEST_SIGNATURE_TOOL } from "./appMcpToolContracts/toolNames";
import { decisionCards, sentAnswer } from "./decisionCards";
import { EVERY_CHANGE, NO_CHANGES, ONLY_LOCKED_CHANGES } from "./signedPaperWords";
import { RECOMMENDED } from "./taskPapers";
import type { ArtifactDecision, LaterChanges } from "./types";

/** The question a paper asks about its own later changes (the `papers` skill): the User answers it before she signs, and signs the answer with the text (2027-01-02). */
export const LATER_CHANGES = "later-changes";
/** A member that writes the card in another language now and then adds to its id, such as `later-changes-ru`: it is the same question. */
export const asksLaterChanges = (id: string | undefined): boolean => id === LATER_CHANGES || Boolean(id?.startsWith(`${LATER_CHANGES}-`));

/** Its options in the skill's order; the words of a card are in the paper's language, so the number tells them apart. */
const OPTIONS = [ONLY_LOCKED_CHANGES, EVERY_CHANGE, NO_CHANGES] as const;

const optionOf = (label: string): number => OPTIONS.findIndex((known) => label === known || label === `${known}${RECOMMENDED}`) + 1;

/** What she answered to it in this text; nothing when the paper does not ask it. A card with other options than the skill's is read by its words. */
export function laterChangesOf(content: string, decisions: readonly ArtifactDecision[] | undefined): LaterChanges | undefined {
  const card = decisionCards(content).find(({ id }) => asksLaterChanges(id));
  const decision = card && decisions?.find(({ id }) => id === card.id);
  const answer = decision && sentAnswer(decision);
  if (!card || !answer) return undefined;
  const words = answer.option ?? answer.words ?? "";
  const place = card.options.length === OPTIONS.length ? card.options.findIndex(({ label }) => label === answer.option) + 1 : 0;
  // The skill's own words say it in any order; a translation, by its place.
  const option = (answer.option && optionOf(answer.option)) || place;
  return option > 0 ? { option, words } : { words };
}

/** The answer on a card of before, which the app wrote itself once she had signed: the option she picked, and all she answered. */
export const laterChangesSaid = (picked: string | undefined, words: string): LaterChanges => {
  const option = picked ? optionOf(picked) : 0;
  return { words, ...(option > 0 ? { option } : {}) };
};

const ASK_IN_PAPER = `Locked text, with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\`, and a decision only she can make, with a decision block: ask her in the paper.`;
const WAITS = `${ASK_IN_PAPER} What depends on her answer waits for it.`;
/** What each answer has its member do when the paper has to change: the table of the `papers` skill, step by step
 *  at the moment it counts. Told only to follow the table, the cheaper models stopped and asked in the chat; told
 *  it in one long sentence, Haiku did the step another way first and wrote it into the paper after. */
const DO_NOW: readonly (readonly string[])[] = [
  ["Text that is not locked: change it the way you would recommend, publish and sign, with no question to her. Then do the step that way.", WAITS],
  [`Text that is not locked: change it the way you would recommend, with no question to her, publish and sign, and ask her to sign it with \`${APP_ARTIFACT_REQUEST_SIGNATURE_TOOL}\`. Do that step only after she has signed: her signature is her yes. A change she asked for herself does not wait.`, WAITS],
  ["Text that is not locked: change it the way you would recommend, publish and sign, with no question to her. Then do the step that way.",
    `${ASK_IN_PAPER} Recommend there the way you propose, and do not wait for her answer: do the step that way, and redo it if she answers otherwise.`]
];

/** What the member does when a paper she signed has to change. Without an answer (`later`): the first option, unless something else answers it. */
export function laterChangesNote(later: LaterChanges | undefined): string {
  const steps = later && !later.option ? ["Do as her words above say."] : DO_NOW[(later?.option ?? 1) - 1]!;
  return [
    later ? `To the question which later changes of it need her approval first she has answered${later.option ? "" : " in her own words"}: ${JSON.stringify(later.words)}.`
      : `Which later changes of it need her approval first, its question \`${LATER_CHANGES}\` or your instructions, skills and notes may say; where nothing does, this holds.`,
    "When a step cannot be done as the signed paper says, or the paper has to change for another reason, do not do it another way first, however plain that way is. The paper comes before the step:",
    ...[`Read it again with \`${APP_ARTIFACT_READ_TOOL}\`: lockedText names what she has locked in it.`, ...steps, "Go on with every other step in the same turn, and ask her about none of this in the chat."].map((step, index) => `${index + 1}. ${step}`)
  ].join("\n");
}
