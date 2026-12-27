import path from "node:path";
import { app } from "electron";
import type { MachineRecord } from "../../shared/machineLink";
import type { MachineAgentSetupPack } from "../../shared/machineAgentSetup";
import { agentSetupVariant } from "../../shared/machineSharing";
import { commandEnvironment } from "../services/command";
import { MachineAgentSetupPublisher } from "../services/machineAgentSetup/publisher";
import type { DesktopApp } from "./desktopApp";

/** How often the computer looks whether its agent setup changed, for the
 *  machines that take it from the server (a stat of the files, no reading). */
const REFRESH_EVERY_MS = 10 * 60_000;
/** A server that keeps answering that parts are missing is not fed again
 *  sooner than this. */
const MISSING_RETRY_MS = 5 * 60_000;

/**
 * The User's agent setup for the machines that take it through her server
 * (agreement «единый механизм…», 2.3). The SSH path copies it to the machines
 * it set up; this one puts it on the server for the machine to fetch, which
 * works with the computer closed afterwards and needs no way into the machine.
 */
export function createMachineAgentSetup(desktopApp: DesktopApp): void {
  desktopApp.machineAgentSetup = new MachineAgentSetupPublisher({
    cachePath: path.join(app.getPath("userData"), "machine-agent-setup.json"),
    tempDir: path.join(app.getPath("userData"), "machine-agent-setup-tmp"),
    sourceEnvironment: async () => ({ ...commandEnvironment(), ...(await desktopApp.settingsService.getManualAgentEnvironment()).env }),
    upload: async (bytes) => {
      const client = desktopApp.hubClient;
      if (!client) throw new Error("This computer is not linked to the server.");
      return client.uploadBytes(bytes);
    },
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });
}

/** The machine's program takes its agent setup from its settings. */
export function machineTakesAgentSetup(machine: Pick<MachineRecord, "lastHello"> | undefined): boolean {
  return Boolean(machine?.lastHello?.maintenance?.operations?.includes("agents.setup"));
}

/** The agent setup items its owner left out for a machine, as the
 *  publisher's variant key ("" all of them). */
async function variantOf(desktopApp: DesktopApp, machineId: string): Promise<string> {
  return agentSetupVariant((await desktopApp.settingsService.getMachineSharing(machineId))?.sharing);
}

/** What a machine's settings name as its agent setup. */
export async function agentSetupFor(desktopApp: DesktopApp, machine: MachineRecord | undefined): Promise<MachineAgentSetupPack | undefined> {
  return machine && machineTakesAgentSetup(machine) ? desktopApp.machineAgentSetup.current(await variantOf(desktopApp, machine.id)) : undefined;
}

/**
 * Puts what changed in the agent setup on the server and publishes the
 * machines' settings naming it. Nothing is built while no machine takes it.
 */
export async function refreshMachineAgentSetup(desktopApp: DesktopApp, options: { signal?: AbortSignal; progress?: (message: string) => void } = {}): Promise<Record<string, MachineAgentSetupPack> | undefined> {
  if (!desktopApp.hubClient) return undefined;
  const machines = (await desktopApp.settingsService.listMachines()).filter(machineTakesAgentSetup);
  if (!machines.length) return undefined;
  const variants = await Promise.all(machines.map((machine) => variantOf(desktopApp, machine.id)));
  const { packs } = await desktopApp.machineAgentSetup.refresh({ ...options, variants });
  await desktopApp.machineLinkService?.syncSettings();
  return packs;
}

/** Looks at start and every few minutes while this computer runs. */
export function startMachineAgentSetupRefresh(desktopApp: DesktopApp): () => void {
  const run = (): void => {
    void refreshMachineAgentSetup(desktopApp).catch(refreshFailed(desktopApp));
  };
  const first = setTimeout(run, 30_000);
  const timer = setInterval(run, REFRESH_EVERY_MS);
  first.unref?.();
  timer.unref?.();
  // A machine that greets may be one that takes it now (a new one, or one
  // whose program was updated): looked at once per run of its program, not
  // on every hello (a power warning greets again).
  const greeted = new Set<string>();
  const stopHello = desktopApp.machineLinkService?.onHello(({ machineId }) => {
    void desktopApp.settingsService.listMachines().then((machines) => {
      const machine = machines.find((item) => item.id === machineId);
      if (!machineTakesAgentSetup(machine)) return;
      const key = `${machineId}:${machine?.lastHello?.instanceId ?? ""}`;
      if (greeted.has(key)) return;
      greeted.add(key);
      run();
    }, () => undefined);
  });
  return () => { clearTimeout(first); clearInterval(timer); stopHello?.(); };
}

let lastMissingRetry = 0;

/** The server lacks parts the settings named (swept, never finished): they go
 *  up again and the settings are published once more. */
export async function agentSetupBodiesMissing(desktopApp: DesktopApp, missing: readonly string[]): Promise<void> {
  await desktopApp.machineAgentSetup.forget(missing);
  if (Date.now() - lastMissingRetry < MISSING_RETRY_MS) return;
  lastMissingRetry = Date.now();
  // A missing program alone (no machine takes the agent setup) is put up
  // again by the settings published once more.
  void refreshMachineAgentSetup(desktopApp).then(async (packs) => {
    if (!packs) await desktopApp.machineLinkService?.syncSettings();
  }).catch(refreshFailed(desktopApp));
}

/** A refresh that failed, written to the log: the next one tries again. */
export function refreshFailed(desktopApp: DesktopApp): (error: unknown) => void {
  return (error) => void desktopApp.debugLogService.write("machine-agent-setup.refresh-error", { message: error instanceof Error ? error.message : String(error) });
}

/**
 * Before a turn of a member on a machine that takes its agent setup from the
 * server: the setup as it is on this computer now, there and switched on, as
 * the SSH path made it before such a turn. Once per bundle and run of the
 * machine's program.
 */
export async function ensureMachineAgentSetup(desktopApp: DesktopApp, machine: MachineRecord, say: (message: string) => void, signal?: AbortSignal): Promise<void> {
  if (!machineTakesAgentSetup(machine)) return;
  const packs = await refreshMachineAgentSetup(desktopApp, { ...(signal ? { signal } : {}), progress: say });
  const pack = packs?.[await variantOf(desktopApp, machine.id)];
  if (!pack) return;
  const key = `${machine.id}:${machine.lastHello?.instanceId ?? ""}`;
  if (activeOn.get(key) === pack.fingerprint) return;
  const link = desktopApp.machineLinkService;
  if (!link) throw new Error("The connection to the server has not started yet. Try again in a minute.");
  say("Making the agent setup ready on the machine…");
  await link.operateMachine(machine.id, { op: "agents.setup", fingerprint: pack.fingerprint }, {
    onProgress: (progress) => { if (progress.message) say(progress.message); },
    silenceMs: 15 * 60_000,
    ...(signal ? { signal } : {})
  });
  activeOn.set(key, pack.fingerprint);
}

/** The bundle a run of a machine's program was found with. */
const activeOn = new Map<string, string>();
