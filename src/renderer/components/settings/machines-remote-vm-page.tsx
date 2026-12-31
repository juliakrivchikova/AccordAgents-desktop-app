import { useMemo, useState } from "react";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { MachineListResult } from "../../../shared/machineLink";
import { machineRemoveRowDescription } from "../../../shared/machineStartTexts";
import { machineStartWaiting } from "../../../shared/machineDiskKey";
import { useMachineStarts } from "../../app/use-machine-starts";
import { Card, Row, Summary } from "./aws-row";
import { RemoteVmState, remoteVmConnectionText, remoteVmMoveText, remoteVmMoveUnfinished, remoteVmSpecs } from "./machines-remote-vm";
import { MachineRemoveDialog } from "./machine-remove-dialog";
import { MachineAccountsSection } from "./machine-accounts";
import { MachineProgramRow } from "./machine-program-row";
import type { RemoteVmChecks } from "../../app/use-remote-vm-needs";
import { MachineFilesContext, remoteVmFiles } from "./machine-files-api";
import { MachineSharingSection } from "./machine-sharing";
import { AwsProjectsSection } from "./aws-projects-section";
import { MachineDiskSection } from "./aws-disk-section";
import { useAwsDisk } from "./use-aws-disk";

interface RemoteVmPageProps {
  list: MachineListResult | undefined;
  machineId: string;
  checks: RemoteVmChecks;
  settingUp: boolean;
  onRemoved: () => void;
}

/**
 * Settings → Machines → a remote VM (mockups B6, H3, D5–D8): its state, the
 * program on it and its connection, its agents' accounts, what it gets from this computer, its
 * projects and disk (the AWS instance's own sections), its encrypted disk and
 * Remove from my machines. No Stop: a remote VM always runs (the User,
 * 2026-12-17). Whoever hosts it sets its size.
 */
export function RemoteVmPage(props: RemoteVmPageProps): JSX.Element | null {
  const files = useMemo(() => remoteVmFiles(props.machineId), [props.machineId]);
  return (
    <MachineFilesContext.Provider value={files}>
      <RemoteVmPageBody {...props} />
    </MachineFilesContext.Provider>
  );
}

function RemoteVmPageBody(props: RemoteVmPageProps): JSX.Element | null {
  useLocale();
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
      <Card>
        <Summary stateTestId="remote-vm-state" state={<RemoteVmState machine={machine} connected={connected} waitingStart={Boolean(start)} place="page" />}
          specsTestId="remote-vm-specs" specs={remoteVmSpecs(machine).map((spec) => <span key={spec}>{spec}</span>)} />
      </Card>
      <Card title={t("Cloud program")}>
        {machine.lastReport?.program
          ? <MachineProgramRow machineId={machine.id} report={machine.lastReport.program} place="VM" connected={connected} testId="remote-vm-version" />
          : <Row testId="remote-vm-version" title={version ? t("Version {version}", { version }) : t("Version unknown")} />}
        <div className="gen-card-divider" />
        {remoteVmMoveUnfinished(machine)
          ? <Row testId="remote-vm-connection" title={t("Connection")} error={remoteVmMoveText(machine)} />
          : <Row testId="remote-vm-connection" title={t("Connection")} desc={remoteVmConnectionText(machine, connected, start?.requestedAt)} />}
      </Card>
      <MachineAccountsSection machineId={machine.id} place="VM" report={props.checks.report} error={props.checks.error} connected={connected} locked={props.settingUp} />
      <MachineSharingSection machineId={machine.id} place="VM" />
      <AwsProjectsSection running={connected} disk={disk} />
      <MachineDiskSection running={connected} disk={disk} />
      <Card title={t("VM")}>
        <Row title={t("Size")} desc={t("Set by whoever hosts it. Ask them to change it.")} />
        {encrypted ? <>
          <div className="gen-card-divider" />
          <Row testId="remote-vm-encrypted" title={t("Disk encrypted")} desc={t("The key is kept on the server. Every start of the VM needs confirmation.")} />
        </> : null}
        <div className="gen-card-divider" />
        <Row title={t("Remove from my machines")} desc={t(machineRemoveRowDescription(encrypted))}
          action={{ label: t("Remove…"), onClick: () => setConfirming(true), testId: "remote-vm-remove" }} />
      </Card>
      <MachineRemoveDialog open={confirming} name={machine.name} encrypted={encrypted} online={connected} testId="remote-vm-remove-dialog"
        remove={() => window.consensus.removeMachine({ id: machine.id })} onRemoved={props.onRemoved} onClose={() => setConfirming(false)} />
    </div>
  );
}
