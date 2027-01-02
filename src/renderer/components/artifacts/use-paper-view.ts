import { useEffect, useRef } from "react";

import { PAPER_VIEW_RENEW_MS } from "../../../shared/paperView";
import type { PaperViewRequest } from "../../../shared/types";

/**
 * Tells the User's server that a paper's Draft is on this window's screen, or
 * that she edits the paper's text: a member's change then waits for her
 * (PaperChange). Told again while it stays there, as the server forgets it by
 * itself, and once it ends: another paper or chat, the panel closed, the
 * window minimized.
 */
export function usePaperView(conversationId: string, artifactId: string | undefined, view: Exclude<PaperViewRequest["view"], "closed"> | undefined): void {
  const now = useRef(view);
  now.current = view;
  const look = useRef<() => void>();
  const isOpen = view !== undefined;
  useEffect(() => {
    if (!artifactId || !isOpen) return undefined;
    const tell = (said: PaperViewRequest["view"]): void => void window.consensus.paperView({ conversationId, artifactId, view: said }).catch(() => undefined);
    let isTold = false;
    look.current = () => {
      const isSeen = document.visibilityState !== "hidden";
      if (isSeen || isTold) tell(isSeen ? now.current ?? "closed" : "closed");
      isTold = isSeen;
    };
    const onChange = (): void => look.current?.();
    const renewal = window.setInterval(onChange, PAPER_VIEW_RENEW_MS);
    document.addEventListener("visibilitychange", onChange);
    return () => {
      look.current = undefined;
      window.clearInterval(renewal);
      document.removeEventListener("visibilitychange", onChange);
      if (isTold) tell("closed");
    };
  }, [conversationId, artifactId, isOpen]);
  // From reading to editing it is one visit: "closed" in between would let a member's change through.
  useEffect(() => look.current?.(), [conversationId, artifactId, view]);
}
