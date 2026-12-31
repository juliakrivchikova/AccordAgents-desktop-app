import { useEffect, useState } from "react";
import { cleanIpcError } from "../../lib/ipc-error";
import { PlusIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { LoadingBar } from "@/components/ui/loading-bar";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { CloudRunsSettings } from "../../../shared/types";
import { AwsConnectDialog } from "./aws-connect-section";
import { AwsInstancePage } from "./aws-settings-page";
import { AwsSetupProgressDialog, useAwsSetupView } from "./aws-setup-progress";
import { AddMachineDialog } from "./machines-add-dialog";
import { HostedBars, HostedMachines } from "./machines-hosted";
import { HostedCreateDialog, HostedCreatingDialog, HostedPrepareDialog } from "./machines-hosted-create";
import { HostedVmPage } from "./machines-hosted-page";
import { RemoteMachines } from "./machines-list";
import { RemoteVmLinkDialog, remoteVms, useRemoteVmLink } from "./machines-remote-vm";
import { RemoteVmPage } from "./machines-remote-vm-page";
import { RemoteVmSetupDialog } from "./machines-remote-vm-setup";
import { MachineChoiceDialog } from "./machine-sharing";
import { useWaitingForChoice } from "../../app/use-remote-vm-needs";
import { useRemoteVmSetup } from "./use-remote-vm-setup";
import { SettingsFilterTabs } from "./settings-filter-tabs";
import { ThisMachineSection, useThisMachine } from "./this-machine-section";
import { awsStatusNeedsAttention, clearAwsAttention, usePublishedAwsAttention } from "./use-aws-attention";
import { useAwsInstanceChecks } from "./use-aws-instance-checks";
import { useAwsWorkerControl } from "./use-aws-worker-control";
import { useHostedMachines } from "./use-hosted-machines";
import { useMachineList } from "./use-machine-list";

/** The page of one machine, opened from the list; Settings shows its title
 *  and a way back. */
export type MachinePage = { id: "aws"; title: string } | { id: "remote-vm"; machineId: string; title: string } | { id: "hosted"; vmId: string; title: string };

type MachinesTab = "hosted" | "remote";

/**
 * Settings → Machines (the User, 2026-12-17): This machine on top, then
 * Hosted (virtual machines on this Mac) and Remote (machines connected to the
 * User's server) as tabs, with Create machine or Add machine beside them. The
 * AWS instance is one machine in Remote and its page is today's AWS page.
 */
export function MachinesSettingsPage(props: {
  settings: CloudRunsSettings;
  onAwsDeleted: () => Promise<void>;
  page: MachinePage | undefined;
  onPage: (page: MachinePage | undefined) => void;
}): JSX.Element | null {
  useLocale();
  const { page, onPage } = props;
  const control = useAwsWorkerControl(props.settings, async () => { onPage(undefined); await props.onAwsDeleted(); });
  // One setup window for the whole screen: it stays when the instance
  // appears and its row turns into a machine to open.
  const setupView = useAwsSetupView(control);
  const thisMachine = useThisMachine();
  const measuredProblem = usePublishedAwsAttention();
  const [tab, setTab] = useState<MachinesTab>("remote");
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const remoteVmLink = useRemoteVmLink();
  const machineList = useMachineList();
  const vmSetup = useRemoteVmSetup(machineList.machines);
  const hosted = useHostedMachines(Boolean(thisMachine?.canHostMachines));
  // Create machine on an unprepared Mac prepares it first (A2), then opens
  // Create a machine (A3) once that preparation is done.
  const [preparingId, setPreparingId] = useState<string>();
  const [createOpen, setCreateOpen] = useState(false);
  const [creationShown, setCreationShown] = useState<string>();
  const [prepareError, setPrepareError] = useState<string>();
  // The AWS instance's first setup asks what its machine gets (mockup H1);
  // Cancel puts it off, and Setup asks again.
  const awsChoice = control.machineChoice && control.currentOperation ? `${control.currentOperation.operationId}:${control.machineChoice.machineId}` : undefined;
  const [awsChoiceClosed, setAwsChoiceClosed] = useState<string>();
  // A new attempt (Setup) asks again; the same one published again does not.
  useEffect(() => { if (control.busy) setAwsChoiceClosed(undefined); }, [control.busy]);
  const status = control.status;
  // This computer's machine on the instance: what it gets shows on its page.
  const awsMachine = machineList.machines?.machines.find((machine) => machine.awsInstanceId && machine.awsInstanceId === status?.handle?.instanceId);
  const awsMachineId = awsMachine?.id;
  // Measured here, not on the instance's page, so its mark in the list is
  // current when Machines opens.
  const checks = useAwsInstanceChecks(control, setupView, awsMachine?.lastReport?.program, awsMachineId);
  const vmIds = remoteVms(machineList.machines).map((machine) => machine.id);
  const waiting = useWaitingForChoice(awsMachineId ? [...vmIds, awsMachineId] : vmIds,
    [page?.id, control.currentOperation?.phase, ...vmIds.map((id) => vmSetup.running(id))].join(":"));
  const attention = measuredProblem || Boolean(status && awsStatusNeedsAttention(status));
  // A first setup has no instance yet but already runs: a second one is not offered.
  const awsInstance = control.configured ? "ready" : setupView.live || control.showProgress ? "setting-up" : status ? "none" : "checking";
  useEffect(() => { if (status && !status.configured) clearAwsAttention(); }, [status]);
  // An instance removed while its page is open (in AWS, or by Delete) leaves
  // nothing to show there: back to the list, which says what happened.
  const awsGone = page?.id === "aws" && Boolean(status) && !control.configured;
  // The same for a remote VM removed elsewhere, or a list that cannot be
  // read; its title follows a new name.
  const vm = page?.id === "remote-vm" ? machineList.machines?.machines.find((machine) => machine.id === page.machineId) : undefined;
  const vmGone = page?.id === "remote-vm" && (machineList.unavailable || Boolean(machineList.machines) && !vm);
  useEffect(() => { if (page?.id === "remote-vm" && vm && vm.name !== page.title) onPage({ ...page, title: vm.name }); }, [vm?.name]);
  // Only a list read in full says a machine is gone; a failed read does not.
  const hostedGone = page?.id === "hosted" && Boolean(hosted.view) && !hosted.view?.error && !hosted.view?.vms.some((item) => item.id === page.vmId);
  useEffect(() => { if (awsGone || vmGone || hostedGone) onPage(undefined); }, [awsGone, vmGone, hostedGone]);
  const prepared = hosted.preparation?.operationId === preparingId && hosted.preparation?.phase === "done";
  useEffect(() => { if (prepared) { setPreparingId(undefined); setCreateOpen(true); } }, [prepared]);
  const createMachine = (): void => {
    setPrepareError(undefined);
    if (hosted.view?.host.prepared) { setCreateOpen(true); return; }
    void hosted.prepare().then((snapshot) => setPreparingId(snapshot.operationId))
      .catch((failure: unknown) => setPrepareError(cleanIpcError(failure)));
  };
  const creation = hosted.creations.find((item) => item.operationId === creationShown);

  const dialogs = <>
    <AwsSetupProgressDialog control={control} view={setupView} />
    <AddMachineDialog open={adding} awsInstance={awsInstance} awsError={control.monitor.error} onClose={() => setAdding(false)}
      onAws={() => { setAdding(false); setConnecting(true); }}
      onRemoteVm={() => { setAdding(false); remoteVmLink.open(); }} />
    <RemoteVmLinkDialog link={remoteVmLink.link} onClose={remoteVmLink.close} />
    <RemoteVmSetupDialog setup={vmSetup.dialog} />
    <MachineChoiceDialog open={Boolean(awsChoice) && awsChoice !== awsChoiceClosed} busy={control.locked} onCancel={() => setAwsChoiceClosed(awsChoice)}
      onContinue={(choice) => void control.start(undefined, control.baseSpec, "setup", choice)}
      machineName={t("AWS instance")} machineId={control.machineChoice?.machineId} />
    <MachineChoiceDialog open={Boolean(vmSetup.choice.machineId)} machineId={vmSetup.choice.machineId} onCancel={vmSetup.choice.cancel} onContinue={vmSetup.choice.choose}
      machineName={machineList.machines?.machines.find((machine) => machine.id === vmSetup.choice.machineId)?.name ?? t("The VM")} />
    <AwsConnectDialog control={control} setupView={setupView} hasCredentials={props.settings.hasAwsCredentials}
      open={connecting} onClose={() => setConnecting(false)} />
    <HostedPrepareDialog snapshot={hosted.preparation} open={Boolean(preparingId)} onClose={() => setPreparingId(undefined)}
      onRetry={createMachine} />
    <HostedCreateDialog open={createOpen} onClose={() => setCreateOpen(false)}
      onCreated={(snapshot) => { setCreateOpen(false); hosted.track(snapshot); setCreationShown(snapshot.operationId); }} />
    <HostedCreatingDialog snapshot={creation} open={Boolean(creation)} onClose={() => setCreationShown(undefined)} />
  </>;
  if (page?.id === "aws" && control.configured) return <>{dialogs}<AwsInstancePage control={control} setupView={setupView} checks={checks} machineId={awsMachineId} /></>;
  if (page?.id === "hosted") return <>{dialogs}<HostedVmPage view={hosted.view} vmId={page.vmId} onDeleted={() => onPage(undefined)} /></>;
  if (page?.id === "remote-vm") return <>{dialogs}<RemoteVmPage list={machineList.machines} machineId={page.machineId} checks={vmSetup.checks(page.machineId)} settingUp={vmSetup.running(page.machineId)} onRemoved={() => onPage(undefined)} /></>;
  // The first read of this computer is quick; until it is in, the page
  // shows no tabs that would change under the pointer.
  if (thisMachine === undefined) return <div className="relative" data-testid="machines-page-loading">{dialogs}<LoadingBar label={t("Reading this computer")} /></div>;
  const allTabs: ReadonlyArray<{ key: MachinesTab; label: string }> = [{ key: "hosted", label: t("Hosted") }, { key: "remote", label: t("Remote") }];
  const tabs = thisMachine?.canHostMachines ? allTabs : allTabs.filter((item) => item.key === "remote");
  const shown = tabs.some((item) => item.key === tab) ? tab : "remote";
  return (
    <div className="machines-page" data-testid="machines-page">
      {dialogs}
      <ThisMachineSection info={thisMachine}>{hosted.view ? <HostedBars view={hosted.view} /> : null}</ThisMachineSection>
      <section className="gen-section">
        <div className="roles-toolbar">
          {tabs.length > 1 ? <SettingsFilterTabs label={t("Machines")} tabs={tabs} selected={shown} onSelect={setTab} testId="machines-tab" /> : null}
          <div className="roles-toolbar-spacer" />
          <Button type="button" className="roles-new-button" data-testid={shown === "hosted" ? "machines-create" : "machines-add"}
            disabled={shown === "hosted" && !hosted.view} onClick={shown === "hosted" ? createMachine : () => setAdding(true)}>
            <PlusIcon size={15} aria-hidden />
            {shown === "hosted" ? t("Create machine") : t("Add machine")}
          </Button>
        </div>
        {prepareError && shown === "hosted" ? <div className="gen-row-error" role="alert" data-testid="machines-create-error">{tMessage(prepareError)}</div> : null}
        <div className="gen-card machines-list">
          {shown === "hosted" ? <HostedMachines view={hosted.view} error={hosted.error} onOpen={(item) => {
            // A machine still being created opens its steps, not its page.
            const running = hosted.creations.find((made) => made.vmId === item.id && made.phase === "running");
            if (running) setCreationShown(running.operationId);
            else onPage({ id: "hosted", vmId: item.id, title: `${item.name} · Linux` });
          }} /> : (
            <RemoteMachines control={control} setupView={setupView} connectOpen={connecting}
              attention={attention} list={machineList.machines} vmSetup={vmSetup} waiting={waiting} awsMachineId={awsMachineId}
              onOpenRemoteVm={(machine) => onPage({ id: "remote-vm", machineId: machine.id, title: machine.name })}
              onOpenAws={() => onPage({ id: "aws", title: t("AWS instance") })} />
          )}
        </div>
      </section>
    </div>
  );
}
