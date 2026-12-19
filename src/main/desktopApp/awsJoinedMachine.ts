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
import { SIGN_IN_STAGE } from "../services/machineSignIns";
import type { CloudRunPreparationProgress } from "../../shared/cloudRunPreparation";

/** The name this computer's machine on its AWS instance gets, as a machine
 *  set up by the AWS page always had. */
export const AWS_MACHINE_NAME = "Cloud run";

/** How long an operation waits for the instance's machine to connect after
 *  its instance was started. */
const CONNECT_WAIT_MS = 5 * 60_000;

/** How long a turn waits for the one-time move of a machine set up over SSH:
 *  the program and its watchdog are copied and built on the machine. */
const MOVE_WAIT_MS = 20 * 60_000;
const MOVE_POLL_MS = 5_000;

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
  if (!link) throw new Error("The connection to your server has not started yet. Try again in a minute.");
  const deadline = Date.now() + CONNECT_WAIT_MS;
  for (;;) {
    const environment = await awsJoinedEnvironment(desktopApp, instanceId);
    // What its program can do is judged by the operation itself, from the
    // hello of the program that runs now.
    if (environment.machineId && environment.connected) return link.operateMachine(environment.machineId, operation, call);
    if (!environment.machineId && !environment.pending) throw new Error("This computer's machine on the instance is not set up yet. Finish the setup on this page.");
    if (Date.now() >= deadline || call.signal?.aborted) throw new Error("The instance's machine is not connected to your server right now. Try again once it is.");
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

/** Providers found ready on a machine, per run of its program. */
const readyProviders = new Map<string, Set<CloudCliKind>>();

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
  say("Checking your AWS instance…");
  const status = await desktopApp.cloudRunAwsService.status();
  if (status.state !== "running") {
    const startable = status.state === "stopped" || status.state === "stopping" || status.state === "pending";
    if (!request.startStopped || !startable) {
      throw new InstanceNotRunningError(status.message || "Start your AWS instance in Settings → Machines, then select Cloud run again.", startable);
    }
    say("Starting your AWS instance…");
    await desktopApp.cloudRunAwsService.ensureInstanceRunning();
  }
  if (!handle.joined) {
    await awaitMoveOffSsh(desktopApp, say, "Select Cloud run again");
    handle = (await desktopApp.settingsService.getPublicSettings()).cloudRuns.awsHandle;
    if (!handle?.joined) throw new Error("Your cloud machine was updated, but this computer could not switch it to your server. Select Cloud run again.");
  }
  const environment = await awsJoinedEnvironment(desktopApp, handle.instanceId);
  if (!environment.machineId) throw new Error("This computer's machine on the instance is not set up yet. Finish the setup in Settings → Machines → AWS instance.");
  if (!environment.connected) {
    say("Waiting for your cloud machine to connect…");
    if (!await desktopApp.machineLinkService?.waitForConnected(environment.machineId, CONNECT_WAIT_MS)) {
      throw new Error("Your cloud machine did not connect to your server. Check it in Settings → Machines → AWS instance.");
    }
  }
  const machine = (await desktopApp.settingsService.listMachines()).find((item) => item.id === environment.machineId);
  if (!machine) throw new Error("This computer's machine on the instance was removed.");
  await agentSetupReady(desktopApp, machine, say);
  const runKey = `${machine.id}:${machine.lastHello?.instanceId ?? ""}`;
  if (readyProviders.get(runKey)?.has(request.provider)) return machine;
  const scope = { providers: [request.provider], signedInByKey: providersSignedInByKey(await desktopApp.settingsService.listAgentEnvironmentVariables()) };
  say("Checking the provider on your cloud machine…");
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

/**
 * An instance set up over SSH by an earlier version: its machines move to the
 * server once each is connected and idle, by their automatic update, the last
 * time SSH reaches them (agreement «единый механизм…», 2.9). A turn and the
 * setup on the AWS page wait for that instead of reaching the machine over
 * SSH as they once did. `again` says how to try again after a timeout.
 */
export async function awaitMoveOffSsh(desktopApp: DesktopApp, say: (message: string) => void, again: string): Promise<void> {
  const startedAt = new Date().toISOString();
  const deadline = Date.now() + MOVE_WAIT_MS;
  let said = "";
  let retried = false;
  const tell = (message: string): void => { if (message !== said) { said = message; say(message); } };
  for (;;) {
    const machines = await desktopApp.cloudRunAwsService.machinesToMove();
    if (!machines) return;
    if (!machines.length) {
      throw new Error("This computer has no machine on this AWS instance, and an instance set up over SSH by an earlier version cannot take one any more.");
    }
    const waiting = machines.filter((machine) => !machineThroughServer(machine));
    if (!waiting.length) {
      await desktopApp.cloudRunAwsService.noteMachinesMoved();
      return;
    }
    const installs = await desktopApp.settingsService.listMachineInstalls();
    const connected = waiting.every((machine) => desktopApp.machineLinkService?.isMachineConnected(machine.id));
    for (const machine of waiting) {
      const last = installs.find((record) => record.machineId === machine.id)?.lastOperation;
      if (last?.phase !== "error" && last?.phase !== "needs-attention") continue;
      // An attempt that failed while this turn waited is its answer; one
      // that failed before is tried again, as its Retry would.
      if (last.updatedAt > startedAt) throw new Error(`The program on your cloud machine could not be updated: ${last.error ?? last.message}`);
      if (connected && !retried) void desktopApp.retryMachineUpdate?.(machine.id);
    }
    retried ||= connected;
    tell(connected ? "Updating the program on your cloud machine to work through your server…" : "Waiting for your cloud machine to connect…");
    if (connected) desktopApp.evaluateMachineUpdates?.();
    if (Date.now() >= deadline) {
      throw new Error(connected
        ? `The program on your cloud machine is still being updated. ${again} in a few minutes.`
        : "Your cloud machine did not connect to your server. Check it in Settings → Machines → AWS instance.");
    }
    await new Promise((resolve) => setTimeout(resolve, MOVE_POLL_MS));
  }
}

/** The agent setup as it is here now, on the machine and switched on, before
 *  every turn there, as the SSH path copied it before every turn. */
async function agentSetupReady(desktopApp: DesktopApp, machine: MachineRecord, say: (message: string) => void): Promise<void> {
  await ensureMachineAgentSetup(desktopApp, machine, say);
}
