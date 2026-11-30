import { useEffect, useState } from "react";
import type { AppUpdateState } from "../../shared/types";

const NO_UPDATE: AppUpdateState = { preparing: false };

/** The desktop's downloaded update, kept current by the main process. */
export function useAppUpdateState(): AppUpdateState {
  const [state, setState] = useState<AppUpdateState>(NO_UPDATE);
  useEffect(() => {
    const bridge = window.consensus;
    let active = true;
    // A change that comes first is newer than the answer to the question.
    let changed = false;
    const stop = bridge?.onAppUpdateState?.((next) => {
      changed = true;
      setState(next);
    });
    void bridge?.getAppUpdateState?.().then((next) => {
      if (active && !changed) setState(next);
    }).catch(() => undefined);
    return () => {
      active = false;
      stop?.();
    };
  }, []);
  return state;
}
