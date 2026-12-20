import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { HostedMachinesView, HostedSizeLimits, HostedVm } from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import { useAsyncAction } from "../../lib/use-async-action";
import { AwsConfirmDialog, AwsDialog } from "./aws-dialog";
import { Card, Row, Summary } from "./aws-row";
import { gb, HostedVmState, ownerServer } from "./machines-hosted";
import { HostedSizeFields, type HostedSize } from "./machines-hosted-size";

/**
 * A machine on this Mac (mockup A6). The admin of this Mac only sizes it and
 * deletes it (the User, 2026-12-17): its owner's chats are on its owner's
 * server, and AccordAgents does not show them here.
 */
export function HostedVmPage(props: { view: HostedMachinesView | undefined; vmId: string; onDeleted: () => void }): JSX.Element | null {
  const [sizing, setSizing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const removal = useAsyncAction();
  const vm = props.view?.vms.find((item) => item.id === props.vmId);
  if (!vm) return null;
  const owner = vm.ownerName || "Its owner";
  // Removed by its owner (mockup v16 E4): its disk can never open again, so
  // only Delete is left.
  const removed = vm.state === "removed";
  const used = vm.diskUsedBytes !== undefined ? ` · ${gb(vm.diskUsedBytes)} GB of the disk used` : "";
  return (
    <div className="gen-aws-page" data-testid="hosted-vm-page">
      <Card>
        <Summary stateTestId="hosted-vm-state" state={vm.state === "running" ? "Running" : removed ? `Removed by ${vm.ownerName || "its owner"}` : <HostedVmState vm={vm} />}
          specs={<><span>{vm.system}</span><span>{vm.cpus} cores</span><span>{gb(vm.memoryBytes)} GB RAM</span><span>{gb(vm.diskBytes)} GB disk</span></>} />
        {vm.detail && vm.state !== "running" ? <><div className="gen-card-divider" /><Row title="What it says" desc={vm.detail} testId="hosted-vm-detail" /></> : null}
      </Card>
      <Card title="Owner">
        <Row testId="hosted-vm-owner" title={vm.ownerName ? ownerServer(vm) : "Its owner’s server"}
          desc={removed
            ? `${owner} removed this machine. ${owner}’s server no longer releases its disk key, so it cannot start again.`
            : `${vm.state === "running" ? "Connected · the" : "The"} machine runs ${owner}’s agents. ${owner}’s chats are on that server; AccordAgents does not show them here.`} />
      </Card>
      <Card title="Size">
        <Row title="Memory, processors, disk"
          desc={`${gb(vm.memoryBytes)} GB · ${vm.cpus} cores · ${gb(vm.diskBytes)} GB${used}.${removed ? "" : " Memory can be made smaller, but not below what the machine uses; the disk only grows."}`}
          action={removed ? undefined : { label: "Change size…", onClick: () => setSizing(true), testId: "hosted-vm-size", disabled: vm.state === "creating" }} />
      </Card>
      <Card>
        <Row title="Delete machine" desc={removed ? `Deletes the machine and frees its ${gb(vm.diskBytes)} GB on this Mac.` : `Deletes the machine and everything on its disk. ${owner}’s server and chats stay.`}
          action={{ label: "Delete…", onClick: () => { removal.setError(undefined); setDeleting(true); }, testId: "hosted-vm-delete" }} />
      </Card>
      <HostedResizeDialog vm={vm} open={sizing} onClose={() => setSizing(false)} onChanged={() => setSizing(false)} />
      <AwsConfirmDialog open={deleting} title={`Delete ${vm.name}’s machine?`} danger pending={removal.pending} error={removal.error}
        description={`Everything on its disk is deleted. ${owner}’s server and chats stay.`}
        confirmLabel="Delete" testId="hosted-vm-delete-dialog" onConfirm={() => void removal.run(async () => { await window.consensus.deleteHostedMachine(vm.id); setDeleting(false); props.onDeleted(); })} onClose={() => setDeleting(false)} />
    </div>
  );
}

/** Change size (mockup A7): the machine restarts to take it. */
function HostedResizeDialog(props: { vm: HostedVm; open: boolean; onClose: () => void; onChanged: () => void }): JSX.Element {
  const { vm } = props;
  const current: HostedSize = { memoryGiB: gb(vm.memoryBytes), cpus: vm.cpus, diskGiB: Math.ceil(vm.diskBytes / 1024 ** 3) };
  const [limits, setLimits] = useState<HostedSizeLimits>();
  const [size, setSize] = useState<HostedSize>(current);
  const saving = useAsyncAction();
  useEffect(() => {
    if (!props.open) return;
    setSize(current); saving.setError(undefined); setLimits(undefined);
    void window.consensus.getHostedSizeLimits(vm.id).then(setLimits).catch((failure: unknown) => saving.setError(cleanIpcError(failure)));
  }, [props.open]);
  const changed = size.memoryGiB !== current.memoryGiB || size.cpus !== current.cpus || size.diskGiB !== current.diskGiB;
  return (
    <AwsDialog open={props.open} title="Change size" testId="hosted-resize" busy={saving.pending} onClose={props.onClose}
      description={`${vm.name}’s machine restarts to take the new size and starts again once ${vm.ownerName || "its owner"} confirms its start.`}
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={saving.pending} onClick={props.onClose}>Cancel</Button>
        <Button type="button" size="sm" data-testid="hosted-resize-submit" disabled={!limits || !changed || saving.pending}
          onClick={() => void saving.run(async () => { await window.consensus.resizeHostedMachine({ vmId: vm.id, ...size }); props.onChanged(); })}>Change size</Button>
      </>}
    >
      {limits ? <div className="flex flex-col gap-4">
        <HostedSizeFields limits={limits} size={size} current={current} onChange={setSize} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          Disk only grows: at least {limits.minDiskGiB} GB. Memory: at least {limits.minMemoryGiB} GB.
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Free on this Mac: {Math.max(0, limits.maxMemoryGiB - current.memoryGiB)} GB memory · {Math.max(0, limits.maxDiskGiB - current.diskGiB)} GB disk.
        </p>
      </div> : null}
      {saving.error ? <div className="gen-row-error" role="alert" data-testid="hosted-resize-error">{saving.error}</div> : null}
    </AwsDialog>
  );
}
