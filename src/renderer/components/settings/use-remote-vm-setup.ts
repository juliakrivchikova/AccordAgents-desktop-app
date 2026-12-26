import { useEffect, useState } from "react";
import type { MachineListResult } from "../../../shared/machineLink";
import type { RemoteVmSetupSnapshot } from "../../../shared/types";
import type { MachineFirstChoice } from "../../../shared/machineSharing";
import { cleanIpcError } from "../../lib/ipc-error";
import { useRemoteVmNeeds } from "../../app/use-remote-vm-needs";
import { useSetupWindow } from "./setup-steps";
import { STEP_LABEL } from "./machines-remote-vm-setup";

/** "Copy projects · 49%": a running setup's step, from its own line. */
export function setupProgress(setup: RemoteVmSetupSnapshot | undefined): string | undefined {
  const step = setup?.phase === "running" ? setup.steps.find((item) => item.state === "current") : undefined;
  const percent = /(\d+)%\s*$/.exec(step?.detail ?? "")?.[1];
  return step && `${STEP_LABEL[step.id]}${percent ? ` · ${percent}%` : ""}`;
}

/**
 * The remote VMs' checks and their Finish setup. One setup window shows at a
 * time: the one the User opened, or one whose sign-in waits on the User.
 */
export function useRemoteVmSetup(list: MachineListResult | undefined) {
  const { need, checks } = useRemoteVmNeeds(list);
  const [setups, setSetups] = useState<ReadonlyMap<string, RemoteVmSetupSnapshot>>(new Map());
  const [shown, setShown] = useState<string>();
  const [error, setError] = useState<{ machineId: string; message: string }>();
  /** A VM whose owner chooses what it gets before its first setup (mockup H1). */
  const [choosing, setChoosing] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    const take = (snapshot: RemoteVmSetupSnapshot): void => {
      if (!cancelled) setSetups((current) => new Map(current).set(snapshot.machineId, snapshot));
    };
    const off = window.consensus.onRemoteVmSetupProgress(take);
    // A setup that ran before Machines opened shows only while it runs.
    void window.consensus.listRemoteVmSetups().then((all) => { for (const snapshot of all) if (snapshot.phase === "running") take(snapshot); })
      .catch(() => undefined);
    return () => { cancelled = true; off(); };
  }, []);

  const all = [...setups.values()];
  const asking = all.find((setup) => setup.phase === "running" && setup.authRequestId);
  const opened = shown ? setups.get(shown) : undefined;
  const operation = (opened?.phase === "running" ? opened : undefined) ?? asking ?? opened;
  const live = operation?.phase === "running";
  const window_ = useSetupWindow(operation, live);
  const run = (machineId: string, choice?: MachineFirstChoice): void => {
    setShown(machineId);
    window_.show();
    void window.consensus.setUpRemoteVm(machineId, choice)
      .then((snapshot) => setSetups((current) => current.get(machineId)?.operationId === snapshot.operationId ? current : new Map(current).set(machineId, snapshot)))
      .catch((failure: unknown) => setError({ machineId, message: cleanIpcError(failure) }));
  };
  // A VM that waits for its owner's choice asks for it first; one set up
  // before, or from before the choice existed, goes straight on.
  const start = (machineId: string): void => {
    setError(undefined);
    if (setups.get(machineId)?.phase === "running") { run(machineId); return; }
    void window.consensus.getMachineSharing(machineId)
      .then((state) => { if (state && !state.chosenAt) setChoosing(machineId); else run(machineId); })
      .catch((failure: unknown) => setError({ machineId, message: cleanIpcError(failure) }));
  };
  return {
    need,
    checks,
    running: (machineId: string): boolean => setups.get(machineId)?.phase === "running",
    /** The step a running setup is on, with its percent when it has one. */
    progress: (machineId: string): string | undefined => setupProgress(setups.get(machineId)),
    error,
    start,
    choice: {
      machineId: choosing,
      cancel: () => setChoosing(undefined),
      choose: (choice: MachineFirstChoice) => { const machineId = choosing; setChoosing(undefined); if (machineId) run(machineId, choice); }
    },
    dialog: { operation, live, open: window_.open, hide: window_.hide, retry: () => { if (operation) start(operation.machineId); } }
  };
}

export type RemoteVmSetupControl = ReturnType<typeof useRemoteVmSetup>;
