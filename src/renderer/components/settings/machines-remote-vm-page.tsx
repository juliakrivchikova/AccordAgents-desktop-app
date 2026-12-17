import { useState } from "react";
import type { MachineListResult } from "../../../shared/machineLink";
import { cleanIpcError } from "../../lib/ipc-error";
import { AwsConfirmDialog, AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";

/**
 * Settings → Machines → a remote VM (mockup B6): its state, the program on
 * it and its connection, and Remove from my machines. No Stop: a remote VM
 * always runs (the User, 2026-12-17). Whoever hosts it sets its size.
 */
export function RemoteVmPage(props: { list: MachineListResult | undefined; machineId: string; onRemoved: () => void }): JSX.Element | null {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();
  const machine = props.list?.machines.find((item) => item.id === props.machineId);
  if (!machine) return null;
  const link = props.list?.status.find((item) => item.machineId === machine.id);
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
          <Row testId="remote-vm-state" title={link?.connected ? "Connected" : machine.lastSeenAt ? "Offline" : <AwsWaiting>Connecting to your server…</AwsWaiting>}
            desc="Remote VM" />
        </div>
      </section>
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">Cloud program</h2>
        <div className="gen-card">
          <Row testId="remote-vm-version" title={version ? `Version ${version}` : "Version unknown"} />
          <div className="gen-card-divider" />
          <Row title="Connection" desc={link?.connected ? "Connected to your server."
            : machine.lastSeenAt ? "Not connected to your server now." : "Not connected to your server yet."} />
        </div>
      </section>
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
