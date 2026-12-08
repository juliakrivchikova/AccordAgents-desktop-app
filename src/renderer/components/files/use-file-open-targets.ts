import { useEffect, useState } from "react";

import { DEFAULT_REVEAL_LABEL } from "../../../shared/fileEditors";
import type { FileOpenTargets } from "../../../shared/types";

const FALLBACK_TARGETS: FileOpenTargets = {
  editors: [],
  revealLabel: DEFAULT_REVEAL_LABEL
};

/** Queries installed editors and the OS file-manager label when `active` becomes true. */
export const useFileOpenTargets = (active = true): FileOpenTargets => {
  const [targets, setTargets] = useState<FileOpenTargets>(FALLBACK_TARGETS);

  useEffect(() => {
    if (!active) return;
    const listFn = window.consensus?.listFileOpenTargets;
    if (typeof listFn !== "function") return;
    let cancelled = false;
    void listFn()
      .then((next) => {
        if (cancelled || !next) return;
        setTargets({
          editors: Array.isArray(next.editors) ? next.editors : [],
          revealLabel: typeof next.revealLabel === "string" && next.revealLabel ? next.revealLabel : DEFAULT_REVEAL_LABEL
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active]);

  return targets;
};
