import { useEffect } from "react";
import type { MachineProgramReport } from "../../../shared/machineProgram";
import type { AwsSetupView } from "./aws-setup-progress";
import { machineProgramView } from "./machine-program-row";
import { publishAwsAttention } from "./use-aws-attention";
import { AWS_DISK_LOW_BYTES, type AwsDiskControl, useAwsDisk } from "./use-aws-disk";
import { type AwsMachineRuntime, useAwsMachineRuntime } from "./use-aws-machine-runtime";
import { type AwsSetupChecks, useAwsSetupChecks } from "./use-aws-setup-checks";
import type { AwsWorkerControl } from "./use-aws-worker-control";

export interface AwsInstanceChecks {
  runtime: AwsMachineRuntime;
  /** One disk for the instance: deleting or adding a project changes it too. */
  disk: AwsDiskControl;
  setup: AwsSetupChecks;
}

/**
 * What the app measures on the AWS instance: the program on it, its disk and
 * what the agents need there. Machines measures it on opening, as the AWS page
 * did, so the mark on the instance is current while its page is closed.
 */
export function useAwsInstanceChecks(control: AwsWorkerControl, setupView: AwsSetupView, program?: MachineProgramReport, machineId?: string): AwsInstanceChecks {
  const status = control.status;
  const running = control.configured && status?.state === "running";
  const runtime = useAwsMachineRuntime(status);
  const disk = useAwsDisk(running);
  const setup = useAwsSetupChecks({
    running,
    instanceId: control.actual?.instanceId ?? status?.handle?.instanceId,
    machineId,
    finishedSetup: setupView.operation?.phase === "ready" ? setupView.operation.operationId : undefined,
    settingUp: setupView.live
  });
  // Installed over SSH, or updating itself (its report says a new version
  // did not work, as its page does).
  const programFailed = running && (runtime.runtime?.state === "failed" || Boolean(program && machineProgramView(program, "instance").error));
  useEffect(() => { publishAwsAttention("program", programFailed); }, [programFailed]);
  const diskLow = running && Boolean(disk.report && disk.report.availableBytes < AWS_DISK_LOW_BYTES);
  useEffect(() => { publishAwsAttention("disk", diskLow); }, [diskLow]);
  return { runtime, disk, setup };
}
