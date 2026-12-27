import { useEffect, useRef, useState } from "react";
import type { HostedCreateSnapshot, HostedMachinesView, HostedPrepareSnapshot } from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";

/** How often the machines on this Mac are read while Machines is open:
 *  their state comes from Lima and their own console lines. */
const REFRESH_MS = 10_000;

export interface HostedMachinesControl {
  view: HostedMachinesView | undefined;
  error: string | undefined;
  preparation: HostedPrepareSnapshot | undefined;
  creations: HostedCreateSnapshot[];
  refresh: () => void;
  /** Keeps a creation just started, before its first progress arrives. */
  track: (snapshot: HostedCreateSnapshot) => void;
  /** Starts preparing this Mac (or joins the preparation running). */
  prepare: () => Promise<HostedPrepareSnapshot>;
}

/**
 * The machines on this Mac, the preparation of the Mac and the creations
 * running, kept current from the main process. Read only while `enabled`
 * (a Mac that can host machines).
 */
export function useHostedMachines(enabled: boolean): HostedMachinesControl {
  const [view, setView] = useState<HostedMachinesView>();
  const [error, setError] = useState<string>();
  const [preparation, setPreparation] = useState<HostedPrepareSnapshot>();
  const [creations, setCreations] = useState<HostedCreateSnapshot[]>([]);
  const asked = useRef(0);
  const progress = (snapshot: HostedCreateSnapshot): void => {
    setCreations((list) => [...list.filter((item) => item.operationId !== snapshot.operationId), snapshot]);
  };
  // Its progress may have come in first: that one is newer.
  const track = (snapshot: HostedCreateSnapshot): void => {
    setCreations((list) => list.some((item) => item.operationId === snapshot.operationId) ? list : [...list, snapshot]);
  };

  const refresh = (): void => {
    const mine = ++asked.current;
    void window.consensus.getHostedMachines()
      .then((next) => { if (asked.current === mine) { setView(next); setError(undefined); } })
      .catch((failure: unknown) => { if (asked.current === mine) setError(cleanIpcError(failure)); });
  };

  useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    // Progress pushed before these first reads came back is newer than them.
    let preparationPushed = false;
    void window.consensus.getHostedPreparation().then((snapshot) => { if (snapshot && !preparationPushed) setPreparation(snapshot); }).catch(() => undefined);
    void window.consensus.listHostedCreations().then((listed) => { for (const snapshot of listed) track(snapshot); }).catch(() => undefined);
    const offPrepare = window.consensus.onHostedPrepareProgress((snapshot) => {
      preparationPushed = true;
      setPreparation(snapshot);
      if (snapshot.phase !== "running") refresh();
    });
    const offCreate = window.consensus.onHostedCreateProgress(progress);
    const offView = window.consensus.onHostedMachinesUpdated((next) => { asked.current++; setView(next); setError(undefined); });
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => { offPrepare(); offCreate(); offView(); window.clearInterval(timer); asked.current++; };
  }, [enabled]);

  const prepare = async (): Promise<HostedPrepareSnapshot> => {
    const snapshot = await window.consensus.prepareHostedMac();
    setPreparation(snapshot);
    return snapshot;
  };

  return { view, error, preparation, creations, refresh, track, prepare };
}
