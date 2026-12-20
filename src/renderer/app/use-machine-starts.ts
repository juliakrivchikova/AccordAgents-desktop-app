import { useEffect, useState } from "react";
import type { MachineStartsView } from "../../shared/machineDiskKey";

const EMPTY: MachineStartsView = { requests: [], events: [] };

/** An answer without its lists (a main process from before) shows none. */
const shown = (view: Partial<MachineStartsView> | undefined): MachineStartsView =>
  Array.isArray(view?.requests) && Array.isArray(view?.events) ? view as MachineStartsView : EMPTY;

/** Virtual machines' starts that wait for confirmation and their copies'
 *  events, as this computer reads them from the server: the start cards
 *  above every composer (mockups v16 D1, D9). A confirmed start has no
 *  card: it waits only for the machine to take its key. */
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

/** How many cards the machines put above the composer. */
export const machineStartCardCount = (view: MachineStartsView): number =>
  view.requests.filter((request) => !request.confirmedAt).length + view.events.length;

/** The machines of this computer with a start waiting for confirmation. */
export const machinesWaitingStart = (view: MachineStartsView): Set<string> =>
  new Set(view.requests.flatMap((request) => !request.confirmedAt && request.machineId ? [request.machineId] : []));

/** The start of one machine that waits for confirmation, if one does. */
export const machineStartWaiting = (view: MachineStartsView, machineId: string): MachineStartsView["requests"][number] | undefined =>
  view.requests.find((request) => !request.confirmedAt && request.machineId === machineId);
