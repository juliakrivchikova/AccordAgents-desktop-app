import type { ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { AwsWaiting } from "./aws-dialog";
import { AwsInstanceLines, awsInstanceLines } from "./aws-connect-section";
import type { AwsSetupView } from "./aws-setup-progress";
import { Row } from "./aws-row";
import type { AwsWorkerControl } from "./use-aws-worker-control";
import { awsWorkerStateLabel } from "./use-aws-worker-status";

/** A machine in a Machines list: its name, what it is and its state, and a
 *  caret; the whole row opens the machine's page. */
export function MachineLinkRow(props: { title: ReactNode; specs: ReactNode; attention?: boolean; testId: string; onOpen: () => void }): JSX.Element {
  return (
    <button type="button" className="gen-row machines-link-row" data-testid={props.testId} onClick={props.onOpen}>
      <span className="gen-row-text">
        <span className="gen-row-title">{props.title}</span>
        <span className="gen-aws-specs machines-link-specs">{props.specs}</span>
      </span>
      {props.attention ? <span className="settings-nav-attention" data-testid={`${props.testId}-attention`}><span className="sr-only">Needs attention</span></span> : null}
      <CaretRightIcon className="size-4 shrink-0 text-ui-text-3" aria-hidden />
    </button>
  );
}

/** Remote: the AWS instance, when there is one or something to say about it. */
export function RemoteMachines(props: {
  control: AwsWorkerControl;
  setupView: AwsSetupView;
  connectOpen: boolean;
  attention: boolean;
  onOpenAws: () => void;
}): JSX.Element {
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

/** Remote with no machine yet. */
export function MachinesEmpty(): JSX.Element {
  return (
    <Row testId="machines-remote-empty" title="No machines yet"
      desc="Machines run your cloud members. Add one on your AWS, or a remote VM someone creates for you." />
  );
}

/** Hosted with no virtual machine on this Mac yet. */
export function HostedEmpty(): JSX.Element {
  return (
    <Row testId="machines-hosted-empty" title="No virtual machines on this Mac yet"
      desc="Each machine runs here and connects to the server whose link you paste when you create it. The first one also prepares this Mac." />
  );
}
