import { randomUUID } from "node:crypto";
import type { MachineMaintenanceOperation, MachineToolsScope } from "../../shared/machineMaintenance";
import type { MachineRecord } from "../../shared/machineLink";
import type {
  CloudCliKind, CloudRunWorkerDoctorReport, CloudRunWorkerSetupProgress, RemoteVmSetupSnapshot, RemoteVmSetupStep, RemoteVmSetupStepId
} from "../../shared/types";
import { machineDoctorReport } from "./awsWorkerSetup";
import type { MachineOperationCall } from "./machineLink/machineOperations";
import { SIGN_IN_STAGE, type MachineSignIns } from "./machineSignIns";
import type { MachineFirstChoice } from "../../shared/machineSharing";
import { projectsToCopy, runFirstChoiceSteps, waitsForChoice, type MachineFirstChoiceSteps } from "./machineFirstChoiceSteps";

/** What Finish setup needs of the link to the User's machines. */
export interface RemoteVmSetupLink {
  operateMachine(machineId: string, operation: MachineMaintenanceOperation, call?: MachineOperationCall): Promise<unknown>;
  isMachineConnected(machineId: string): boolean;
}

export interface RemoteVmSetupDeps {
  link: () => RemoteVmSetupLink | undefined;
  signIns: Pick<MachineSignIns, "run">;
  machine: (machineId: string) => Promise<MachineRecord | undefined>;
  /** The agents the User has on, and those signed in by a key instead
   *  (none when the VM gets no environment variables). */
  scope: (machineId: string) => Promise<MachineToolsScope>;
  /** What the VM gets from this computer, chosen before its first setup. */
  firstChoice: MachineFirstChoiceSteps;
  publish: (snapshot: RemoteVmSetupSnapshot) => void;
  now?: () => Date;
}

const SIGN_IN_ORDER: readonly CloudCliKind[] = ["codex-cli", "claude-code", "grok-cli"];
const SIGN_IN_STEP: Record<CloudCliKind, RemoteVmSetupStepId> = { "codex-cli": "sign-in-codex", "claude-code": "sign-in-claude", "grok-cli": "sign-in-grok" };
const CLI_NAME: Record<CloudCliKind, string> = { "codex-cli": "Codex", "claude-code": "Claude Code", "grok-cli": "Grok" };
/** Installing a CLI on a slow VM takes minutes with nothing to say meanwhile. */
const TOOLS_SILENCE_MS = 15 * 60_000;

/**
 * Finish setup of a remote VM (mockups B4, B5): its connection and program,
 * the tools when its checks miss some, then each agent's sign-in that is not
 * done yet, every one skippable. All of it through the User's server, the
 * same operations the AWS instance that joined by itself goes through. One
 * setup runs per VM; asking again shows the one that runs.
 */
export class RemoteVmSetup {
  private readonly setups = new Map<string, RemoteVmSetupSnapshot>();
  /** Setups that only finish copying projects, by VM (resumeCopies). */
  private readonly copiesOnly = new Set<string>();
  private readonly now: () => Date;

  constructor(private readonly deps: RemoteVmSetupDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** The setups of this run of the app, the last one per VM. */
  list(): RemoteVmSetupSnapshot[] { return [...this.setups.values()]; }

  /** The VM's checks: what is installed and signed in there. */
  async checks(machineId: string): Promise<CloudRunWorkerDoctorReport> {
    const link = this.connected(machineId);
    return machineDoctorReport(await link.operateMachine(machineId, { op: "checks", scope: await this.deps.scope(machineId) }));
  }

  /** `choice`: what the VM gets, chosen before its first setup (mockup H1);
   *  a later Finish setup has none. */
  start(machineId: string, choice?: MachineFirstChoice): RemoteVmSetupSnapshot {
    const running = this.setups.get(machineId);
    // Asked for while its projects are still being copied, it goes on after them.
    this.copiesOnly.delete(machineId);
    if (running?.phase === "running") return running;
    return this.begin(machineId, choice);
  }

  /** Goes on with the projects a first setup was copying when the app closed,
   *  and nothing else: the tools and the sign-ins wait for Finish setup. */
  resumeCopies(machineId: string): void {
    if (this.setups.get(machineId)?.phase === "running") return;
    this.copiesOnly.add(machineId);
    this.begin(machineId, undefined);
  }

  private begin(machineId: string, choice: MachineFirstChoice | undefined): RemoteVmSetupSnapshot {
    const snapshot: RemoteVmSetupSnapshot = {
      operationId: randomUUID(), machineId, phase: "running", message: "Checking the connection…",
      steps: [{ id: "connection", state: "current", startedAt: this.now().toISOString() }]
    };
    this.save(snapshot);
    void this.run(snapshot, choice).catch(() => undefined);
    return snapshot;
  }

  private async run(first: RemoteVmSetupSnapshot, choice: MachineFirstChoice | undefined): Promise<void> {
    let snapshot = first;
    const emit = (change: Partial<RemoteVmSetupSnapshot>): void => { snapshot = { ...snapshot, ...change }; this.save(snapshot); };
    const step = (id: RemoteVmSetupStepId, state: RemoteVmSetupStep["state"], detail?: string): void => {
      const startedAt = state === "current" ? snapshot.steps.find((item) => item.id === id && item.state === "current")?.startedAt ?? this.now().toISOString() : undefined;
      emit({ steps: snapshot.steps.map((item) => item.id === id ? { id, state, ...(detail ? { detail } : {}), ...(startedAt ? { startedAt } : {}) } : item) });
    };
    try {
      const machineId = snapshot.machineId;
      const machine = await this.deps.machine(machineId);
      if (!machine) throw new Error("This VM is no longer among the machines.");
      const link = this.connected(machineId);
      if (!choice && await waitsForChoice(this.deps.firstChoice, machineId)) throw new Error("Choose what the VM gets from this computer first.");
      const hello = machine.lastHello;
      step("connection", "done", platformLabel(hello?.platform));
      emit({
        message: "Checking the VM…",
        steps: [...snapshot.steps, {
          id: "program", state: "done",
          detail: hello?.appVersion ? `Version ${hello.appVersion}, installed when the VM was created.` : "Installed when the VM was created."
        }]
      });
      // What the VM gets, then the projects chosen to copy (mockup H2).
      const projects = await projectsToCopy(this.deps.firstChoice, machineId, choice);
      emit({ steps: [...snapshot.steps, ...(choice ? [{ id: "sharing" as const, state: "pending" as const }] : []),
        ...(projects.length ? [{ id: "projects" as const, state: "pending" as const }] : [])] });
      await runFirstChoiceSteps(this.deps.firstChoice, machineId, choice, projects, (id, state, detail) => {
        step(id, state, detail);
        if (state === "current" && detail) emit({ message: detail });
      });
      if (this.copiesOnly.delete(machineId)) {
        emit({ phase: "done", message: snapshot.steps.find((item) => item.id === "projects")?.detail ?? "Nothing to copy." });
        return;
      }
      const scope = await this.deps.scope(machineId);
      let report = machineDoctorReport(await link.operateMachine(machineId, { op: "checks", scope }));
      const toolsMissing = !report.ok;
      const signIns = SIGN_IN_ORDER.filter((kind) => scope.providers?.includes(kind) && !signedIn(report, kind));
      emit({
        steps: [
          ...snapshot.steps,
          ...(toolsMissing ? [{ id: "tools" as const, state: "pending" as const }] : []),
          ...signIns.map((kind): RemoteVmSetupStep => ({ id: SIGN_IN_STEP[kind], state: "pending" }))
        ]
      });
      if (toolsMissing) {
        step("tools", "current", "Setting up the tools the agents use…");
        emit({ message: "Setting up the tools the agents use…" });
        report = machineDoctorReport(await link.operateMachine(machineId, { op: "tools.setup", scope }, {
          silenceMs: TOOLS_SILENCE_MS,
          onProgress: (progress) => { if (progress.message) { step("tools", "current", progress.message); emit({ message: progress.message }); } }
        }));
        if (!report.ok) {
          const missing = report.checks.filter((check) => check.status === "fail").map((check) => check.label);
          step("tools", "failed", missing.length ? `Not ready: ${missing.join(", ")}.` : report.message);
          emit({ phase: "error", message: report.message, report });
          return;
        }
        step("tools", "done", "Installed.");
      }
      for (const kind of signIns) {
        const id = SIGN_IN_STEP[kind];
        if (signedIn(report, kind)) { step(id, "done", "Signed in."); continue; }
        step(id, "current", `Starting the ${CLI_NAME[kind]} sign-in…`);
        const ended = await this.deps.signIns.run(machineId, kind, (progress: CloudRunWorkerSetupProgress) => {
          step(id, "current", progress.message);
          emit({ message: progress.message, authProvider: progress.authProvider, authRequestId: progress.authRequestId, authUrl: progress.authUrl, authCode: progress.authCode });
        });
        step(id, ended.outcome === "completed" ? "done" : "skipped", ended.outcome === "completed" ? "Signed in." : ended.message);
        // The sign-in no longer waits: its page and code leave the window.
        emit({ message: ended.message, authProvider: undefined, authRequestId: undefined, authUrl: undefined, authCode: undefined });
      }
      emit({ message: "Checking the VM again…" });
      report = machineDoctorReport(await link.operateMachine(machineId, { op: "checks", scope }));
      emit({ phase: "done", message: readyMessage(snapshot.steps), report });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const current = snapshot.steps.find((item) => item.state === "current");
      if (current) step(current.id, "failed", message);
      emit({ phase: "error", message, authProvider: undefined, authRequestId: undefined, authUrl: undefined, authCode: undefined });
    }
  }

  private connected(machineId: string): RemoteVmSetupLink {
    const link = this.deps.link();
    if (!link) throw new Error("The connection to the server has not started yet. Try again in a minute.");
    if (!link.isMachineConnected(machineId)) throw new Error("The VM is not connected to the server now. Finish setup once it is.");
    return link;
  }

  private save(snapshot: RemoteVmSetupSnapshot): void {
    this.setups.set(snapshot.machineId, snapshot);
    this.deps.publish(snapshot);
  }
}

/** Whether the VM's checks say the agent is signed in there. Its check only
 *  warns when it is not, so only a pass counts. */
export function signedIn(report: CloudRunWorkerDoctorReport, kind: CloudCliKind): boolean {
  return report.checks.find((check) => check.id === SIGN_IN_STAGE[kind])?.status === "pass";
}

/** "Linux · arm64" from the program's "linux-arm64". */
function platformLabel(platform: string | undefined): string | undefined {
  if (!platform) return undefined;
  const [os, arch] = platform.split("-");
  const name = os === "linux" ? "Linux" : os === "darwin" ? "macOS" : os;
  return arch ? `${name} · ${arch}` : name;
}

/** Ready, and what is left for later, in one sentence. */
function readyMessage(steps: RemoteVmSetupStep[]): string {
  const notSignedIn = SIGN_IN_ORDER.filter((kind) => steps.some((step) => step.id === SIGN_IN_STEP[kind] && step.state === "skipped")).map((kind) => CLI_NAME[kind]);
  if (!notSignedIn.length) return "Ready.";
  const names = notSignedIn.length === 1 ? notSignedIn[0] : `${notSignedIn.slice(0, -1).join(", ")} and ${notSignedIn[notSignedIn.length - 1]}`;
  return `Ready. ${names} ${notSignedIn.length === 1 ? "is" : "are"} not signed in; Finish setup in Machines signs ${notSignedIn.length === 1 ? "it" : "them"} in later.`;
}
