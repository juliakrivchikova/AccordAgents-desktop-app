import { useCallback, useEffect, useState } from "react";

import type { PaperTabsChange, PaperWindowState } from "../../../shared/types";

/** The window of papers is a page of its own (#papers). */
export const isPapersPage = (hash: string): boolean => hash === "#papers";

/** The tabs of this window, as the main process keeps them, and what is done with them. */
export function usePaperTabs(): { state: PaperWindowState | undefined; change: (change: PaperTabsChange) => void } {
  const [state, setState] = useState<PaperWindowState>();
  useEffect(() => {
    let isTold = false;
    const stop = window.consensus.onPaperWindow((next) => {
      isTold = true;
      setState(next);
    });
    void window.consensus.getPaperWindow().then((now) => { if (!isTold && now) setState(now); });
    return stop;
  }, []);
  const change = useCallback((change: PaperTabsChange) => void window.consensus.changePaperTabs(change), []);
  useEffect(() => {
    const look = (): void => change({ type: "seen", isSeen: document.visibilityState !== "hidden" });
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [change]);
  return { state, change };
}
