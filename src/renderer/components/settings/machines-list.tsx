import { useId, type ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import type { MachineListResult, MachineRecord } from "../../../shared/machineLink";
import { AwsWaiting } from "./aws-dialog";
import { AwsInstanceLines, awsInstanceLines } from "./aws-connect-section";
import type { AwsSetupView } from "./aws-setup-progress";
import { Row } from "./aws-row";
import { RemoteVmState, remoteVmMoveUnfinished, remoteVms } from "./machines-remote-vm";
import { machinesWaitingStart, useMachineStarts } from "../../app/use-machine-starts";
import type { RemoteVmSetupControl } from "./use-remote-vm-setup";
import type { AwsWorkerControl } from "./use-aws-worker-control";
import { awsWorkerStateLabel } from "./use-aws-worker-status";

/** A machine in a Machines list: its name, what it is and its state, and a
 *  caret; the whole row opens the machine's page. An action of the row
 *  (Finish setup) sits before the caret, above the row's own button. */
export function MachineLinkRow(props: {
  title: ReactNode; specs: ReactNode; attention?: boolean; testId: string; onOpen: () => void;
  action?: { label: string; onClick: () => void; testId: string };
}): JSX.Element {
  const titleId = useId();
  const text = (
    <span className="gen-row-text">
      <span className="gen-row-title" id={titleId}>{props.title}</span>
      <span className="gen-aws-specs machines-link-specs">{props.specs}</span>
    </span>
  );
  const end = <>
    {props.attention ? <span className="settings-nav-attention" data-testid={`${props.testId}-attention`}><span className="sr-only">Needs attention</span></span> : null}
    <CaretRightIcon className="size-4 shrink-0 text-ui-text-3" aria-hidden />
  </>;
  if (!props.action) {
    return <button type="button" className="gen-row machines-link-row" data-testid={props.testId} onClick={props.onOpen}>{text}{end}</button>;
  }
  return (
    <div className="gen-row machines-link-row machines-link-row-with-action" data-testid={props.testId}>
      <button type="button" className="machines-link-row-open" aria-labelledby={titleId} data-testid={`${props.testId}-open`} onClick={props.onOpen} />
      {text}
      <div className="gen-actions">
        <button type="button" className="gen-pill" data-testid={props.action.testId} onClick={props.action.onClick}>
          <span className="gen-pill-label">{props.action.label}</span>
        </button>
      </div>
      {end}
    </div>
  );
}

interface RemoteMachinesProps {
  control: AwsWorkerControl;
  setupView: AwsSetupView;
  connectOpen: boolean;
  attention: boolean;
  onOpenAws: () => void;
  /** This desktop's machines, for the remote VMs among them. */
  list: MachineListResult | undefined;
  onOpenRemoteVm: (machine: MachineRecord) => void;
  vmSetup: RemoteVmSetupControl;
  /** Machines whose owner has not chosen yet what they get (mockup H1). */
  waiting: ReadonlySet<string>;
  awsMachineId: string | undefined;
}

/** Remote: the AWS instance, when there is one or something to say about it,
 *  then the remote VMs that joined by a Server link. */
export function RemoteMachines(props: RemoteMachinesProps): JSX.Element {
  const vms = remoteVms(props.list);
  const waitingStart = machinesWaitingStart(useMachineStarts());
  const aws = <AwsMachine {...props} />;
  // Without remote VMs the AWS part says it all, "No machines yet" included.
  if (vms.length === 0) return aws;
  return <>
    {awsShown(props) ? aws : null}
    {vms.map((machine) => <RemoteVmRow key={machine.id} machine={machine} onOpen={() => props.onOpenRemoteVm(machine)} setup={props.vmSetup}
      waiting={props.waiting.has(machine.id)} waitingStart={waitingStart.has(machine.id)} connected={Boolean(props.list?.status.find((item) => item.machineId === machine.id)?.connected)} />)}
  </>;
}

/** Whether Remote has anything to show for AWS: an instance, its check, or
 *  a setup under way. */
function awsShown(props: RemoteMachinesProps): boolean {
  const c = props.control;
  return !c.status || c.configured || awsInstanceLines(c, props.setupView, props.connectOpen).any;
}

function AwsMachine(props: RemoteMachinesProps): JSX.Element {
  const c = props.control;
  const status = c.status;
  if (!status) {
    return <Row title="AWS instance" desc={c.monitor.error ? undefined : <AwsWaiting>Checking the instance…</AwsWaiting>} error={c.monitor.error} />;
  }
  if (c.configured) {
    const actual = c.actual;
    return (
      <MachineLinkRow
        title="AWS instance"
        testId="machines-aws"
        attention={props.attention}
        onOpen={props.onOpenAws}
        // Its first setup asks what it gets; one put off asks again from here.
        action={props.awsMachineId && props.waiting.has(props.awsMachineId) && !c.locked
          ? { label: "Finish setup", onClick: () => void c.start(undefined, c.baseSpec, "setup"), testId: "machines-aws-finish-setup" } : undefined}
        specs={<>
          {actual ? <>
            <span>{actual.instanceType}</span>
            {actual.vCpu ? <span>{actual.vCpu} vCPU</span> : null}
            {actual.memoryMiB ? <span>{Math.round(actual.memoryMiB / 1024)} GB RAM</span> : null}
            <span>{actual.rootVolumeSizeGb} GiB disk</span>
            <span>{actual.region}</span>
          </> : null}
          <span data-testid="machines-aws-state">{awsWorkerStateLabel(status, Boolean(c.monitor.error))}</span>
        </>}
      />
    );
  }
  if (awsInstanceLines(c, props.setupView, props.connectOpen).any) {
    return (
      <div className="gen-row" data-testid="machines-aws-lines">
        <div className="gen-row-text">
          <div className="gen-row-title">AWS instance</div>
          <AwsInstanceLines control={c} setupView={props.setupView} connectOpen={props.connectOpen} />
        </div>
      </div>
    );
  }
  return <MachinesEmpty />;
}

/** A remote VM in Remote: its name, whether it is connected now, and what
 *  it still needs, with Finish setup (mockup B4); the row opens its page. */
function RemoteVmRow(props: { machine: MachineRecord; connected: boolean; waiting: boolean; waitingStart: boolean; setup: RemoteVmSetupControl; onOpen: () => void }): JSX.Element {
  const { machine, setup } = props;
  const testId = `machines-remote-vm-${machine.id}`;
  const running = setup.running(machine.id);
  // One whose owner has not chosen what it gets is not set up yet (mockup H1).
  const need = props.connected ? setup.need(machine.id) ?? (props.waiting ? "setup" : undefined) : undefined;
  const error = setup.error?.machineId === machine.id ? setup.error.message : undefined;
  const moving = remoteVmMoveUnfinished(machine);
  return (
    <MachineLinkRow title={machine.name} testId={testId} onOpen={props.onOpen} attention={moving}
      action={need || running ? { label: "Finish setup", onClick: () => setup.start(machine.id), testId: `${testId}-finish-setup` } : undefined}
      specs={<>
        <span>Remote VM</span>
        <span data-testid={`${testId}-state`}>{moving ? "Still on the old server" : <RemoteVmState machine={machine} connected={props.connected} waitingStart={props.waitingStart} place="row" />}</span>
        {running ? <span><AwsWaiting>Setting up…</AwsWaiting></span>
          : need ? <span data-testid={`${testId}-need`}>{need === "sign-ins" ? "sign-ins needed" : "setup needed"}</span> : null}
        {error ? <span className="gen-row-error" role="alert">{error}</span> : null}
      </>} />
  );
}

/** Remote with no machine yet. */
export function MachinesEmpty(): JSX.Element {
  return (
    <Row testId="machines-remote-empty" title="No machines yet"
      desc="Machines run cloud members. Add an AWS instance, or a remote VM created with a Server link." />
  );
}
