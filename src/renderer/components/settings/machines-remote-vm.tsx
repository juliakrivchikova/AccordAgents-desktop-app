import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { CreateMachineInviteResult, MachineListResult, MachineRecord } from "../../../shared/machineLink";
import { cleanIpcError } from "../../lib/ipc-error";
import { useCopyFeedback } from "../primitives";
import { machineClock, machineWhen } from "../../../shared/machineStartTexts";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { gb } from "./machines-hosted";

/** A Server link being made, made, or refused. */
export type RemoteVmLink = { state: "making" } | { state: "made"; made: CreateMachineInviteResult } | { state: "failed"; error: string };

/**
 * Get link: a new link each time, made when it is asked for (a link works
 * once). An answer that comes after the dialog was closed or asked again is
 * dropped.
 */
export function useRemoteVmLink(): { link: RemoteVmLink | undefined; open: () => void; close: () => void } {
  const [link, setLink] = useState<RemoteVmLink>();
  const asked = useRef(0);
  const open = (): void => {
    const mine = ++asked.current;
    setLink({ state: "making" });
    void window.consensus.createMachineInvite()
      .then((made) => { if (asked.current === mine) setLink({ state: "made", made }); })
      .catch((failure: unknown) => { if (asked.current === mine) setLink({ state: "failed", error: cleanIpcError(failure) }); });
  };
  const close = (): void => { asked.current++; setLink(undefined); };
  return { link, open, close };
}

/** Remote → Add machine → Remote VM → Get link (mockup B3). The machine made
 *  with it appears in Remote once this computer accepts it. */
export function RemoteVmLinkDialog(props: { link: RemoteVmLink | undefined; onClose: () => void }): JSX.Element {
  useLocale();
  const feedback = useCopyFeedback();
  const made = props.link?.state === "made" ? props.link.made : undefined;
  const error = props.link?.state === "failed" ? props.link.error : undefined;
  return (
    <AwsDialog
      open={Boolean(props.link)}
      title={t("Server link for a remote VM")}
      description={t("The link goes to whoever creates the VM. A VM created with it connects to this server and appears here.")}
      testId="machines-remote-vm-link"
      onClose={props.onClose}
      actions={<Button type="button" size="sm" data-testid="machines-remote-vm-link-done" onClick={props.onClose}>{t("Done")}</Button>}
    >
      <div className="flex items-center gap-2">
        <Input readOnly value={made?.link ?? ""} placeholder={error ? "" : t("Making the link…")} aria-label={t("Server link")}
          data-testid="machines-remote-vm-link-value" onFocus={(event) => event.currentTarget.select()} />
        <Button type="button" variant="outline" size="sm" disabled={!made} data-testid="machines-remote-vm-link-copy"
          onClick={() => { if (made) void feedback.copy(made.link); }}>
          {feedback.result === "copied" ? t("Copied") : feedback.result === "failed" ? t("Copy failed") : t("Copy")}
        </Button>
      </div>
      {error ? <div className="gen-row-error" role="alert">{tMessage(error)}</div>
        : <div className="text-ui-12 text-ui-text-2">{t("The link works once and expires in 24 hours. It lets only one machine connect to the server.")}</div>}
    </AwsDialog>
  );
}

/** The remote VMs that joined by a Server link. An AWS instance that joined
 *  by itself is shown as the AWS instance, not here. */
export function remoteVms(list: MachineListResult | undefined): MachineRecord[] {
  return list?.machines.filter((machine) => machine.joinedByLink && !machine.awsInstanceId) ?? [];
}

/** Where a remote VM stands, in its row and on its page (mockups D5, H3):
 *  a start of it waiting for confirmation is said first. */
export function RemoteVmState(props: { machine: MachineRecord; connected: boolean; waitingStart?: boolean; place: "row" | "page" }): JSX.Element {
  useLocale();
  if (props.connected) return props.place === "page" ? <>{t("Running")}</> : <>{t("Connected")}</>;
  if (props.waitingStart) return <>{t("Waiting for start confirmation")}</>;
  return props.machine.lastSeenAt ? <>{t("Offline")}</> : <AwsWaiting>{t("Connecting to the server…")}</AwsWaiting>;
}

/** How long a move to another server may take before its page says it has
 *  not finished, when the VM has not said yet that it failed. */
const MOVE_UNFINISHED_MS = 10 * 60_000;

/** Its move to the server this computer uses has not finished (mockup v16
 *  G): the VM said it failed, or it has not greeted there for a while. */
export function remoteVmMoveUnfinished(machine: MachineRecord, now = Date.now()): boolean {
  if (!machine.serverMove) return false;
  return Boolean(machine.lastReport?.serverMoveFailure) || now - Date.parse(machine.serverMove.since) > MOVE_UNFINISHED_MS;
}

export function remoteVmMoveText(machine: MachineRecord): string {
  const reason = machine.lastReport?.serverMoveFailure?.reason.trim().replace(/\.+$/, "");
  return reason
    ? t("Moving to the new server has not finished: {reason}. The VM tries again every 5 minutes and works through the old server meanwhile. The old server is needed until the move finishes: a machine that loses it has to be set up again.", { reason })
    : t("Moving to the new server has not finished. The VM tries again every 5 minutes and works through the old server meanwhile. The old server is needed until the move finishes: a machine that loses it has to be set up again.");
}

/** The Connection row of its page (D5, D6, D8). */
export function remoteVmConnectionText(machine: MachineRecord, connected: boolean, startRequestedAt: string | undefined): string {
  if (connected) return t("Connected to the server.");
  if (startRequestedAt) return t("Not connected: waiting for start confirmation (requested at {time}).", { time: machineClock(startRequestedAt) });
  return machine.lastSeenAt ? t("Not connected now. Last connected {when}.", { when: t(machineWhen(machine.lastSeenAt)) }) : t("Not connected to the server yet.");
}

/** «Ubuntu 24.04 · 6 cores · 32 GB RAM · 200 GB disk · Remote VM», as far as
 *  the VM said it. */
export function remoteVmSpecs(machine: MachineRecord): string[] {
  const system = machine.lastReport?.system;
  if (!system) return [t("Remote VM")];
  return [
    system.os,
    t("{count} cores", { count: system.cores }),
    t("{size} GB RAM", { size: gb(system.memoryBytes) }),
    ...(system.diskBytes ? [t("{size} GB disk", { size: gb(system.diskBytes) })] : []),
    t("Remote VM")
  ];
}
