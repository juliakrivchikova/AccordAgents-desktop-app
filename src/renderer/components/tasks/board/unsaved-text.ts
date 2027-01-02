import { flushSync } from "react-dom";
import { toast } from "sonner";

import { t } from "../../../lib/i18n";
import { spokenField, unsavedField } from "../../../lib/unsaved-text";

/** Whether leaving the task would lose text of the User's, or what she is dictating; then its field is
 *  shown, on whatever tab it is, with the focus in it, and why the task stays
 *  open. */
export function backToUnsavedText(root: HTMLElement | null): boolean {
  const field = root ? unsavedField(root) ?? spokenField(root) : undefined;
  if (!field) return false;
  const hiddenIn = field.closest('[role="tabpanel"][data-state="inactive"]')?.getAttribute("aria-labelledby");
  // The kit's tabs open the one that gets the focus.
  if (hiddenIn) flushSync(() => document.getElementById(hiddenIn)?.focus());
  field.focus();
  toast(t("This task has text you have not saved. Save it, or close the task with its Close button."));
  return true;
}
