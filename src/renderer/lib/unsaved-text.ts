import type { FormEvent } from "react";

const TEXT = "textarea, input:not([type=checkbox], [type=radio])";
/** Answers of a card; one the User picked is not sent yet, or the card were gone. */
const PICK = ":is([data-app-tool-approval-id], .chat-choice-card, .task-card) input:is([type=checkbox], [type=radio])";

/** Marks a field once the User typed in it: most do not say themselves
 *  (data-unsaved) that they hold text of the User's, and some start with text
 *  that is not. */
export function markTyped({ target }: FormEvent<HTMLElement>): void {
  if (!(target instanceof HTMLElement)) return;
  target.setAttribute("data-typed", "");
  // A card's field goes with the option it belongs to and comes back with its text.
  if (target.matches(TEXT)) target.closest(".task-card")?.setAttribute("data-typed", "");
}

/** The first field with text kept nowhere yet. Not one whose answer was sent,
 *  nor one in what costs nothing to lose (data-kept: a stored draft, a search). */
export function unsavedField(root: ParentNode): HTMLElement | undefined {
  const field = `:is(${TEXT}):enabled`;
  const typed = root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`[data-typed]${field}, [data-typed] ${field}`);
  return root.querySelector<HTMLElement>("[data-unsaved]") ?? [...typed].find((field) => field.value.trim() && !field.closest("[data-kept]"));
}

/** A card's field the User dictates into: its words are on their way. */
export const spokenField = (root: ParentNode): HTMLElement | undefined =>
  root.querySelector<HTMLElement>(":is(.dictated-field, .chat-card-field)[data-in-use] textarea:not([data-kept])") ?? undefined;

/** Whether another panel in the place of the chat's side panel would cost the
 *  User something: text or an answer not sent, or the words being typed or
 *  spoken now (what is no text in a field says so itself: data-in-use). The
 *  chat beside it (.chat-main) stays, whatever is open there. */
export function sidePanelInUse(): boolean {
  if (unsavedField(document)) return true;
  if ([...document.querySelectorAll(`[data-in-use], [data-typed]:enabled:is(${PICK})`)].some((field) => !field.closest(".chat-main"))) return true;
  const focused = document.activeElement;
  if (!focused?.hasAttribute("data-typed")) return false;
  return Boolean((focused.matches(TEXT) ? (focused as HTMLInputElement | HTMLTextAreaElement).value : focused.textContent)?.trim());
}
