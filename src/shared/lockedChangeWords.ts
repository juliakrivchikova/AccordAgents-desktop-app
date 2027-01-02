import type { ChatComment } from "./types";

/**
 * The answers to a request to change locked text (lockedChange.ts). By
 * themselves: the phone app starts with them, and reads the rest with the
 * first paper it opens.
 */

/** The answers as every message, paper and program keeps them, the ones from before too. */
export const ALLOW_LOCKED_CHANGE = "Allow this change";
export const KEEP_LOCKED_TEXT = "Keep as it is";

/** The same as she reads and picks them (the User, 2027-01-02). */
export const ACCEPT_CHANGE = "Accept";
export const DECLINE_CHANGE = "Decline";
/** What is done with what she picked on the card of a paper: it goes with Send all, or by itself at once. */
export const ADD_TO_BATCH = "Add to batch";
export const APPLY_NOW = "Apply now";
/** What the batch does with a change she accepts: Send all applies them, and she confirms them once. */
export const WITH_SEND_ALL = "Applied with Send all, one confirmation for all";
/** What is written in the field that declining a member's change of a Draft opens, or a request on its task's card. */
export const WHAT_INSTEAD = "What would you change? (optional)";

/** An answer as it is shown. */
export const shownRequestAnswer = (option: string): string => (option === ALLOW_LOCKED_CHANGE ? ACCEPT_CHANGE : option === KEEP_LOCKED_TEXT ? DECLINE_CHANGE : option);

/** What a comment of hers says, an answer to a request in those words; one in her own words says them alone. `say`: in her language. */
export const shownRequestText = ({ place, text }: Pick<ChatComment, "place" | "text">, say = (words: string): string => words): string => {
  const label = place.kind === "decision" && place.wording !== undefined ? place.option?.label : undefined;
  if (label === undefined || !text.startsWith(label)) return text;
  return text.slice(label.length).replace(/^:?\s*/, "") || say(shownRequestAnswer(label));
};
