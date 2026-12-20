import { useMemo, useState } from "react";
import type { MachineListResult } from "../../../shared/machineLink";
import { machineRemoveRowDescription } from "../../../shared/machineStartTexts";
import { machineStartWaiting } from "../../../shared/machineDiskKey";
import { useMachineStarts } from "../../app/use-machine-starts";
import { Row } from "./aws-row";
import { RemoteVmState, remoteVmConnectionText, remoteVmMoveText, remoteVmMoveUnfinished, remoteVmSpecs } from "./machines-remote-vm";
import { MachineRemoveDialog } from "./machine-remove-dialog";
import { MachineProgramRow } from "./machine-program-row";
import { MachineFilesContext, remoteVmFiles } from "./machine-files-api";
import { MachineSharingSection } from "./machine-sharing";
import { AwsProjectsSection } from "./aws-projects-section";
import { MachineDiskSection } from "./aws-disk-section";
import { useAwsDisk } from "./use-aws-disk";

/**
 * Settings → Machines → a remote VM (mockups B6, H3, D5–D8): its state, the
 * program on it and its connection, what it gets from this computer, its
 * projects and disk (the AWS instance's own sections), its encrypted disk and
 * Remove from my machines. No Stop: a remote VM always runs (the User,
 * 2026-12-17). Whoever hosts it sets its size.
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
  const machine = props.list?.machines.find((item) => item.id === props.machineId);
  const link = props.list?.status.find((item) => item.machineId === props.machineId);
  const connected = Boolean(link?.connected);
  const disk = useAwsDisk(connected);
  const start = machineStartWaiting(useMachineStarts(), props.machineId);
  if (!machine) return null;
  const version = (link?.lastHello ?? machine.lastHello)?.appVersion;
  // Only an encrypted VM's start waits: one waiting for its first has sent no report yet.
  const encrypted = machine.lastReport?.diskEncrypted === true || Boolean(start);
  return (
    <div className="gen-aws-page" data-testid="remote-vm-page">
      <section className="gen-section">
        <div className="gen-card">
          <div className="gen-aws-summary">
            <div className="gen-aws-summary-main">
              <strong className="gen-aws-state" data-testid="remote-vm-state">
                <RemoteVmState machine={machine} connected={connected} waitingStart={Boolean(start)} place="page" />
              </strong>
            </div>
            <div className="gen-aws-specs" data-testid="remote-vm-specs">{remoteVmSpecs(machine).map((spec) => <span key={spec}>{spec}</span>)}</div>
          </div>
        </div>
      </section>
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">Cloud program</h2>
        <div className="gen-card">
          {machine.lastReport?.program
            ? <MachineProgramRow machineId={machine.id} report={machine.lastReport.program} place="VM" connected={connected} testId="remote-vm-version" />
            : <Row testId="remote-vm-version" title={version ? `Version ${version}` : "Version unknown"} />}
          <div className="gen-card-divider" />
          {remoteVmMoveUnfinished(machine)
            ? <Row testId="remote-vm-connection" title="Connection" error={remoteVmMoveText(machine)} />
            : <Row testId="remote-vm-connection" title="Connection" desc={remoteVmConnectionText(machine, connected, start?.requestedAt)} />}
        </div>
      </section>
      <MachineSharingSection machineId={machine.id} place="VM" />
      <AwsProjectsSection running={connected} disk={disk} />
      <MachineDiskSection running={connected} disk={disk} />
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">VM</h2>
        <div className="gen-card">
          <Row title="Size" desc="Set by whoever hosts it. Ask them to change it." />
          {encrypted ? <>
            <div className="gen-card-divider" />
            <Row testId="remote-vm-encrypted" title="Disk encrypted" desc="The key is kept on the server. Every start of the VM needs confirmation." />
          </> : null}
          <div className="gen-card-divider" />
          <Row title="Remove from my machines" desc={machineRemoveRowDescription(encrypted)}
            action={{ label: "Remove…", onClick: () => setConfirming(true), testId: "remote-vm-remove" }} />
        </div>
      </section>
      <MachineRemoveDialog open={confirming} name={machine.name} encrypted={encrypted} online={connected} testId="remote-vm-remove-dialog"
        remove={() => window.consensus.removeMachine({ id: machine.id })} onRemoved={props.onRemoved} onClose={() => setConfirming(false)} />
    </div>
  );
}
