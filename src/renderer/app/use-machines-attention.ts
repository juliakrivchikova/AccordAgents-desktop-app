import { useEffect, useState } from "react";
import type { MachineListResult } from "../../shared/machineLink";
import type { MachineStartsView } from "../../shared/machineDiskKey";
import { quotedMachineName } from "../../shared/machineStartTexts";
import type { HostedVm } from "../../shared/types";
import { t, type AppText } from "../lib/i18n";
import { useMachineStarts } from "./use-machine-starts";
import { useMachineList } from "../components/settings/use-machine-list";
import { remoteVmMoveUnfinished, remoteVms } from "../components/settings/machines-remote-vm";
import { useRemoteVmNeeds, useWaitingForChoice, type RemoteVmNeed } from "./use-remote-vm-needs";
import { awsStatusNeedsAttention, usePublishedAwsAttention } from "../components/settings/use-aws-attention";

/** One thing a machine waits for the User to do in Settings → Machines. */
export interface MachineAttention { key: string; text: string }

const HOSTED_READ_MS = 5 * 60_000;
/** The mark beside Settings is always there, so it reads the AWS status
 *  seldom; Settings, while open, reads it every minute as before. */
const STATUS_POLL_MS = 5 * 60_000;
export const SETTINGS_STATUS_POLL_MS = 60_000;

/** True when something about the AWS instance needs the User: a problem its
 *  status reports, or one measured on it, for screens that do not watch the
 *  instance themselves (Machines has the status already). */
export function useAwsAttention(pollMs = STATUS_POLL_MS): boolean {
  const measured = usePublishedAwsAttention();
  const [statusProblem, setStatusProblem] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const read = (): void => {
      void window.consensus.getAwsWorkerStatus().then((status) => {
        if (cancelled) return;
        setStatusProblem(awsStatusNeedsAttention(status));
      }).catch(() => undefined);
    };
    read();
    const timer = setInterval(read, pollMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [pollMs]);
  return statusProblem || measured;
}

/** The machines on this Mac that failed, read now and then while it hosts
 *  any: their state comes from Lima, which says nothing by itself. A Mac
 *  that hosts none is read once, then told when one is made. */
function useFailedHostedVms(): HostedVm[] {
  const [vms, setVms] = useState<HostedVm[]>([]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const take = (list: HostedVm[]): void => {
      if (cancelled) return;
      setVms(list.filter((vm) => vm.state === "failed" || vm.state === "disk-failed"));
      if (list.length && !timer) timer = setInterval(read, HOSTED_READ_MS);
      else if (!list.length && timer) { clearInterval(timer); timer = undefined; }
    };
    const read = (): void => { void window.consensus.getHostedMachines().then((view) => take(view.vms), () => undefined); };
    read();
    const off = window.consensus.onHostedMachinesUpdated((view) => take(view.vms));
    return () => { cancelled = true; clearInterval(timer); off(); };
  }, []);
  return vms;
}

/** What each machine waits for, one line per thing, in the order the User
 *  meets them in Settings → Machines. */
export function machinesAttention(input: {
  starts: MachineStartsView; list: MachineListResult | undefined; need: (machineId: string) => RemoteVmNeed | undefined;
  waiting: ReadonlySet<string>; awsMachineId: string | undefined; awsProblem: boolean; failedHosted: readonly HostedVm[];
}): MachineAttention[] {
  const { list } = input;
  const items: MachineAttention[] = [];
  const add = (key: string, name: string, what: AppText): void => { items.push({ key, text: `${name}: ${t(what)}` }); };
  if (input.awsProblem) add("aws", t("AWS instance"), "needs attention");
  if (input.awsMachineId && input.waiting.has(input.awsMachineId)) add("aws-setup", t("AWS instance"), "setup to be finished");
  for (const request of input.starts.requests) {
    if (!request.confirmedAt) add(`start:${request.requestId}`, quotedMachineName(request.machineName), "start to be confirmed");
  }
  for (const machine of remoteVms(list)) {
    const name = quotedMachineName(machine.name);
    if (remoteVmMoveUnfinished(machine)) add(`move:${machine.id}`, name, "still on the old server");
    if (!list?.status.find((item) => item.machineId === machine.id)?.connected) continue;
    const need = input.need(machine.id) ?? (input.waiting.has(machine.id) ? "setup" : undefined);
    if (need) add(`need:${machine.id}`, name, need === "sign-ins" ? "sign-ins needed" : "setup to be finished");
  }
  for (const vm of input.failedHosted) add(`hosted:${vm.id}`, quotedMachineName(vm.name), "needs attention");
  return items;
}

/**
 * Everything any machine waits for the User to do: a start to confirm, a
 * setup or sign-ins to finish, an AWS problem. The
 * mark next to Settings stays while one is left (the User, 2026-12-20).
 */
export function useMachinesAttention(statusPollMs?: number): MachineAttention[] {
  const starts = useMachineStarts();
  const { machines: list } = useMachineList();
  const { need, version } = useRemoteVmNeeds(list);
  const awsMachineId = list?.machines.find((machine) => machine.awsInstanceId)?.id;
  const ids = [...remoteVms(list).map((machine) => machine.id), ...awsMachineId ? [awsMachineId] : []];
  // A setup's end (its checks) or a change of the list reads the choices again.
  const waiting = useWaitingForChoice(ids, `${version}:${list?.machines.length ?? 0}`);
  const awsProblem = useAwsAttention(statusPollMs);
  const failedHosted = useFailedHostedVms();
  return machinesAttention({ starts, list, need, waiting, awsMachineId, awsProblem, failedHosted });
}
