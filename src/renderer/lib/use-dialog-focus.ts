import { useRef } from "react";

/**
 * For a window that no button in it opened: it may come up over what the User
 * is typing, so the keys go to its text (`first`, else the window itself), not
 * to a button, without a ring nobody asked for; and back to where they were
 * once it closes.
 */
export function useDialogFocus(first?: string): { onOpenAutoFocus: (event: Event) => void; onCloseAutoFocus: (event: Event) => void } {
  const before = useRef<Element | null>(null);
  return {
    onOpenAutoFocus: (event) => {
      event.preventDefault();
      before.current = document.activeElement;
      const opened = event.currentTarget as HTMLElement;
      ((first && opened.querySelector<HTMLElement>(first)) || opened).focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    },
    onCloseAutoFocus: (event) => {
      event.preventDefault();
      if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
    }
  };
}
