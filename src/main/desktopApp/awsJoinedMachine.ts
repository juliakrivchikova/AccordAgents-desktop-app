import { machineThroughServer, type MachineRecord } from "../../shared/machineLink";
import type { MachineMaintenanceOperation } from "../../shared/machineMaintenance";
import type { CloudCliKind } from "../../shared/types";
import { machineDoctorReport, type AwsJoinedEnvironment } from "../services/awsWorkerSetup";
import { providersSignedInByKey } from "../services/cloudRunDoctor";
import { InstanceNotRunningError } from "../services/cloudRunPreparation";
import { SET_UP_SERVER_FOR_MACHINES } from "./machines";
import type { MachineOperationCall } from "../services/machineLink/machineOperations";
import type { DesktopApp } from "./desktopApp";
import { ensureMachineAgentSetup } from "./machineAgentSetup";
import { awaitMoveOffSsh } from "./awsMoveOffSsh";
import { SIGN_IN_STAGE } from "../services/machineSignIns";
import type { CloudRunPreparationProgress } from "../../shared/cloudRunPreparation";

/** The name this computer's machine on its AWS instance gets, as a machine
 *  set up by the AWS page always had. */
export const AWS_MACHINE_NAME = "Cloud run";

/** How long an operation waits for the instance's machine to connect after
 *  its instance was started. */
const CONNECT_WAIT_MS = 5 * 60_000;

/**
 * Where this computer's environment on an instance that joined the server by
 * itself stands: its machine and whether it is connected now, an invite still
 * waiting for the instance to claim it, or why its claim was refused.
 */
export async function awsJoinedEnvironment(desktopApp: DesktopApp, instanceId: string): Promise<AwsJoinedEnvironment> {
  const machine = (await desktopApp.settingsService.listMachines()).find((item) => item.awsInstanceId === instanceId && machineThroughServer(item));
  if (machine) {
    return { machineId: machine.id, connected: desktopApp.machineLinkService?.isMachineConnected(machine.id) ?? false, seen: Boolean(machine.lastHello) };
  }
  const invites = (await desktopApp.settingsService.listMachineInvites()).filter((invite) => invite.aws?.instanceId === instanceId)
    .sort((left, right) => right.issuedAt.localeCompare(left.issuedAt));
  const latest = invites[0];
  if (!latest) return {};
  if (latest.state === "refused") return { refused: "This computer did not let the instance join: it could not prove it is the instance launched for it. Delete the instance and set it up again." };
  if ((latest.state === "pending" || latest.state === "accepting") && Date.parse(latest.expiresAt) > Date.now()) return { pending: true };
  return {};
}

/**
 * One operation of the catalog on this computer's machine on that instance,
 * through the server. A machine still connecting after its instance started
 * is waited for a few minutes.
 */
export async function operateAwsMachine(desktopApp: DesktopApp, instanceId: string, operation: MachineMaintenanceOperation,
  call: MachineOperationCall = {}): Promise<unknown> {
  const link = desktopApp.machineLinkService;
  if (!link) throw new Error("The connection to the server has not started yet. Try again in a minute.");
  const deadline = Date.now() + CONNECT_WAIT_MS;
  let instanceAsked = false;
  for (;;) {
    const environment = await awsJoinedEnvironment(desktopApp, instanceId);
    // What its program can do is judged by the operation itself, from the
    // hello of the program that runs now.
    if (environment.machineId && environment.connected) return link.operateMachine(environment.machineId, operation, call);
    if (!environment.machineId && !environment.pending) throw new Error("This computer's machine on the instance is not set up yet. Finish the setup on this page.");
    // Only a machine whose instance runs or boots is waited for.
    if (!instanceAsked) {
      instanceAsked = true;
      const state = (await desktopApp.cloudRunAwsService.status().catch(() => undefined))?.state;
      if (state === "absent" || state === "terminated") throw new Error("The AWS instance is no longer available.");
      if (state === "stopped" || state === "stopping") throw new Error(`The AWS instance is ${state}. Start the instance and wait until it is running.`);
    }
    if (Date.now() >= deadline || call.signal?.aborted) throw new Error("The instance's machine is not connected to the server right now. Try again once it is.");
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

/** Providers found ready on a machine, per run of its program. */
const readyProviders = new Map<string, Set<CloudCliKind>>();

/** An account there changed: its next turn checks the sign-in again. */
export function forgetReadyProviders(machineId: string): void {
  for (const runKey of readyProviders.keys()) if (runKey.startsWith(`${machineId}:`)) readyProviders.delete(runKey);
}

/**
 * A Cloud run member's machine on an instance that joined the server by
 * itself, made ready the way the SSH path does it: the instance started for
 * a turn, its machine waited for, the provider checked and, when something
 * is missing, installed by the machine itself. Undefined when the configured
 * instance did not join by itself.
 */
export async function prepareJoinedCloudRun(desktopApp: DesktopApp, request: { provider: CloudCliKind; startStopped: boolean },
  report: (snapshot: Omit<CloudRunPreparationProgress, "operationId">) => void): Promise<MachineRecord | undefined> {
  const say = (message: string): void => report({ message });
  let handle = (await desktopApp.settingsService.getPublicSettings()).cloudRuns.awsHandle;
  if (!handle) return undefined;
  if (!await desktopApp.settingsService.getHubConfig()) throw new Error(SET_UP_SERVER_FOR_MACHINES);
  say("Checking the AWS instance…");
  const status = await desktopApp.cloudRunAwsService.status();
  if (status.state !== "running") {
    const startable = status.state === "stopped" || status.state === "stopping" || status.state === "pending";
    if (!request.startStopped || !startable) {
      throw new InstanceNotRunningError(status.message || "Start the AWS instance in Settings → Machines, then select Cloud run again.", startable);
    }
    say("Starting the AWS instance…");
    await desktopApp.cloudRunAwsService.ensureInstanceRunning();
  }
  if (!handle.joined) {
    await awaitMoveOffSsh(desktopApp, say, "Select Cloud run again");
    handle = (await desktopApp.settingsService.getPublicSettings()).cloudRuns.awsHandle;
    if (!handle?.joined) throw new Error("The cloud machine was updated, but this computer could not switch it to the server. Select Cloud run again.");
  }
  const environment = await awsJoinedEnvironment(desktopApp, handle.instanceId);
  if (!environment.machineId) throw new Error("This computer's machine on the instance is not set up yet. Finish the setup in Settings → Machines → AWS instance.");
  if (!environment.connected) {
    say("Waiting for the cloud machine to connect…");
    if (!await desktopApp.machineLinkService?.waitForConnected(environment.machineId, CONNECT_WAIT_MS)) {
      throw new Error("The cloud machine did not connect to the server. Check it in Settings → Machines → AWS instance.");
    }
  }
  const machine = (await desktopApp.settingsService.listMachines()).find((item) => item.id === environment.machineId);
  if (!machine) throw new Error("This computer's machine on the instance was removed.");
  // The agent setup as it is here now, before every turn there, as the SSH path copied it.
  await ensureMachineAgentSetup(desktopApp, machine, say);
  const runKey = `${machine.id}:${machine.lastHello?.instanceId ?? ""}`;
  if (readyProviders.get(runKey)?.has(request.provider)) return machine;
  const scope = { providers: [request.provider], signedInByKey: providersSignedInByKey(await desktopApp.settingsService.listAgentEnvironmentVariables()) };
  say("Checking the provider on the cloud machine…");
  let checked = machineDoctorReport(await operateAwsMachine(desktopApp, handle.instanceId, { op: "checks", scope }));
  if (!checked.ok) {
    checked = machineDoctorReport(await operateAwsMachine(desktopApp, handle.instanceId, { op: "tools.setup", scope }, {
      onProgress: (progress) => { if (progress.message) say(progress.message); },
      silenceMs: 15 * 60_000
    }));
  }
  if (!checked.ok) throw new Error(checked.message);
  // Not signed in yet: its own sign-in, through the server, as the setup over
  // SSH signed the turn's provider in.
  if (checked.checks.find((check) => check.id === SIGN_IN_STAGE[request.provider])?.status !== "pass") {
    const ended = await desktopApp.machineSignIns.run(machine.id, request.provider, (step) => report({
      message: step.message, authUrl: step.authUrl, authCode: step.authCode, authProvider: step.authProvider, authRequestId: step.authRequestId
    }));
    if (ended.outcome !== "completed") throw new Error(ended.message);
  }
  readyProviders.set(runKey, new Set([...readyProviders.get(runKey) ?? [], request.provider]));
  return machine;
}
