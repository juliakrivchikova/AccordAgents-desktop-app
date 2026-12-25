import { useSyncExternalStore } from "react";

const TEXT_FIELD = "textarea, input:not([type=checkbox], [type=radio], [type=file], [type=button])";

/** The field she types in, if there is one: then the keyboard is up. */
export const typedField = (): HTMLElement | undefined => {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused.matches(TEXT_FIELD) ? focused : undefined;
};

/** Brings it into view: with its label and what is said below it, and where the room is too low for all of it, the field. */
export const showTypedField = (): void => {
  const field = typedField();
  field?.closest("[data-field]")?.scrollIntoView({ block: "nearest" });
  field?.scrollIntoView({ block: "nearest" });
};

const onFocus = (listener: () => void): (() => void) => {
  document.addEventListener("focusin", listener);
  document.addEventListener("focusout", listener);
  return () => {
    document.removeEventListener("focusin", listener);
    document.removeEventListener("focusout", listener);
  };
};

/** Whether she types now. */
export const useTyping = (): boolean => useSyncExternalStore(onFocus, () => typedField() !== undefined);
