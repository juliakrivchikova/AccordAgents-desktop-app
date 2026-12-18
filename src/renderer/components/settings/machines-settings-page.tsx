import { useEffect, useState } from "react";
import { PlusIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { LoadingBar } from "@/components/ui/loading-bar";
import type { CloudRunsSettings } from "../../../shared/types";
import { AwsConnectDialog } from "./aws-connect-section";
import { AwsInstancePage } from "./aws-settings-page";
import { AwsSetupProgressDialog, useAwsSetupView } from "./aws-setup-progress";
import { AddMachineDialog } from "./machines-add-dialog";
import { HostedEmpty, RemoteMachines } from "./machines-list";
import { RemoteVmLinkDialog, useRemoteVmLink } from "./machines-remote-vm";
import { RemoteVmPage } from "./machines-remote-vm-page";
import { RemoteVmSetupDialog } from "./machines-remote-vm-setup";
import { useRemoteVmSetup } from "./use-remote-vm-setup";
import { SettingsFilterTabs } from "./settings-filter-tabs";
import { ThisMachineSection, useThisMachine } from "./this-machine-section";
import { awsStatusNeedsAttention, clearAwsAttention, usePublishedAwsAttention } from "./use-aws-attention";
import { useAwsInstanceChecks } from "./use-aws-instance-checks";
import { useAwsWorkerControl } from "./use-aws-worker-control";
import { useMachineList } from "./use-machine-list";

/** The page of one machine, opened from the list; Settings shows its title
 *  and a way back. */
export type MachinePage = { id: "aws"; title: string } | { id: "remote-vm"; machineId: string; title: string };

type MachinesTab = "hosted" | "remote";
const TABS: ReadonlyArray<{ key: MachinesTab; label: string }> = [{ key: "hosted", label: "Hosted" }, { key: "remote", label: "Remote" }];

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
  const { page, onPage } = props;
  const control = useAwsWorkerControl(props.settings, async () => { onPage(undefined); await props.onAwsDeleted(); });
  // One setup window for the whole screen: it stays when the instance
  // appears and its row turns into a machine to open.
  const setupView = useAwsSetupView(control);
  // Measured here, not on the instance's page, so its mark in the list is
  // current when Machines opens.
  const checks = useAwsInstanceChecks(control, setupView);
  const thisMachine = useThisMachine();
  const measuredProblem = usePublishedAwsAttention();
  const [tab, setTab] = useState<MachinesTab>("remote");
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const remoteVmLink = useRemoteVmLink();
  const machineList = useMachineList();
  const vmSetup = useRemoteVmSetup(machineList.machines);
  const status = control.status;
  const attention = measuredProblem || Boolean(status && awsStatusNeedsAttention(status));
  // A first setup has no instance yet but already runs: a second one is not offered.
  const awsInstance = control.configured ? "ready" : setupView.live || control.showProgress ? "setting-up" : status ? "none" : "checking";
  useEffect(() => { if (status && !status.configured) clearAwsAttention(); }, [status]);
  // An instance removed while its page is open (in AWS, or by Delete) leaves
  // nothing to show there: back to the list, which says what happened.
  const awsGone = page?.id === "aws" && Boolean(status) && !control.configured;
  useEffect(() => { if (awsGone) onPage(undefined); }, [awsGone]);
  // The same for a remote VM removed elsewhere, or a list that cannot be
  // read; its title follows a new name.
  const vm = page?.id === "remote-vm" ? machineList.machines?.machines.find((machine) => machine.id === page.machineId) : undefined;
  const vmGone = page?.id === "remote-vm" && (machineList.unavailable || Boolean(machineList.machines) && !vm);
  useEffect(() => { if (vmGone) onPage(undefined); }, [vmGone]);
  useEffect(() => { if (page?.id === "remote-vm" && vm && vm.name !== page.title) onPage({ ...page, title: vm.name }); }, [vm?.name]);

  const dialogs = <>
    <AwsSetupProgressDialog control={control} view={setupView} />
    <AddMachineDialog open={adding} awsInstance={awsInstance} awsError={control.monitor.error} onClose={() => setAdding(false)}
      onAws={() => { setAdding(false); setConnecting(true); }}
      onRemoteVm={() => { setAdding(false); remoteVmLink.open(); }} />
    <RemoteVmLinkDialog link={remoteVmLink.link} onClose={remoteVmLink.close} />
    <RemoteVmSetupDialog setup={vmSetup.dialog} />
    <AwsConnectDialog control={control} setupView={setupView} hasCredentials={props.settings.hasAwsCredentials}
      open={connecting} onClose={() => setConnecting(false)} />
  </>;
  if (page?.id === "aws" && control.configured) return <>{dialogs}<AwsInstancePage control={control} setupView={setupView} checks={checks} /></>;
  if (page?.id === "remote-vm") return <>{dialogs}<RemoteVmPage list={machineList.machines} machineId={page.machineId} onRemoved={() => onPage(undefined)} /></>;
  // The first read of this computer is quick; until it is in, the page
  // shows no tabs that would change under the pointer.
  if (thisMachine === undefined) return <div className="relative" data-testid="machines-page-loading">{dialogs}<LoadingBar label="Reading this computer" /></div>;
  const tabs = thisMachine?.canHostMachines ? TABS : TABS.filter((item) => item.key === "remote");
  const shown = tabs.some((item) => item.key === tab) ? tab : "remote";
  return (
    <div className="machines-page" data-testid="machines-page">
      {dialogs}
      <ThisMachineSection info={thisMachine} />
      <section className="gen-section">
        <div className="roles-toolbar">
          {tabs.length > 1 ? <SettingsFilterTabs label="Machines" tabs={tabs} selected={shown} onSelect={setTab} testId="machines-tab" /> : null}
          <div className="roles-toolbar-spacer" />
          {shown === "hosted" ? (
            <Button type="button" className="roles-new-button" data-testid="machines-create" disabled>
              <PlusIcon size={15} aria-hidden />
              Create machine
            </Button>
          ) : (
            <Button type="button" className="roles-new-button" data-testid="machines-add" onClick={() => setAdding(true)}>
              <PlusIcon size={15} aria-hidden />
              Add machine
            </Button>
          )}
        </div>
        <div className="gen-card machines-list">
          {shown === "hosted" ? <HostedEmpty /> : (
            <RemoteMachines control={control} setupView={setupView} connectOpen={connecting}
              attention={attention} list={machineList.machines} vmSetup={vmSetup}
              onOpenRemoteVm={(machine) => onPage({ id: "remote-vm", machineId: machine.id, title: machine.name })}
              onOpenAws={() => onPage({ id: "aws", title: "AWS instance" })} />
          )}
        </div>
      </section>
    </div>
  );
}
