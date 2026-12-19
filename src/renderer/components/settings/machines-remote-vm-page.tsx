import { useMemo, useState } from "react";
import type { MachineListResult } from "../../../shared/machineLink";
import { cleanIpcError } from "../../lib/ipc-error";
import { AwsConfirmDialog } from "./aws-dialog";
import { Row } from "./aws-row";
import { RemoteVmState } from "./machines-remote-vm";
import { MachineFilesContext, remoteVmFiles } from "./machine-files-api";
import { MachineSharingSection } from "./machine-sharing";
import { AwsProjectsSection } from "./aws-projects-section";
import { MachineDiskSection } from "./aws-disk-section";
import { useAwsDisk } from "./use-aws-disk";

/**
 * Settings → Machines → a remote VM (mockups B6, H3): its state, the program
 * on it and its connection, what it gets from this computer, its projects and
 * disk (the AWS instance's own sections), and Remove from my machines. No
 * Stop: a remote VM always runs (the User, 2026-12-17). Whoever hosts it sets
 * its size.
 */
export function RemoteVmPage(props: { list: MachineListResult | undefined; machineId: string; onRemoved: () => void }): JSX.Element | null {
  const files = useMemo(() => remoteVmFiles(props.machineId), [props.machineId]);
  return (
    <MachineFilesContext.Provider value={files}>
      <RemoteVmPageBody {...props} />
    </MachineFilesContext.Provider>
  );
}

function RemoteVmPageBody(props: { list: MachineListResult | undefined; machineId: string; onRemoved: () => void }): JSX.Element | null {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();
  const machine = props.list?.machines.find((item) => item.id === props.machineId);
  const link = props.list?.status.find((item) => item.machineId === props.machineId);
  const connected = Boolean(link?.connected);
  const disk = useAwsDisk(connected);
  if (!machine) return null;
  const version = (link?.lastHello ?? machine.lastHello)?.appVersion;
  const remove = async (): Promise<void> => {
    setRemoving(true);
    setError(undefined);
    try {
      await window.consensus.removeMachine({ id: machine.id });
      setConfirming(false);
      props.onRemoved();
    } catch (failure) {
      setError(cleanIpcError(failure));
    } finally {
      setRemoving(false);
    }
  };
  return (
    <div className="gen-aws-page" data-testid="remote-vm-page">
      <section className="gen-section">
        <div className="gen-card">
          <Row testId="remote-vm-state" title={<RemoteVmState machine={machine} connected={connected} />} desc="Remote VM" />
        </div>
      </section>
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">Cloud program</h2>
        <div className="gen-card">
          <Row testId="remote-vm-version" title={version ? `Version ${version}` : "Version unknown"} />
          <div className="gen-card-divider" />
          <Row title="Connection" desc={connected ? "Connected to the server."
            : machine.lastSeenAt ? "Not connected to the server now." : "Not connected to the server yet."} />
        </div>
      </section>
      <MachineSharingSection machineId={machine.id} place="VM" />
      <AwsProjectsSection running={connected} disk={disk} />
      <MachineDiskSection running={connected} disk={disk} />
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">VM</h2>
        <div className="gen-card">
          <Row title="Size" desc="Set by whoever hosts it. Ask them to change it." />
          <div className="gen-card-divider" />
          <Row title="Remove from my machines" desc="The VM stays where it runs. To connect it again, send a new link."
            action={{ label: "Remove…", onClick: () => { setError(undefined); setConfirming(true); }, testId: "remote-vm-remove" }} />
        </div>
      </section>
      <AwsConfirmDialog open={confirming} title={`Remove ${machine.name}?`} danger pending={removing} error={error}
        description="It disconnects from your server, and your members no longer run on it. The VM stays where it runs."
        confirmLabel="Remove" testId="remote-vm-remove-dialog" onConfirm={() => void remove()} onClose={() => setConfirming(false)} />
    </div>
  );
}
