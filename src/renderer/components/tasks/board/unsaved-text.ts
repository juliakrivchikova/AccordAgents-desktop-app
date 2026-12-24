import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

const TEXT = "textarea, input:not([type=checkbox], [type=radio])";

/** Marks a card of the chat's once it is typed in: its fields do not say
 *  themselves (data-unsaved) that they hold text of the User's, and some
 *  start with text that is not. */
export function markTyped({ target }: FormEvent<HTMLElement>): void {
  if (target instanceof HTMLElement && target.matches(TEXT)) target.closest(".task-card")?.setAttribute("data-typed", "");
}

/** The first field with text kept nowhere yet; an answer already sent is not one. */
function unsavedField(root: HTMLElement): HTMLElement | undefined {
  const answers = root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`[data-typed] :is(${TEXT}):enabled`);
  return root.querySelector<HTMLElement>("[data-unsaved]") ?? [...answers].find((field) => field.value.trim());
}

/** Whether leaving the task would lose text of the User's; then its field is
 *  shown, on whatever tab it is, with the focus in it, and why the task stays
 *  open. */
export function backToUnsavedText(root: HTMLElement | null): boolean {
  const field = root ? unsavedField(root) : undefined;
  if (!field) return false;
  const hiddenIn = field.closest('[role="tabpanel"][data-state="inactive"]')?.getAttribute("aria-labelledby");
  // The kit's tabs open the one that gets the focus.
  if (hiddenIn) flushSync(() => document.getElementById(hiddenIn)?.focus());
  field.focus();
  toast("This task has text you have not saved. Save it, or close the task with its Close button.");
  return true;
}
