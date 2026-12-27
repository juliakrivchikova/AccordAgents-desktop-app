import { AwsDiskSection } from "./aws-disk-section";
import { AwsInstanceSection } from "./aws-instance-section";
import { AwsProgramSection } from "./aws-program-section";
import { AwsProjectsSection } from "./aws-projects-section";
import { AwsSetupSection } from "./aws-setup-section";
import type { AwsSetupView } from "./aws-setup-progress";
import { AwsStatusSection } from "./aws-status-section";
import { MachineSharingSection } from "./machine-sharing";
import { MachineAccountsSection } from "./machine-accounts";
import type { AwsInstanceChecks } from "./use-aws-instance-checks";
import type { AwsWorkerControl } from "./use-aws-worker-control";

/**
 * Settings → Machines → AWS instance: the instance, the program on it, the
 * instance itself, its disk and what the agents need on it, as sections like
 * General's. Problems show in the section they belong to. Machines measures
 * the instance, connects AWS and shows the setup window; it opens this page
 * only for an instance that exists.
 */
export function AwsInstancePage(props: { control: AwsWorkerControl; setupView: AwsSetupView; checks: AwsInstanceChecks; machineId?: string }): JSX.Element | null {
  const { control, setupView, checks } = props;
  const status = control.status;
  if (!status) return null;
  return (
    <div className="gen-aws-page" data-testid="machine-instance-settings">
      <AwsStatusSection control={control} setupView={setupView} />
      <AwsProgramSection status={status} runtime={checks.runtime} onStatus={control.monitor.accept} locked={control.locked} />
      <MachineAccountsSection machineId={props.machineId} place="instance" report={status.state === "running" ? checks.setup.report : undefined}
        error={checks.setup.error} connected={status.state === "running"} locked={control.locked || setupView.live} />
      <AwsInstanceSection control={control} />
      <MachineSharingSection machineId={props.machineId} place="instance" />
      <AwsProjectsSection running={status.state === "running"} locked={control.locked} disk={checks.disk} />
      <AwsDiskSection control={control} disk={checks.disk} />
      <AwsSetupSection running={status.state === "running"} checks={checks.setup} settingUp={setupView.live} />
    </div>
  );
}
