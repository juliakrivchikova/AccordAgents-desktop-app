import { useEffect, useState } from "react";
import type { MachineListResult } from "../../../shared/machineLink";

/** This desktop's machines and their links, kept current from its events. */
export function useMachineList(): { machines?: MachineListResult; unavailable: boolean } {
  const [machines, setMachines] = useState<MachineListResult>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // An update that arrived first is newer than the first read's answer.
    let version = 0;
    void window.consensus.listMachines().then(value => { if (!cancelled && version === 0) setMachines(value); })
      .catch(() => { if (!cancelled && version === 0) setUnavailable(true); });
    const off = window.consensus.onMachinesUpdated(value => { version++; if (!cancelled) { setMachines(value); setUnavailable(false); } });
    return () => { cancelled = true; off(); };
  }, []);
  return { machines, unavailable };
}
