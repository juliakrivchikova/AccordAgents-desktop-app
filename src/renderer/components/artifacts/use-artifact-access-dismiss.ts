import { useEffect, type RefObject } from "react";

/** Closes the access form on an outside press, Escape, resize, or a scroll that moves its button. */
export function useArtifactAccessDismiss(args: {
  accessOpen: boolean;
  panelRef: RefObject<HTMLDivElement>;
  accessButtonRef: RefObject<HTMLButtonElement>;
  setAccessOpen: (open: boolean) => void;
}): void {
  const { accessOpen, panelRef, accessButtonRef, setAccessOpen } = args;
  useEffect(() => {
    if (!accessOpen) {
      return undefined;
    }
    const closeAccess = (): void => setAccessOpen(false);
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const popover = panelRef.current?.querySelector(".artifact-access-popover");
      if (popover?.contains(target) || accessButtonRef.current?.contains(target)) {
        return;
      }
      closeAccess();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        closeAccess();
      }
    };
    // Only a scroll that moves its button leaves the form misplaced; the owner
    // list scrolling inside itself does not.
    const onScroll = (event: Event): void => {
      const button = accessButtonRef.current;
      if (!button || (event.target instanceof Node && event.target.contains(button))) {
        closeAccess();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", closeAccess);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", closeAccess);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [accessOpen, panelRef]);
}
