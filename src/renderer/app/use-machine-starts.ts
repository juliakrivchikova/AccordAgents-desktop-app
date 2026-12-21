import { useEffect, useState } from "react";
import type { MachineStartsView } from "../../shared/machineDiskKey";

const EMPTY: MachineStartsView = { requests: [] };

/** An answer without its list (a main process from before) shows none. */
const shown = (view: Partial<MachineStartsView> | undefined): MachineStartsView =>
  Array.isArray(view?.requests) ? view as MachineStartsView : EMPTY;

/** Virtual machines' starts that wait for confirmation, as this computer
 *  reads them from the server: Settings → Machines
 *  answers them, and the mark next to Settings says they wait (the User,
 *  2026-12-20, instead of a card above every composer). A confirmed start
 *  waits only for the machine to take its key. */
export const useMachineStarts = (): MachineStartsView => {
  const [view, setView] = useState<MachineStartsView>(EMPTY);
  useEffect(() => {
    let current = true;
    // A view pushed before the first read came back is newer than it.
    let pushed = false;
    const stop = window.consensus.onMachineStartsChanged((next) => { pushed = true; setView(shown(next)); });
    void window.consensus.getMachineStarts().then((next) => { if (current && !pushed) setView(shown(next)); }, () => undefined);
    return () => {
      current = false;
      stop();
    };
  }, []);
  return view;
};

