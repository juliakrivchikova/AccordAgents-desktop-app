import type { MachineMaintenanceOp, MachineMaintenanceOperation, MachineToolsScope } from "../shared/machineMaintenance";
import type { CloudRunWorkerSettings } from "../shared/types";
import { parseLastJson } from "../main/services/awsInstanceDisk";
import { awsInstanceDiskScript } from "../main/services/awsInstanceDiskScript";
import { CloudRunDoctorService, type CloudRunDoctorOptions, type CloudRunSshExecRequest } from "../main/services/cloudRunDoctor";
import { runCommand } from "../main/services/command";
import { machineRootCommand } from "../main/services/machineRootHelper";
import type { MachineOperationContext, MachineOperationHandler } from "../main/services/machineOperations/runner";
import { remoteProfileCommand } from "../main/services/remoteWorkerTarget";

/** What this program does itself (said in its hello). */
export const MACHINE_OPERATIONS: MachineMaintenanceOp[] = ["checks", "tools.setup", "disk", "disk.grow", "reboot"];

const DISK_READ_TIMEOUT_MS = 4 * 60_000;
const DISK_CHANGE_TIMEOUT_MS = 5 * 60_000;
const GROW_TIMEOUT_MS = 5 * 60_000;

export interface MachineMaintenanceFolders {
  /** This environment's program folder (the service's working directory). */
  installRoot: string;
  userDataDir: string;
  /** The HOME members run in, when it is not the user's own. */
  profileHome?: string;
}

/**
 * The machine's side of the catalog (shared/machineMaintenance.ts): the same
 * checks, installs and disk work the computer did over SSH, here run by the
 * machine itself, as root only through its root helper.
 */
export function machineMaintenanceHandler(folders: MachineMaintenanceFolders, gitIdentity: () => { name?: string; email?: string }): MachineOperationHandler {
  const doctor = new CloudRunDoctorService({
    sshExec: localExec,
    rootCommand: machineRootCommand,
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
  return async (operation: MachineMaintenanceOperation, context: MachineOperationContext): Promise<unknown> => {
    switch (operation.op) {
      case "checks":
        context.progress({ phase: "Checking the machine" });
        return doctor.diagnose(settings, doctorOptions(operation.scope));
      case "tools.setup":
        return doctor.setup(settings, (step) => { context.progress({ phase: step.stage, message: step.message }); }, doctorOptions(operation.scope));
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
      case "reboot":
        context.progress({ phase: "Restarting the machine" });
        // Its answer goes first; the restart follows a moment later.
        setTimeout(() => { void runCommand("bash", ["-c", machineRootCommand({ action: "reboot" })], { timeoutMs: 60_000 }).catch(() => undefined); }, 2_000).unref?.();
        return { rebooting: true };
    }
  };
}

/** A command the doctor would have run over SSH, run here in the members'
 *  profile, as it was there. */
async function localExec(request: CloudRunSshExecRequest): Promise<string> {
  const result = await runCommand("bash", ["-c", remoteProfileCommand(request.worker.profileHome, request.command)], {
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
  const result = await runCommand("bash", ["-c", `command -v timeout >/dev/null 2>&1 && exec timeout -k 10 ${seconds} python3 - || exec python3 -`], {
    input: script, timeoutMs, signal
  });
  const parsed = parseLastJson(result.stdout) as { ok?: boolean; error?: string } | undefined;
  if (!parsed) throw new Error("The disk check did not answer.");
  if (parsed.ok === false) throw new Error(parsed.error ? `Refused: ${parsed.error}.` : "Refused.");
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
