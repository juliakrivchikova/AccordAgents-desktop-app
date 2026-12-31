/** Typing through the browser keeps Undo and the field's own handling. */
export function typeText(text: string): boolean {
  return typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
}

/** Puts `text` into a field in place of `start`..`end`, as typing it does. False when the field cannot take it. */
export function insertInto(field: HTMLTextAreaElement | HTMLInputElement, start: number, end: number, text: string): boolean {
  const hasFocus = document.activeElement === field;
  if (hasFocus) {
    field.setSelectionRange(start, end);
    if (typeText(text)) return true;
  }
  // Without the focus (a dialog or another field has it), the text goes in
  // directly, through the same input handling.
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  if (!setter) return false;
  setter.call(field, `${field.value.slice(0, start)}${text}${field.value.slice(end)}`);
  if (hasFocus) field.setSelectionRange(start + text.length, start + text.length);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}
