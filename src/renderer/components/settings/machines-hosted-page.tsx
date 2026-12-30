import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { HostedMachinesView, HostedSizeLimits, HostedVm } from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import { useAsyncAction } from "../../lib/use-async-action";
import { AwsConfirmDialog, AwsDialog } from "./aws-dialog";
import { Card, Row, Summary } from "./aws-row";
import { gb, HostedVmState } from "./machines-hosted";
import { HostedSizeFields, type HostedSize } from "./machines-hosted-size";

/**
 * A machine on this Mac (mockup A6). The admin of this Mac only sizes it and
 * deletes it (the User, 2026-12-17): its chats are on its server, and
 * AccordAgents does not show them here. No person is named (2026-12-20).
 */
export function HostedVmPage(props: { view: HostedMachinesView | undefined; vmId: string; onDeleted: () => void }): JSX.Element | null {
  useLocale();
  const [sizing, setSizing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const removal = useAsyncAction();
  const vm = props.view?.vms.find((item) => item.id === props.vmId);
  if (!vm) return null;
  // Removed on its server (mockup v16 E4): its disk can never open again, so
  // only Delete is left.
  const removed = vm.state === "removed";
  const memory = gb(vm.memoryBytes);
  const disk = gb(vm.diskBytes);
  const used = vm.diskUsedBytes !== undefined ? gb(vm.diskUsedBytes) : undefined;
  const sizeDesc = used !== undefined
    ? (removed
      ? t("{memory} GB · {cpus} cores · {disk} GB · {used} GB of the disk used.", { memory, cpus: vm.cpus, disk, used })
      : t("{memory} GB · {cpus} cores · {disk} GB · {used} GB of the disk used. Memory can be made smaller, but not below what the machine uses; the disk only grows.", { memory, cpus: vm.cpus, disk, used }))
    : (removed
      ? t("{memory} GB · {cpus} cores · {disk} GB.", { memory, cpus: vm.cpus, disk })
      : t("{memory} GB · {cpus} cores · {disk} GB. Memory can be made smaller, but not below what the machine uses; the disk only grows.", { memory, cpus: vm.cpus, disk }));
  return (
    <div className="gen-aws-page" data-testid="hosted-vm-page">
      <Card>
        <Summary stateTestId="hosted-vm-state" state={vm.state === "running" ? t("Running") : removed ? t("Removed on the server") : <HostedVmState vm={vm} />}
          specs={<><span>{vm.system}</span><span>{t("{count} cores", { count: vm.cpus })}</span><span>{t("{size} GB RAM", { size: memory })}</span><span>{t("{size} GB disk", { size: disk })}</span></>} />
        {vm.detail && vm.state !== "running" ? <><div className="gen-card-divider" /><Row title={t("What it says")} desc={tMessage(vm.detail)} testId="hosted-vm-detail" /></> : null}
      </Card>
      <Card title={t("Server")}>
        <Row testId="hosted-vm-owner" title={removed ? t("Removed on the server") : t("The server from its link")}
          desc={removed
            ? t("The server no longer releases its disk key, so the machine cannot start again.")
            : vm.state === "running"
              ? t("Connected · the machine runs that server’s agents. Their chats are on that server; AccordAgents does not show them here.")
              : t("The machine runs that server’s agents. Their chats are on that server; AccordAgents does not show them here.")} />
      </Card>
      <Card title={t("Size")}>
        <Row title={t("Memory, processors, disk")}
          desc={sizeDesc}
          action={removed ? undefined : { label: t("Change size…"), onClick: () => setSizing(true), testId: "hosted-vm-size", disabled: vm.state === "creating" }} />
      </Card>
      <Card>
        <Row title={t("Delete machine")} desc={removed ? t("Deletes the machine and frees its {disk} GB on this Mac.", { disk }) : t("Deletes the machine and everything on its disk. The server and its chats stay.")}
          action={{ label: t("Delete…"), onClick: () => { removal.setError(undefined); setDeleting(true); }, testId: "hosted-vm-delete" }} />
      </Card>
      <HostedResizeDialog vm={vm} open={sizing} onClose={() => setSizing(false)} onChanged={() => setSizing(false)} />
      <AwsConfirmDialog open={deleting} title={t("Delete “{name}”?", { name: vm.name })} danger pending={removal.pending} error={removal.error}
        description={t("Everything on its disk is deleted. The server and its chats stay.")}
        confirmLabel={t("Delete")} testId="hosted-vm-delete-dialog" onConfirm={() => void removal.run(async () => { await window.consensus.deleteHostedMachine(vm.id); setDeleting(false); props.onDeleted(); })} onClose={() => setDeleting(false)} />
    </div>
  );
}

/** Change size (mockup A7): the machine restarts to take it. */
function HostedResizeDialog(props: { vm: HostedVm; open: boolean; onClose: () => void; onChanged: () => void }): JSX.Element {
  useLocale();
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
    <AwsDialog open={props.open} title={t("Change size")} testId="hosted-resize" busy={saving.pending} onClose={props.onClose}
      description={t("“{name}” restarts to take the new size and starts again once its start is confirmed.", { name: vm.name })}
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={saving.pending} onClick={props.onClose}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="hosted-resize-submit" disabled={!limits || !changed || saving.pending}
          onClick={() => void saving.run(async () => { await window.consensus.resizeHostedMachine({ vmId: vm.id, ...size }); props.onChanged(); })}>{t("Change size")}</Button>
      </>}
    >
      {limits ? <div className="flex flex-col gap-4">
        <HostedSizeFields limits={limits} size={size} current={current} onChange={setSize} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("Disk only grows: at least {disk} GB. Memory: at least {memory} GB.", { disk: limits.minDiskGiB, memory: limits.minMemoryGiB })}
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("Free on this Mac: {memory} GB memory · {disk} GB disk.", {
            memory: Math.max(0, limits.maxMemoryGiB - current.memoryGiB),
            disk: Math.max(0, limits.maxDiskGiB - current.diskGiB)
          })}
        </p>
      </div> : null}
      {saving.error ? <div className="gen-row-error" role="alert" data-testid="hosted-resize-error">{tMessage(saving.error)}</div> : null}
    </AwsDialog>
  );
}
