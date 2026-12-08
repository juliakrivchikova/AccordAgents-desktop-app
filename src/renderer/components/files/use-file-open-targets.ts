import { useEffect, useState } from "react";

import { DEFAULT_REVEAL_LABEL } from "../../../shared/fileEditors";
import type { FileOpenTargets } from "../../../shared/types";

const FALLBACK_TARGETS: FileOpenTargets = {
  editors: [],
  revealLabel: DEFAULT_REVEAL_LABEL
};

/** The last answer: a menu opened again shows its editors at once instead of adding them as it opens. */
let lastTargets = FALLBACK_TARGETS;

/** Queries installed editors and the OS file-manager label when `active` becomes true (the last answer meanwhile). */
export const useFileOpenTargets = (active = true): FileOpenTargets => {
  const [targets, setTargets] = useState<FileOpenTargets>(lastTargets);

  useEffect(() => {
    if (!active) return;
    const listFn = window.consensus?.listFileOpenTargets;
    if (typeof listFn !== "function") return;
    let cancelled = false;
    void listFn()
      .then((next) => {
        if (!next) return;
        lastTargets = {
          editors: Array.isArray(next.editors) ? next.editors : [],
          revealLabel: typeof next.revealLabel === "string" && next.revealLabel ? next.revealLabel : DEFAULT_REVEAL_LABEL
        };
        if (!cancelled) setTargets(lastTargets);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active]);

  return targets;
};
