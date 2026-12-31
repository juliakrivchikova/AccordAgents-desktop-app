import { useId, type ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { MachineListResult, MachineRecord } from "../../../shared/machineLink";
import { AwsWaiting } from "./aws-dialog";
import { AwsInstanceLines, awsInstanceLines } from "./aws-connect-section";
import type { AwsSetupView } from "./aws-setup-progress";
import { Row } from "./aws-row";
import { RemoteVmState, remoteVmMoveUnfinished, remoteVms } from "./machines-remote-vm";
import { useMachineStarts } from "../../app/use-machine-starts";
import { machineStartWaiting, type MachineStartRequestView, type MachineStartsView } from "../../../shared/machineDiskKey";
import { machineClock } from "../../../shared/machineStartTexts";
import { useAsyncAction } from "../../lib/use-async-action";
import type { RemoteVmSetupControl } from "./use-remote-vm-setup";
import type { AwsWorkerControl } from "./use-aws-worker-control";
import { awsWorkerStateLabel } from "./use-aws-worker-status";

/** A machine in a Machines list: its name, what it is and its state, and a
 *  caret once it is set up (the User, 2026-12-20: none while its setup is
 *  unfinished); the whole row opens the machine's page. An action of the row
 *  (Confirm start, Finish setup) sits before the caret, above the row's own
 *  button. Without `onOpen` it is a row of its own (a start of a machine this
 *  computer does not list). */
export function MachineLinkRow(props: {
  title: ReactNode; specs: ReactNode; attention?: boolean; testId: string; onOpen?: () => void; caret?: boolean;
  action?: { label: string; onClick: () => void; testId: string; disabled?: boolean };
}): JSX.Element {
  useLocale();
  const titleId = useId();
  const text = (
    <span className="gen-row-text">
      <span className="gen-row-title" id={titleId}>{props.title}</span>
      <span className="gen-aws-specs machines-link-specs">{props.specs}</span>
    </span>
  );
  const end = <>
    {props.attention ? <span className="settings-nav-attention" data-testid={`${props.testId}-attention`}><span className="sr-only">{t("Needs attention")}</span></span> : null}
    {props.onOpen && props.caret !== false ? <CaretRightIcon className="size-4 shrink-0 text-ui-text-3" aria-hidden data-testid={`${props.testId}-caret`} /> : null}
  </>;
  if (!props.action && props.onOpen) {
    return <button type="button" className="gen-row machines-link-row" data-testid={props.testId} onClick={props.onOpen}>{text}{end}</button>;
  }
  return (
    <div className={props.onOpen ? "gen-row machines-link-row machines-link-row-with-action" : "gen-row"} data-testid={props.testId}>
      {props.onOpen ? <button type="button" className="machines-link-row-open" aria-labelledby={titleId} data-testid={`${props.testId}-open`} onClick={props.onOpen} /> : null}
      {text}
      {props.action ? <div className="gen-actions">
        <button type="button" className="gen-pill" data-testid={props.action.testId} disabled={props.action.disabled} onClick={props.action.onClick}>
          <span className="gen-pill-label">{props.action.label}</span>
        </button>
      </div> : null}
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
 *  then the remote VMs that joined by a Server link, and the starts of
 *  machines this computer does not list, so each can be confirmed here. */
export function RemoteMachines(props: RemoteMachinesProps): JSX.Element {
  const vms = remoteVms(props.list);
  const starts = useMachineStarts();
  const listed = new Set(vms.map((machine) => machine.id));
  const others = starts.requests.filter((request) => !request.confirmedAt && !(request.machineId && listed.has(request.machineId)));
  const aws = <AwsMachine {...props} />;
  // Without remote VMs the AWS part says it all, "No machines yet" included.
  if (vms.length === 0 && others.length === 0) return aws;
  return <>
    {awsShown(props) ? aws : null}
    {vms.map((machine) => <RemoteVmRow key={machine.id} machine={machine} onOpen={() => props.onOpenRemoteVm(machine)} setup={props.vmSetup}
      waiting={props.waiting.has(machine.id)} starts={starts} connected={Boolean(props.list?.status.find((item) => item.machineId === machine.id)?.connected)} />)}
    {others.map((request) => <StartRow key={request.requestId} request={request} />)}
  </>;
}

/** Whether Remote has anything to show for AWS: an instance, its check, or
 *  a setup under way. */
function awsShown(props: RemoteMachinesProps): boolean {
  const c = props.control;
  return !c.status || c.configured || awsInstanceLines(c, props.setupView, props.connectOpen).any;
}

function AwsMachine(props: RemoteMachinesProps): JSX.Element {
  useLocale();
  const c = props.control;
  const status = c.status;
  if (!status) {
    return <Row title={t("AWS instance")} desc={c.monitor.error ? undefined : <AwsWaiting>{t("Checking the instance…")}</AwsWaiting>} error={c.monitor.error ? tMessage(c.monitor.error) : undefined} />;
  }
  if (c.configured) {
    const actual = c.actual;
    return (
      <MachineLinkRow
        title={t("AWS instance")}
        testId="machines-aws"
        attention={props.attention}
        onOpen={props.onOpenAws}
        // Its first setup asks what it gets; one put off asks again from here.
        action={props.awsMachineId && props.waiting.has(props.awsMachineId) && !c.locked
          ? { label: t("Finish setup"), onClick: () => void c.start(undefined, c.baseSpec, "setup"), testId: "machines-aws-finish-setup" } : undefined}
        specs={<>
          {actual ? <>
            <span>{actual.instanceType}</span>
            {actual.vCpu ? <span>{t("{count} vCPU", { count: actual.vCpu })}</span> : null}
            {actual.memoryMiB ? <span>{t("{size} GB RAM", { size: Math.round(actual.memoryMiB / 1024) })}</span> : null}
            <span>{t("{size} GiB disk", { size: actual.rootVolumeSizeGb })}</span>
            <span>{actual.region}</span>
          </> : null}
          <span data-testid="machines-aws-state">{t(awsWorkerStateLabel(status, Boolean(c.monitor.error)))}</span>
        </>}
      />
    );
  }
  if (awsInstanceLines(c, props.setupView, props.connectOpen).any) {
    return (
      <div className="gen-row" data-testid="machines-aws-lines">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("AWS instance")}</div>
          <AwsInstanceLines control={c} setupView={props.setupView} connectOpen={props.connectOpen} />
        </div>
      </div>
    );
  }
  return <MachinesEmpty />;
}

/** What a start says in a row: when and where from, a new network named. */
function startSpecs(start: MachineStartRequestView): string {
  return start.addressChanged
    ? t("requested at {time} from {address}, a new network", { time: machineClock(start.requestedAt), address: start.address })
    : t("requested at {time} from {address}", { time: machineClock(start.requestedAt), address: start.address });
}

/** The answer a row gives for its machine on the server: a start confirmed. */
function useMachineAnswer(testId: string, start: MachineStartRequestView | undefined) {
  const answer = useAsyncAction();
  const action = start && {
    label: t("Confirm start"), testId: `${testId}-confirm-start`, disabled: answer.pending,
    onClick: () => void answer.run(() => window.consensus.confirmMachineStart(start.requestId, start.startHash))
  };
  return { error: answer.error, action };
}

/** The start of a machine this computer does not list. */
function StartRow(props: { request: MachineStartRequestView }): JSX.Element {
  useLocale();
  const testId = `machines-start-${props.request.requestId}`;
  const { error, action } = useMachineAnswer(testId, props.request);
  return <MachineLinkRow title={props.request.machineName} testId={testId} attention action={action}
    specs={<><span>{t("Waiting for start confirmation")}</span><span>{startSpecs(props.request)}</span>{error ? <span className="gen-row-error" role="alert">{tMessage(error)}</span> : null}</>} />;
}

/** A remote VM in Remote: its name, whether it is connected now, and what
 *  it waits for: a start to confirm (mockup v16 D1, in Settings since
 *  2026-12-20) or its setup (mockup B4); the row opens its page. */
function RemoteVmRow(props: { machine: MachineRecord; connected: boolean; waiting: boolean; starts: MachineStartsView; setup: RemoteVmSetupControl; onOpen: () => void }): JSX.Element {
  useLocale();
  const { machine, setup } = props;
  const testId = `machines-remote-vm-${machine.id}`;
  const running = setup.running(machine.id);
  // One whose owner has not chosen what it gets is not set up yet (mockup H1).
  const need = props.connected ? setup.need(machine.id) ?? (props.waiting ? "setup" : undefined) : undefined;
  const start = machineStartWaiting(props.starts, machine.id);
  const answer = useMachineAnswer(testId, start);
  const error = answer.error ?? (setup.error?.machineId === machine.id ? setup.error.message : undefined);
  const moving = remoteVmMoveUnfinished(machine);
  const progress = setup.progress(machine.id);
  return (
    <MachineLinkRow title={machine.name} testId={testId} onOpen={props.onOpen} attention={moving || Boolean(start || need)} caret={!need && !running}
      action={answer.action ?? (need || running ? { label: t("Finish setup"), onClick: () => setup.start(machine.id), testId: `${testId}-finish-setup` } : undefined)}
      specs={<>
        <span>{t("Remote VM")}</span>
        <span data-testid={`${testId}-state`}>{moving ? t("Still on the old server") : <RemoteVmState machine={machine} connected={props.connected} waitingStart={Boolean(start)} place="row" />}</span>
        {start ? <span data-testid={`${testId}-start`}>{startSpecs(start)}</span> : null}
        {running ? <span><AwsWaiting>{progress ? tMessage(progress) : t("Setting up…")}</AwsWaiting></span>
          : need ? <span data-testid={`${testId}-need`}>{need === "sign-ins" ? t("sign-ins needed") : t("setup needed")}</span> : null}
        {error ? <span className="gen-row-error" role="alert">{tMessage(error)}</span> : null}
      </>} />
  );
}

/** Remote with no machine yet. */
export function MachinesEmpty(): JSX.Element {
  useLocale();
  return (
    <Row testId="machines-remote-empty" title={t("No machines yet")}
      desc={t("Machines run cloud members. Add an AWS instance, or a remote VM created with a Server link.")} />
  );
}
