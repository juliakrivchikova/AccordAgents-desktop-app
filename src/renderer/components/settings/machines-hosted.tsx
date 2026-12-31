import { t, tc, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { HostedMachinesView, HostedVm } from "../../../shared/types";
import { AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";
import { MachineLinkRow } from "./machines-list";

const GIB = 1024 ** 3;

/** Sizes as macOS says them: 32 GB for 32 GiB. */
export function gb(bytes: number): number {
  return Math.round(bytes / GIB);
}

/** A machine's color in the list and in the bars of This machine, by its
 *  place on this Mac. */
export function hostedColor(view: HostedMachinesView, vm: HostedVm): number {
  return (view.vms.findIndex((item) => item.id === vm.id) % 10) + 1;
}

export function hostedSpecs(vm: HostedVm): string {
  return t("{memory} GB · {cpus} cores · {disk} GB disk", {
    memory: gb(vm.memoryBytes),
    cpus: vm.cpus,
    disk: gb(vm.diskBytes)
  });
}

/** Where a machine on this Mac stands, in its row and on its page. Impersonal:
 *  no person is named (the User, 2026-12-20). */
export function HostedVmState(props: { vm: HostedVm }): JSX.Element {
  useLocale();
  const { vm } = props;
  switch (vm.state) {
    case "running": return <>{t("Running · connected to the server")}</>;
    case "creating": return <AwsWaiting>{t("Creating…")}</AwsWaiting>;
    case "setting-up": return <AwsWaiting>{t("Setting up…")}</AwsWaiting>;
    case "starting": return <AwsWaiting>{t("Starting…")}</AwsWaiting>;
    case "waiting-owner": return <>{t("Waiting to be accepted")}</>;
    case "waiting-link": return <>{t("Waiting for its Server link")}</>;
    case "stopped": return <>{t("Stopped")}</>;
    case "failed": return <>{t("Needs attention")}</>;
    // Its encrypted disk (agreement on disk encryption, §12; mockup v16 E3).
    case "waiting-start": return <>{t("Waiting for start confirmation")}</>;
    case "waiting-server": return <>{t("Waiting for the server")}</>;
    case "removed": return <>{t("Removed on the server. The server no longer releases its disk key")}</>;
    case "old-copy": return <>{t("This disk is an old copy and cannot be opened")}</>;
    case "copy-running": return <>{t("Another copy of this machine is connected to the server")}</>;
    case "disk-failed": return <>{t("Could not finish its encrypted disk. Delete it and create it again with a new link")}</>;
  }
}

/** Hosted (mockup A5): the machines on this Mac, each opening its page. */
export function HostedMachines(props: {
  view: HostedMachinesView | undefined;
  error: string | undefined;
  onOpen: (vm: HostedVm) => void;
}): JSX.Element {
  useLocale();
  const { view } = props;
  if (!view) return props.error ? <Row title={t("Machines on this Mac")} error={tMessage(props.error)} /> : <Row title={<AwsWaiting>{t("Reading this Mac…")}</AwsWaiting>} />;
  if (view.host.otherAccount) {
    return <Row testId="machines-hosted-other-account" title={t("Prepared for another account")}
      desc={t("Another account of this Mac manages its machines. Create machine prepares this Mac for machines of this account, with an administrator's password.")} />;
  }
  if (view.error && view.vms.length === 0) return <Row title={t("Machines on this Mac")} error={tMessage(view.error)} />;
  if (view.vms.length === 0) return <HostedEmpty />;
  return <>
    {view.vms.map((vm, index) => (
      <div key={vm.id}>
        {index > 0 ? <div className="gen-card-divider" /> : null}
        <MachineLinkRow testId={`machines-hosted-${vm.id}`} attention={vm.state === "failed" || vm.state === "disk-failed"} onOpen={() => props.onOpen(vm)}
          title={<><span className={`gen-aws-swatch is-c${hostedColor(view, vm)}`} aria-hidden />{vm.name} · Linux</>}
          specs={<><span>{hostedSpecs(vm)}</span><span><HostedVmState vm={vm} /></span></>} />
      </div>
    ))}
    {view.error ? <Row title={t("Machines on this Mac")} error={tMessage(view.error)} /> : null}
  </>;
}

/** Hosted with no virtual machine on this Mac yet. */
export function HostedEmpty(): JSX.Element {
  useLocale();
  return (
    <Row testId="machines-hosted-empty" title={t("No virtual machines on this Mac yet")}
      desc={t("Each machine runs here and connects to the server whose link is pasted when it is created. The first one also prepares this Mac.")} />
  );
}

/** This machine, once it hosts machines (mockup A5): that they run and
 *  start with the Mac, and how its memory and disk are shared. */
export function HostedBars(props: { view: HostedMachinesView }): JSX.Element | null {
  useLocale();
  const { view } = props;
  if (view.vms.length === 0) return null;
  const { capacity } = view;
  const memoryGiven = view.vms.reduce((sum, vm) => sum + vm.memoryBytes, 0);
  const memoryFree = Math.max(0, capacity.memoryBytes - capacity.keptMemoryBytes - memoryGiven);
  const diskGiven = view.vms.reduce((sum, vm) => sum + vm.diskBytes, 0);
  return <>
    <div className="gen-card-divider" />
    <Row testId="this-machine-hosting" title={t("Virtual machines")} desc={t("Running · start with the Mac")} />
    <div className="gen-card-divider" />
    <SharedRow testId="this-machine-memory" title={tc("machine", "Memory")} view={view} size={(vm) => vm.memoryBytes}
      given={memoryGiven} free={memoryFree} kept={capacity.keptMemoryBytes} />
    <div className="gen-card-divider" />
    <SharedRow testId="this-machine-disk" title={t("Disk")} view={view} size={(vm) => vm.diskBytes}
      given={diskGiven} free={capacity.freeDiskBytes} kept={capacity.keptDiskBytes} />
  </>;
}

function SharedRow(props: {
  title: string; view: HostedMachinesView; size: (vm: HostedVm) => number;
  given: number; free: number; kept: number; testId: string;
}): JSX.Element {
  useLocale();
  const text = t("{given} GB given · {free} GB free · {kept} GB kept for macOS", {
    given: gb(props.given),
    free: gb(props.free),
    kept: gb(props.kept)
  });
  return (
    <div className="gen-row gen-row-stack" data-testid={props.testId}>
      <div className="gen-row-text">
        <div className="gen-row-title">{props.title}</div>
        <div className="gen-row-desc">{text}</div>
      </div>
      <div className="gen-aws-disk-bar" role="img" aria-label={text}>
        {props.view.vms.map((vm) => (
          <span key={vm.id} className={`is-c${hostedColor(props.view, vm)}`} style={{ flex: `${props.size(vm)} 1 0px` }} />
        ))}
        <span className="gen-aws-disk-free" style={{ flex: `${props.free} 1 0px` }} />
        <span className="is-swap" style={{ flex: `${props.kept} 1 0px` }} />
      </div>
    </div>
  );
}
