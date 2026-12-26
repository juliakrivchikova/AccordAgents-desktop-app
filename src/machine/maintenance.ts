import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import {
  canonicalJson, MACHINE_SIGN_IN_GONE_MS, type MachineMaintenanceOp, type MachineMaintenanceOperation, type MachineToolsScope
} from "../shared/machineMaintenance";
import { CLOUD_CLI_NAME, signInSignsOutFirst } from "../shared/machineAccounts";
import { assertAwsMachinePowerConfig, MACHINE_POWER_KEY_CHECK_MS, MachinePowerRefusal, type AwsMachinePowerConfig } from "../shared/machinePower";
import { AwsMachinePowerClient, verifyMachinePowerKey } from "../shared/awsMachinePowerClient";
import { assertCurrentAwsMachine } from "../main/services/awsMachineIdentity";
import type { CloudCliKind, CloudRunWorkerSettings } from "../shared/types";
import { parseLastJson } from "../main/services/awsInstanceDisk";
import { awsInstanceDiskScript } from "../main/services/awsInstanceDiskScript";
import { CloudRunDoctorService, type CloudRunDoctorOptions, type CloudRunSshExecRequest } from "../main/services/cloudRunDoctor";
import { runCommand } from "../main/services/command";
import { MACHINE_ROOT_HELPER_PATH, machineRootCommand, type MachineRootAction } from "../main/services/machineRootHelper";
import type { MachineOperationContext, MachineOperationHandler } from "../main/services/machineOperations/runner";
import { remoteProfileCommand } from "../main/services/remoteWorkerTarget";
import { shellQuotePosix } from "../main/services/cloudRunWorkers";
import type { MachineAgentSetupApplier } from "./agentSetup";
import type { MachineProjectCopies } from "./projectCopy";
import { withSignedInAccounts } from "./signedInAccounts";
import { isEncryptedMachine, rootHelper, rootHelperKnows, type DiskPassHelper } from "./diskPass";

/** What this program does itself (said in its hello). */
export const MACHINE_OPERATIONS: MachineMaintenanceOp[] = ["checks", "tools.setup", "disk", "disk.grow", "reboot", "agents.setup", "sign-in", "project.copy", "project.inspect"];

/** The operations of this machine: a VM whose disk is encrypted also erases
 *  its key when its owner removes it, once its root helper can; a program
 *  that updates itself installs a release that was swapped back again. */
export function machineOperations(encrypted: boolean, helperKnows: (action: string) => boolean = rootHelperKnows, updatesItself = false): MachineMaintenanceOp[] {
  return [
    ...MACHINE_OPERATIONS,
    ...(encrypted && helperKnows("disk-retire") ? ["machine.retire" as const] : []),
    ...(updatesItself ? ["program.retry" as const] : [])
  ];
}

const DISK_READ_TIMEOUT_MS = 4 * 60_000;
const DISK_CHANGE_TIMEOUT_MS = 5 * 60_000;
const GROW_TIMEOUT_MS = 5 * 60_000;

export interface MachineMaintenanceFolders {
  /** This environment's program folder (the service's working directory). */
  installRoot: string;
  userDataDir: string;
  /** The HOME members run in, when it is not the user's own. */
  profileHome?: string;
  /** Its program's own updates (programUpdate.ts), when it updates itself. */
  program?: { retry(): Promise<void> };
  /** The projects its computer copies to it (projectCopy.ts). */
  copies?: Pick<MachineProjectCopies, "receive" | "inspect">;
  /** Told that a CLI's account here changed: members' processes started
   *  before it keep the old one. */
  accountChanged?: (provider: CloudCliKind) => void;
}

/**
 * The machine's side of the catalog (shared/machineMaintenance.ts): the same
 * checks, installs and disk work the computer did over SSH, here run by the
 * machine itself, as root only through its root helper.
 */
export function machineMaintenanceHandler(folders: MachineMaintenanceFolders, gitIdentity: () => { name?: string; email?: string },
  agentSetup: Pick<MachineAgentSetupApplier, "waitFor">, timing: SignInTiming = {}): MachineOperationHandler {
  const doctor = new CloudRunDoctorService({
    sshExec: (request) => localExec(request, timing.pathFirst),
    rootCommand: (request) => rootCommandHere(request, timing.rootHelperPath ?? MACHINE_ROOT_HELPER_PATH),
    rootHelperReady: () => existsSync(timing.rootHelperPath ?? MACHINE_ROOT_HELPER_PATH),
    localGitIdentity: async () => gitIdentity()
  });
  const settings: CloudRunWorkerSettings = { host: "localhost", workerRoot: folders.installRoot };
  const doctorOptions = (scope: MachineToolsScope): CloudRunDoctorOptions => ({
    profileHome: folders.profileHome,
    ...(scope.providers?.length ? { requiredProviderKinds: scope.providers } : {}),
    ...(scope.signedInByKey?.length ? { signedInByKey: scope.signedInByKey } : {}),
    // Sign-ins are their own operation.
    signIn: "optional",
    offerSignIn: []
  });
  const accounts = { home: folders.profileHome, pathFirst: timing.pathFirst };
  return async (operation: MachineMaintenanceOperation, context: MachineOperationContext): Promise<unknown> => {
    switch (operation.op) {
      case "checks":
        context.progress({ phase: "Checking the machine" });
        return withSignedInAccounts(await doctor.diagnose(settings, doctorOptions(operation.scope)), operation.scope.providers, accounts);
      case "tools.setup":
        return withSignedInAccounts(await doctor.setup(settings, (step) => { context.progress({ phase: step.stage, message: step.message }); }, doctorOptions(operation.scope)),
          operation.scope.providers, accounts);
      case "disk": {
        const change = operation.request.mode === "clean" || operation.request.mode === "delete";
        context.progress({ phase: change ? "Cleaning up the disk" : "Measuring the disk" });
        return runDiskScript(folders, operation.request, change ? DISK_CHANGE_TIMEOUT_MS : DISK_READ_TIMEOUT_MS, context.signal);
      }
      case "disk.grow": {
        context.progress({ phase: "Growing the file system" });
        const sizeGb = await volumeSizeGb();
        await runCommand("bash", ["-c", machineRootCommand({ action: "grow-filesystem", sizeGb })], { timeoutMs: GROW_TIMEOUT_MS, signal: context.signal });
        return { sizeGb };
      }
      case "agents.setup":
        context.progress({ phase: "Agent setup" });
        return agentSetup.waitFor(operation.fingerprint, context.signal, (message) => { context.progress({ phase: "Agent setup", message }); });
      case "sign-in":
        return signInHere(doctor, settings, folders, operation.provider, context, timing);
      case "reboot":
        context.progress({ phase: "Restarting the machine" });
        // Its answer goes first; the restart follows a moment later.
        setTimeout(() => { void runCommand("bash", ["-c", machineRootCommand({ action: "reboot" })], { timeoutMs: 60_000 }).catch(() => undefined); }, 2_000).unref?.();
        return { rebooting: true };
      case "program.retry":
        if (!folders.program) throw new Error("This machine's program does not update itself.");
        context.progress({ phase: "Installing its program again" });
        await folders.program.retry();
        return { retried: true };
      case "project.copy":
        if (!folders.copies) throw new Error("This machine's program does not take project copies.");
        return folders.copies.receive(operation.copy, context);
      case "project.inspect":
        if (!folders.copies) throw new Error("This machine's program does not take project copies.");
        return folders.copies.inspect(operation.slug, context.signal);
      case "machine.retire": {
        if (!(timing.encrypted ?? isEncryptedMachine)()) throw new Error("This machine's disk is not encrypted: it has no key to erase.");
        context.progress({ phase: "Erasing the disk key" });
        const helper = timing.helper ?? rootHelper();
        await helper(["disk-retire"]);
        // Its answer goes first; it powers off a moment later.
        setTimeout(() => { void helper(["poweroff"]).catch(() => undefined); }, timing.powerOffAfterMs ?? 2_000).unref?.();
        return { retired: true };
      }
    }
  };
}

/** How long a sign-in goes on without a word from its computer, and how
 *  often that is looked at (shorter in tests). */
export interface SignInTiming {
  goneMs?: number;
  watchMs?: number;
  /** A folder looked in first for the CLIs (a test's stand-ins, never the
   *  computer's own). */
  pathFirst?: string;
  /** Where the root helper is looked for (a test's own path). */
  rootHelperPath?: string;
  /** Whether this machine's disk is encrypted, the root helper, and how soon
   *  a retired machine powers off (a test's own). */
  encrypted?: () => boolean;
  helper?: DiskPassHelper;
  powerOffAfterMs?: number;
}

/**
 * The helper's command for an install as root. A machine set up by hand has
 * no helper (only the loader writes it), and its program runs nothing else
 * as root: that is said in words, not as "sudo exited with code 1".
 */
function rootCommandHere(request: MachineRootAction, helperPath: string): string {
  if (!existsSync(helperPath)) {
    throw new Error("This machine cannot install tools as root: it was set up by hand, without the AccordAgents helper. Install what is missing on it by hand, then check again.");
  }
  return machineRootCommand(request);
}

/**
 * A CLI's own sign-in here, in the members' profile, for the computer that
 * asked: the page and code it shows go to that computer as the step's
 * interaction, and Claude's code comes back as input, to the sign-in's own
 * process only. Cancel, the CLI's time limit, or the computer no longer
 * waiting (no word for a minute) ends the sign-in's process (agreement
 * «единый механизм…», 2.4).
 */
async function signInHere(doctor: CloudRunDoctorService, settings: CloudRunWorkerSettings, folders: MachineMaintenanceFolders,
  provider: CloudCliKind, context: MachineOperationContext, timing: SignInTiming): Promise<{ signedIn: true }> {
  const name = CLOUD_CLI_NAME[provider];
  const phase = `Sign in to ${name}`;
  let signInId: string | undefined;
  let gone = false;
  let asking = false;
  /** Whether the CLI may be on another account now. */
  let changed = signInSignsOutFirst(provider);
  const stop = (): void => { if (signInId) doctor.cancelAuth(signInId); };
  context.signal.addEventListener("abort", stop, { once: true });
  const watch = setInterval(() => {
    if (Date.now() - context.heardAt() <= (timing.goneMs ?? MACHINE_SIGN_IN_GONE_MS)) return;
    gone = true;
    stop();
  }, timing.watchMs ?? 5_000);
  watch.unref?.();
  // Claude's code, asked for again as long as the sign-in refuses what came.
  const askForCode = async (url: string, id: string): Promise<void> => {
    let message = "Open the sign-in page, approve access, then paste the code Claude shows.";
    for (;;) {
      const value = await context.input({ phase, message, interaction: { url, prompt: "Code from Claude" } });
      try {
        doctor.submitAuthCode(id, value);
        changed = true;
        context.progress({ phase, message: "Checking the Claude Code sign-in…" });
        return;
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
    }
  };
  try {
    context.progress({ phase, message: `Starting the ${name} sign-in…` });
    await doctor.signIn(settings, provider, (step) => {
      if (step.authRequestId) signInId = step.authRequestId;
      // Stopped while it was starting: its id is known only now.
      if (context.signal.aborted || gone) {
        stop();
        return;
      }
      if (!step.authUrl) return;
      // Grok saves the account before it ends: one stopped in between is on it.
      if (provider === "grok-cli") changed = true;
      if (provider !== "claude-code") {
        context.progress({ phase, message: step.authCode ? `Enter the code on the ${name} page.` : `Waiting for the ${name} code…`,
          interaction: { url: step.authUrl, ...(step.authCode ? { code: step.authCode } : {}) } });
        return;
      }
      if (asking || !signInId) return;
      asking = true;
      void askForCode(step.authUrl, signInId).catch(() => undefined);
    }, { profileHome: folders.profileHome });
    changed = true;
    return { signedIn: true };
  } catch (error) {
    if (gone) throw new Error(`The computer that asked for the ${name} sign-in stopped waiting for it, so it was ended.`);
    if (context.signal.aborted) throw new Error("Stopped.");
    throw error;
  } finally {
    clearInterval(watch);
    context.signal.removeEventListener("abort", stop);
    if (changed) folders.accountChanged?.(provider);
  }
}

/** A command the doctor would have run over SSH, run here in the members'
 *  profile, as it was there. */
async function localExec(request: CloudRunSshExecRequest, pathFirst?: string): Promise<string> {
  const command = remoteProfileCommand(request.worker.profileHome, request.command);
  const result = await runCommand("bash", ["-c", pathFirst ? `export PATH=${shellQuotePosix(pathFirst)}:"$PATH"; ${command}` : command], {
    timeoutMs: request.timeoutMs,
    ...(request.onStdout ? { onStdout: request.onStdout } : {}),
    ...(request.inputStream ? { inputStream: request.inputStream } : {}),
    ...(request.signal ? { signal: request.signal } : {})
  });
  return result.stdout;
}

async function runDiskScript(folders: MachineMaintenanceFolders, request: Extract<MachineMaintenanceOperation, { op: "disk" }>["request"], timeoutMs: number, signal: AbortSignal): Promise<unknown> {
  const script = awsInstanceDiskScript({
    mode: request.mode, root: folders.installRoot, data: folders.userDataDir,
    ...("arg" in request ? { arg: request.arg } : {}),
    ...(request.mode === "delete" ? { withWork: request.withWork } : {})
  });
  const seconds = Math.max(1, Math.floor((timeoutMs - 15_000) / 1000));
  // In the account's own HOME, as it ran over SSH: the service's HOME is the
  // members' profile inside this environment's folder, and the script finds
  // every environment's folders beside each other in the account's home.
  const result = await runCommand("bash", ["-c", `command -v timeout >/dev/null 2>&1 && exec timeout -k 10 ${seconds} python3 - || exec python3 -`], {
    input: script, timeoutMs, signal, env: { HOME: userInfo().homedir }
  });
  // Its refusal is an answer too: the computer reads it as it reads one
  // that came over SSH.
  const parsed = parseLastJson(result.stdout);
  if (!parsed) throw new Error("The disk check did not answer.");
  return parsed;
}

/** The size of the disk the root file system is on, in whole GiB. */
async function volumeSizeGb(): Promise<number> {
  const source = (await runCommand("findmnt", ["-n", "-o", "SOURCE", "/"], { timeoutMs: 10_000 })).stdout.trim();
  const parent = (await runCommand("lsblk", ["-n", "-o", "PKNAME", source], { timeoutMs: 10_000 })).stdout.trim().split("\n")[0]?.trim();
  const device = parent ? `/dev/${parent}` : source;
  const bytes = Number((await runCommand("lsblk", ["-b", "-d", "-n", "-o", "SIZE", device], { timeoutMs: 10_000 })).stdout.trim());
  if (!Number.isFinite(bytes) || bytes <= 0) throw new Error("The size of the disk could not be read.");
  return Math.floor(bytes / (1024 ** 3));
}

/** Keeps the members' git identity to the one its computer published (no
 *  change when it already is, or when none was given). */
export async function applyGitIdentity(identity: { name?: string; email?: string }): Promise<void> {
  for (const [key, value] of [["user.name", identity.name], ["user.email", identity.email]] as const) {
    const wanted = value?.trim();
    if (!wanted) continue;
    const current = await runCommand("git", ["config", "--global", key], { timeoutMs: 10_000 }).then((result) => result.stdout.trim(), () => "");
    if (current !== wanted) await runCommand("git", ["config", "--global", key, wanted], { timeoutMs: 10_000 });
  }
}

/**
 * A stop key from the computer's document, for an instance that joined the
 * server by itself: checked as the installer checks one (for this very
 * instance, and AWS lets it stop it), then saved. True when a new key was
 * saved: the program then restarts once idle, so its idle stop runs with it.
 * A key AWS or this instance refused is not tried again.
 */
export async function takePowerKeyFromDocument(config: AwsMachinePowerConfig | undefined, deps: {
  current: () => Promise<AwsMachinePowerConfig | undefined>;
  save: (config: AwsMachinePowerConfig) => Promise<void>;
  refused: Set<string>;
  log: (event: string, data: Record<string, unknown>) => void;
  /** Told the id of a key refused for good. */
  onRefused?: (keyId: string) => void;
}): Promise<boolean> {
  if (!config) return false;
  const current = await deps.current();
  if (current && canonicalJson(current) === canonicalJson(config)) return false;
  const id = canonicalJson(config);
  if (deps.refused.has(id)) return false;
  let client: AwsMachinePowerClient | undefined;
  try {
    assertAwsMachinePowerConfig(config);
    client = new AwsMachinePowerClient(config);
    await assertCurrentAwsMachine(config);
    await verifyMachinePowerKey(client, { deadlineMs: MACHINE_POWER_KEY_CHECK_MS, retryMs: 5_000 });
  } catch (error) {
    // A malformed key or AWS's no is final; anything else is tried with
    // the next document.
    if (error instanceof MachinePowerRefusal || !client) {
      deps.refused.add(id);
      const keyId = (config as Partial<AwsMachinePowerConfig>).credentials?.accessKeyId;
      if (typeof keyId === "string") deps.onRefused?.(keyId);
    }
    deps.log("machine.power-key.refused", { message: error instanceof Error ? error.message : String(error) });
    return false;
  } finally {
    client?.close();
  }
  await deps.save(config);
  deps.log("machine.power-key.taken", {});
  return true;
}
