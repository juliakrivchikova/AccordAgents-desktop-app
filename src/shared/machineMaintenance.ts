/**
 * Maintenance of a machine through the User's server (agreement «единый
 * механизм обслуживания машин через сервер», 2.1): the computer that accepted
 * the machine asks for one operation from a closed catalog, the machine does
 * it itself and says how it goes. There is no remote shell: every operation
 * is typed here and carried out by code in the machine's own program.
 *
 * A request is kept in the machine's journal under its id with a hash of its
 * operation. The same request sent again (a lost answer, the computer back
 * after a restart) returns where it stands or its result and never runs it a
 * second time; another operation under the same id is refused. An operation
 * goes on when the computer leaves; the machine's report says how it ended.
 */

import type { AwsDiskChosenWork, AwsDiskCleanCategory, ChatProviderKind, CloudCliKind } from "./types";
import type { MachineProgramReport } from "./machineProgram";
import { isCopySlug, isMachineProjectCopy, type MachineProjectCopy } from "./machineProjectCopy";

/** What the disk operation is asked to do: the same requests the disk script
 *  takes (src/main/services/awsInstanceDiskScript.ts), without the folders,
 *  which the machine knows itself. */
export type MachineDiskRequest =
  | { mode: "report" }
  | { mode: "list"; arg: string }
  | { mode: "clean"; arg: AwsDiskCleanCategory }
  | { mode: "delete"; arg: string[]; withWork: AwsDiskChosenWork };

/** Which CLIs the checks and the tools are for. */
export interface MachineToolsScope {
  /** The CLIs members on the machine use: installed, and their sign-ins checked. */
  providers?: ChatProviderKind[];
  /** CLIs signed in by a key among the members' variables (Grok's XAI_API_KEY). */
  signedInByKey?: CloudCliKind[];
}

/** The closed catalog. */
export type MachineMaintenanceOperation =
  /** The machine checks itself: tools, CLIs and their sign-ins, sandbox,
   *  browser (the checks cloudRunDoctor.ts made over SSH). */
  | { op: "checks"; scope: MachineToolsScope }
  /** Installs what the checks found missing and checks again. No sign-in. */
  | { op: "tools.setup"; scope: MachineToolsScope }
  | { op: "disk"; request: MachineDiskRequest }
  /** Grows the partition and file system to the volume's size (after the
   *  volume grew in AWS, or a VM's disk on its Mac). */
  | { op: "disk.grow" }
  | { op: "reboot" }
  /** "Try again": a release of its program that was swapped back, or whose
   *  switch failed, is installed once more (machineProgram.ts). */
  | { op: "program.retry" }
  /** Makes the agent setup (rules, MCP servers, skills) its settings name
   *  the members' own, once settings naming this bundle have arrived
   *  (shared/machineAgentSetup.ts). The machine does it by itself when its
   *  settings arrive; asked, it says when it is done. */
  | { op: "agents.setup"; fingerprint: string }
  /** Signs a CLI in on the machine with its own sign-in, in the members'
   *  HOME (`claude auth login`, `codex login --device-auth`, `grok login
   *  --device-auth`); its page and code come as the step's interaction, and
   *  Claude's code goes back as input. The CLI keeps the sign-in on the
   *  machine (agreement «единый механизм…», 2.4). */
  | { op: "sign-in"; provider: CloudCliKind }
  /** Its owner removes an encrypted VM (agreement on disk encryption, §11):
   *  it erases its disk's key slots and powers off. Only a VM whose disk is
   *  encrypted does it (its hello lists it); its owner's server forgets its
   *  key record as it leaves the roster. */
  | { op: "machine.retire" }
  /** Receives a snapshot of a project from its computer, piece by piece, and
   *  publishes it where the machine has no copy of it yet; an existing copy
   *  is only looked at (shared/machineProjectCopy.ts). */
  | { op: "project.copy"; copy: MachineProjectCopy }
  /** How the machine's copy of a project is (absent, clean, with uncommitted
   *  work, a folder), by its folder among the copies: asked before a
   *  snapshot is made, so a project the machine has is not read at all. */
  | { op: "project.inspect"; slug: string };

export type MachineMaintenanceOp = MachineMaintenanceOperation["op"];

/** Operations that change the machine: they run one at a time, in order.
 *  Not agents.setup: it only waits for the bundle the machine makes by itself
 *  from its settings, so in the queue it would keep a second request for the
 *  same bundle from seeing how far it got, and tools, disk and reboot behind a
 *  long download (QA on AWS, 2026-12-18). */
export const MACHINE_CHANGING_OPS: ReadonlySet<MachineMaintenanceOp> = new Set<MachineMaintenanceOp>(["tools.setup", "disk.grow", "reboot", "machine.retire", "program.retry"]);

export function machineOperationChanges(operation: MachineMaintenanceOperation): boolean {
  if (operation.op === "disk") return operation.request.mode === "clean" || operation.request.mode === "delete";
  return MACHINE_CHANGING_OPS.has(operation.op);
}

/** Something the User has to do for the operation to go on: open a page,
 *  read a code, paste one back. */
export interface MachineOperationInteraction {
  url?: string;
  code?: string;
  /** What she is asked for, when the operation waits for her input. */
  prompt?: string;
}

export interface MachineOperationProgress {
  phase: string;
  message?: string;
  percent?: number;
  interaction?: MachineOperationInteraction;
}

/** Computer → machine: do this, unless it was asked already. */
export interface MachineMaintenanceRequestBody {
  type: "machine.maintenance.request";
  requestId: string;
  /** The runtime the computer last heard from: a new request made for an
   *  earlier run of the program is refused. Not checked when the request is
   *  in the journal already. */
  instanceId?: string;
  /** A new request is not started after this. */
  expiresAt: string;
  operation: MachineMaintenanceOperation;
}

/** Machine → computer: where an operation stands. `seq` grows by one with
 *  every step, so a step heard twice is told apart. */
export interface MachineMaintenanceProgressBody extends MachineOperationProgress {
  type: "machine.maintenance.progress";
  requestId: string;
  seq: number;
}

/** Computer → machine: what the operation waits for (a sign-in code), or
 *  stop it. */
export interface MachineMaintenanceInputBody {
  type: "machine.maintenance.input";
  requestId: string;
  input: { kind: "text"; value: string } | { kind: "cancel" }
    /** The computer still waits for it: a sign-in ends when this stops
     *  coming, so none is left running after its computer went away. */
    | { kind: "alive" };
}

/** How often a computer that waits for a sign-in says it still does, and how
 *  long the machine waits without a word before it ends the sign-in. */
export const MACHINE_SIGN_IN_ALIVE_MS = 15_000;
export const MACHINE_SIGN_IN_GONE_MS = 60_000;

export type MachineOperationEnd = "done" | "failed" | "cancelled" | "interrupted" | "refused";

/** Machine → computer: how an operation ended (or why it was not started). */
export interface MachineMaintenanceResultBody {
  type: "machine.maintenance.result";
  requestId: string;
  ok: boolean;
  end: MachineOperationEnd;
  error?: string;
  result?: unknown;
}

/** One operation as the machine's report lists it, without its result. */
export interface MachineOperationSummary {
  requestId: string;
  op: MachineMaintenanceOp;
  state: "waiting" | "running" | MachineOperationEnd;
  startedAt: string;
  endedAt?: string;
  phase?: string;
  error?: string;
}

/** Machine → computer: how the machine is, sent when the computer greets it
 *  and when something in it changed. It replaces asking the machine over SSH. */
export interface MachineReport {
  version: 1;
  at: string;
  appVersion: string;
  /** Its disk is encrypted with a key its owner's server keeps (a VM on a
   *  Mac, agreement on disk encryption); absent elsewhere. */
  diskEncrypted?: boolean;
  /** The operations it ran lately, newest first. */
  operations: MachineOperationSummary[];
  /** Its program: the release that runs, one on trial, one pending, one
   *  swapped back (agreement «единый механизм…», 2.6); absent from a program
   *  that does not update itself. */
  program?: MachineProgramReport;
  /** What the machine is (its page shows it); absent from older programs. */
  system?: MachineSystemSummary;
  /** Its move to the server its owner's computer uses failed last with this
   *  (mockup v16 G2); it tries again every 5 minutes meanwhile. */
  serverMoveFailure?: { reason: string; at: string };
}

export interface MachineSystemSummary {
  /** "Ubuntu 24.04". */
  os: string;
  cores: number;
  memoryBytes: number;
  /** The whole disk its root file system is on, when it could be read. */
  diskBytes?: number;
}

export interface MachineReportBody {
  type: "machine.report";
  report: MachineReport;
}

const DISK_MODES = new Set(["report", "list", "clean", "delete"]);

/** Only what the catalog has, in the shape it has it: anything else from
 *  the wire is refused before it reaches the code that does it. */
export function isMachineMaintenanceOperation(value: unknown): value is MachineMaintenanceOperation {
  if (!value || typeof value !== "object") return false;
  const operation = value as { op?: unknown; request?: { mode?: unknown; arg?: unknown; withWork?: unknown } };
  switch (operation.op) {
    case "checks":
    case "tools.setup":
      return isToolsScope((value as { scope?: unknown }).scope);
    case "disk": {
      const request = operation.request;
      if (!request || typeof request !== "object" || !DISK_MODES.has(String(request.mode))) return false;
      if (request.mode === "report") return true;
      if (request.mode === "list" || request.mode === "clean") return typeof request.arg === "string";
      return Array.isArray(request.arg) && request.arg.every((item) => typeof item === "string")
        && Boolean(request.withWork) && typeof request.withWork === "object";
    }
    case "disk.grow":
    case "reboot":
    case "machine.retire":
    case "program.retry":
      return true;
    case "agents.setup":
      return typeof (value as { fingerprint?: unknown }).fingerprint === "string" && /^[0-9a-f]{64}$/.test((value as { fingerprint: string }).fingerprint);
    case "sign-in":
      return CLOUD_CLIS.has(String((value as { provider?: unknown }).provider));
    case "project.copy":
      return isMachineProjectCopy((value as { copy?: unknown }).copy);
    case "project.inspect":
      return isCopySlug((value as { slug?: unknown }).slug);
    default:
      return false;
  }
}

const PROVIDERS = new Set(["codex-cli", "claude-code", "grok-cli", "gemini-cli"]);
const CLOUD_CLIS = new Set(["codex-cli", "claude-code", "grok-cli"]);

function isToolsScope(value: unknown): value is MachineToolsScope {
  if (!value || typeof value !== "object") return false;
  const scope = value as { providers?: unknown; signedInByKey?: unknown };
  const list = (items: unknown, allowed: Set<string>): boolean => items === undefined
    || (Array.isArray(items) && items.length <= 8 && items.every((item) => typeof item === "string" && allowed.has(item)));
  return list(scope.providers, PROVIDERS) && list(scope.signedInByKey, CLOUD_CLIS);
}

/** The JSON of a value with its keys in order: the same operation hashes the
 *  same whatever order its fields came in. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
