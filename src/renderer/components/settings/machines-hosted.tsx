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
  return `${gb(vm.memoryBytes)} GB · ${vm.cpus} cores · ${gb(vm.diskBytes)} GB disk`;
}

/** "Lena’s server", or the server's own words when its owner is not known. */
export function ownerServer(vm: HostedVm): string {
  return vm.ownerName ? `${vm.ownerName}’s server` : "its server";
}

/** Where a machine on this Mac stands, in its row and on its page. */
export function HostedVmState(props: { vm: HostedVm }): JSX.Element {
  const { vm } = props;
  switch (vm.state) {
    case "running": return <>Running · connected to {ownerServer(vm)}</>;
    case "creating": return <AwsWaiting>Creating…</AwsWaiting>;
    case "setting-up": return <AwsWaiting>Setting up…</AwsWaiting>;
    case "starting": return <AwsWaiting>Starting…</AwsWaiting>;
    case "waiting-owner": return <>Waiting for {vm.ownerName || "its owner"} to accept it</>;
    case "waiting-link": return <>Waiting for its Server link</>;
    case "stopped": return <>Stopped</>;
    case "failed": return <>Needs attention</>;
    // Its encrypted disk (agreement on disk encryption, §12; mockup v16 E3).
    case "waiting-start": return <>Waiting for {vm.ownerName || "its owner"} to confirm the start</>;
    case "waiting-server": return <>Waiting for {ownerServer(vm)}</>;
    case "removed": return <>Removed by {vm.ownerName || "its owner"}. {vm.ownerName ? `${vm.ownerName}’s server` : "Its owner’s server"} no longer releases its disk key</>;
    case "old-copy": return <>This disk is an old copy and cannot be opened</>;
    case "copy-running": return <>Another copy of this machine is connected to {ownerServer(vm)}</>;
    case "disk-failed": return <>Could not finish its encrypted disk. Delete it and create it again with a new link</>;
  }
}

/** Hosted (mockup A5): the machines on this Mac, each opening its page. */
export function HostedMachines(props: {
  view: HostedMachinesView | undefined;
  error: string | undefined;
  onOpen: (vm: HostedVm) => void;
}): JSX.Element {
  const { view } = props;
  if (!view) return props.error ? <Row title="Machines on this Mac" error={props.error} /> : <Row title={<AwsWaiting>Reading this Mac…</AwsWaiting>} />;
  if (view.host.otherAccount) {
    return <Row testId="machines-hosted-other-account" title="Prepared for another account"
      desc="Another account of this Mac manages its machines. Create machine prepares this Mac for yours, with an administrator's password." />;
  }
  if (view.error && view.vms.length === 0) return <Row title="Machines on this Mac" error={view.error} />;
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
    {view.error ? <Row title="Machines on this Mac" error={view.error} /> : null}
  </>;
}

/** Hosted with no virtual machine on this Mac yet. */
export function HostedEmpty(): JSX.Element {
  return (
    <Row testId="machines-hosted-empty" title="No virtual machines on this Mac yet"
      desc="Each machine runs here and connects to the server whose link is pasted when it is created. The first one also prepares this Mac." />
  );
}

/** This machine, once it hosts machines (mockup A5): that they run and
 *  start with the Mac, and how its memory and disk are shared. */
export function HostedBars(props: { view: HostedMachinesView }): JSX.Element | null {
  const { view } = props;
  if (view.vms.length === 0) return null;
  const { capacity } = view;
  const memoryGiven = view.vms.reduce((sum, vm) => sum + vm.memoryBytes, 0);
  const memoryFree = Math.max(0, capacity.memoryBytes - capacity.keptMemoryBytes - memoryGiven);
  const diskGiven = view.vms.reduce((sum, vm) => sum + vm.diskBytes, 0);
  return <>
    <div className="gen-card-divider" />
    <Row testId="this-machine-hosting" title="Virtual machines" desc="Running · start with the Mac" />
    <div className="gen-card-divider" />
    <SharedRow testId="this-machine-memory" title="Memory" view={view} size={(vm) => vm.memoryBytes}
      given={memoryGiven} free={memoryFree} kept={capacity.keptMemoryBytes} />
    <div className="gen-card-divider" />
    <SharedRow testId="this-machine-disk" title="Disk" view={view} size={(vm) => vm.diskBytes}
      given={diskGiven} free={capacity.freeDiskBytes} kept={capacity.keptDiskBytes} />
  </>;
}

function SharedRow(props: {
  title: string; view: HostedMachinesView; size: (vm: HostedVm) => number;
  given: number; free: number; kept: number; testId: string;
}): JSX.Element {
  const text = `${gb(props.given)} GB given · ${gb(props.free)} GB free · ${gb(props.kept)} GB kept for macOS`;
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
