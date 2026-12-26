import { useEffect, useState } from "react";
import type { CloudCliKind, MachineAccountSignIn, MachineAccountState } from "../../../shared/types";
import { cleanError } from "./aws-shared";

export interface MachineAccountSignInControl {
  /** The sign-in running on the machine, or the one that ended while its page was open. */
  signIn: MachineAccountSignIn | undefined;
  /** Whether its window shows. */
  open: boolean;
  error: { provider: CloudCliKind; message: string } | undefined;
  start: (provider: CloudCliKind, from: MachineAccountState) => Promise<void>;
  close: () => void;
}

/** The sign-in of one machine's page. It runs in the app, not in the page: a
 *  page opened while one runs shows it again. */
export function useMachineAccountSignIn(machineId: string | undefined): MachineAccountSignInControl {
  const [signIn, setSignIn] = useState<MachineAccountSignIn>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<MachineAccountSignInControl["error"]>();
  useEffect(() => {
    setSignIn(undefined);
    setOpen(false);
    setError(undefined);
    if (!machineId) return;
    let cancelled = false;
    const off = window.consensus.onMachineAccountSignInProgress((next) => { if (next.machineId === machineId) setSignIn(next); });
    void window.consensus.listMachineAccountSignIns().then((all) => {
      const running = all.find((item) => item.machineId === machineId && item.phase !== "ended");
      if (cancelled || !running) return;
      setSignIn((current) => current ?? running);
      setOpen(true);
    }).catch(() => undefined);
    return () => { cancelled = true; off(); };
  }, [machineId]);

  const start = async (provider: CloudCliKind, from: MachineAccountState): Promise<void> => {
    if (!machineId) return;
    setError(undefined);
    setSignIn(undefined);
    setOpen(true);
    try {
      const started = await window.consensus.signInMachineAccount({ machineId, provider, from });
      // Its next steps may have come first.
      setSignIn((current) => current ?? started);
    } catch (cause) {
      setOpen(false);
      setError({ provider, message: cleanError(cause) });
    }
  };
  return { signIn, open, error, start, close: () => setOpen(false) };
}
