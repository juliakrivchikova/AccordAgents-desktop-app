import { access, readFile } from "node:fs/promises";
import type { AwsLegacySsh, AwsWorkerHandleInfo, CloudRunWorkerSettings } from "../../../../shared/types";
import { machineThroughServer } from "../../../../shared/machineLink";
import { CommandError } from "../../command";
import { isAwsAuthorizationError } from "../../awsEc2Client";
import { safeAwsErrorLogFields } from "../access/handles";
import { shellQuotePosix } from "../../cloudRunWorkers";
import { forgetWorkerHostKey, isAwsMachineAlias } from "../../awsWorkerHostKeys";
import { awsWorkerKeyDir } from "../../awsWorkerKeyMaterial";
import { ipToCidr } from "../../awsWorkerProvisioning";
import { MACHINE_WATCHDOG_CONFIG_DIR } from "../../machineWatchdog";
import type { Ec2Client } from "../../awsWorkerLifecycle";
import { WORKER_SSH_USER } from "../constants";
import type { AwsDependencies } from "../dependencies";
import type { AwsModules } from "../modules";

/** How often a cleanup that waits on something looks again by itself. */
const CLEANUP_RETRY_MS = 15 * 60_000;
/** The instance still has an environment that has not moved. */
const WAITING_EXIT = 3;

/**
 * What the one-time move off SSH leaves to take away once nothing depends on
 * it (agreement «единый механизм обслуживания машин через сервер», 2.9). Only
 * this computer's own things go:
 *
 * 1. its key from the instance's authorized_keys, once every environment on
 *    the instance runs with its watchdog (deleting the key pair in AWS would
 *    not take the key off the machine);
 * 2. then its key pair in AWS, its own port 22 rule and its local key files,
 *    once every machine it set up over SSH moved and no other instance was
 *    launched with that key pair, stopped ones included.
 *
 * Before both, the instance is let read its own tags, so it takes another
 * computer's environment from them as a new machine does (the User,
 * 2026-12-18): the move installed what reads them.
 *
 * Part of the transition code: the release that deletes the transition
 * deletes this too.
 */
export class SshCleanup {
  private running: Promise<void> | undefined;
  private lastTriedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly aws: Pick<AwsModules, "ec2Access">,
    private readonly deps: Pick<AwsDependencies, "settings" | "logger" | "now" | "sshExec" | "privateKeyPathForKeyName" | "currentPublicIp" | "forgetSshKeys">
  ) {}

  /** Looks again; one that waits on something looks at most every quarter of
   *  an hour, unless a machine has just moved (`soon`). */
  cleanUp(soon = false): Promise<void> {
    if (this.running) return this.running;
    if (!soon && this.deps.now() - this.lastTriedAt < CLEANUP_RETRY_MS) return Promise.resolve();
    this.lastTriedAt = this.deps.now();
    this.running = this.cleanUpNow()
      .catch((error: unknown) => { this.deps.logger?.("aws-worker.ssh-cleanup.error", { message: error instanceof Error ? error.message : String(error) }); })
      .finally(() => { this.running = undefined; });
    return this.running;
  }

  private async cleanUpNow(): Promise<void> {
    const handle = await this.storedHandle();
    const legacy = handle?.joined ? handle.legacySsh : undefined;
    if (!handle || !legacy || (legacy.cleanedAt && legacy.tagsReadAt)) return;
    const credentials = await this.deps.settings.getAwsWorkerCredentials();
    if (!credentials) return;
    const client = this.aws.ec2Access.clientForRegion(credentials, handle.region);
    if (!legacy.tagsReadAt) await this.letItReadItsTags(client, handle);
    if (legacy.cleanedAt) return;
    if (!legacy.keyRemovedAt) {
      if (!await this.removeOwnKey(client, handle, legacy)) return;
      if (!await this.saveLegacy(handle.instanceId, { keyRemovedAt: this.isoNow() })) return;
    }
    const waitingOn = await this.dependents(client, handle, legacy.accessKeyName);
    if (waitingOn.length) {
      this.deps.logger?.("aws-worker.ssh-cleanup.waiting", { instanceId: handle.instanceId, waitingOn });
      return;
    }
    const deviceId = await this.deps.settings.getCloudRunsDeviceId();
    await client.revokeDeviceSshIngress?.(handle.securityGroupId, deviceId);
    await client.deleteKeyPair(legacy.accessKeyName);
    await this.deps.forgetSshKeys(legacy.accessKeyName, handle.instanceId);
    await this.saveLegacy(handle.instanceId, { cleanedAt: this.isoNow() });
    this.deps.logger?.("aws-worker.ssh-cleaned", { instanceId: handle.instanceId, keyName: legacy.accessKeyName });
  }

  /** Lets the instance read its tags. Keys made before that right are
   *  refused: the AWS page says to run the setup command again, which gives
   *  them the right, and the next look lets it then. Nothing else waits on it. */
  private async letItReadItsTags(client: Ec2Client, handle: AwsWorkerHandleInfo): Promise<void> {
    if (!client.allowInstanceTagsInMetadata) return;
    try {
      await client.allowInstanceTagsInMetadata(handle.instanceId);
      await this.saveLegacy(handle.instanceId, { tagsReadAt: this.isoNow(), tagsRefusedAt: undefined });
      this.deps.logger?.("aws-worker.reads-tags", { instanceId: handle.instanceId });
    } catch (error) {
      if (isAwsAuthorizationError(error)) {
        await this.saveLegacy(handle.instanceId, { tagsRefusedAt: this.isoNow() });
        this.deps.logger?.("aws-worker.reads-tags.refused", { instanceId: handle.instanceId, ...safeAwsErrorLogFields(error) });
        return;
      }
      this.deps.logger?.("aws-worker.reads-tags.error", { instanceId: handle.instanceId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** True once this computer's key no longer opens the instance. */
  private async removeOwnKey(client: Ec2Client, handle: AwsWorkerHandleInfo, legacy: AwsLegacySsh): Promise<boolean> {
    const privateKeyPath = this.deps.privateKeyPathForKeyName(legacy.accessKeyName);
    if (!await access(privateKeyPath).then(() => true, () => false)) {
      // Its private half is gone: the key opens nothing from here any more.
      this.deps.logger?.("aws-worker.ssh-key.lost", { instanceId: handle.instanceId });
      return true;
    }
    const body = (await readFile(`${privateKeyPath}.pub`, "utf8").catch(() => "")).trim().split(/\s+/)[1];
    if (!body || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
      this.deps.logger?.("aws-worker.ssh-key.unreadable", { instanceId: handle.instanceId });
      return false;
    }
    const info = await client.describeInstance(handle.instanceId);
    if (info?.state !== "running" || !info.publicIp) {
      this.deps.logger?.("aws-worker.ssh-key.waiting", { instanceId: handle.instanceId, reason: "not-running" });
      return false;
    }
    // Its own rule names the address it had when it last came over SSH.
    const deviceId = await this.deps.settings.getCloudRunsDeviceId();
    await client.replaceDeviceSshIngress?.(handle.securityGroupId, ipToCidr(await this.deps.currentPublicIp()), deviceId);
    const worker: CloudRunWorkerSettings = {
      host: info.publicIp, user: WORKER_SSH_USER, identityFile: privateKeyPath, hostKeyAlias: `accordagents-${handle.instanceId}`
    };
    try {
      await this.deps.sshExec(worker, ownKeyRemovalScript(body), 60_000);
      this.deps.logger?.("aws-worker.ssh-key.removed", { instanceId: handle.instanceId });
      return true;
    } catch (error) {
      const result = error instanceof CommandError ? error.result : undefined;
      if (result?.exitCode === WAITING_EXIT) {
        const environments = /^waiting=(.*)$/m.exec(result.stdout)?.[1]?.trim().split(/\s+/) ?? [];
        this.deps.logger?.("aws-worker.ssh-key.waiting", { instanceId: handle.instanceId, reason: "environments", environments });
        return false;
      }
      // Already taken off, by an earlier look whose save did not happen.
      if (/permission denied \(publickey/i.test(`${result?.stderr ?? ""}\n${error instanceof Error ? error.message : ""}`)) return true;
      throw error;
    }
  }

  /** What still depends on this computer's SSH key, its key pair and its
   *  port 22 rule: a machine it set up over SSH that has not moved, wherever
   *  it is, and another instance launched with the key pair. */
  private async dependents(client: Ec2Client, handle: AwsWorkerHandleInfo, keyName: string): Promise<string[]> {
    const [machines, installs] = await Promise.all([this.deps.settings.listMachines(), this.deps.settings.listMachineInstalls()]);
    const waiting: string[] = [];
    for (const record of installs) {
      if (!isAwsMachineAlias(record.target?.hostKeyAlias ?? "")) continue;
      const machine = machines.find((item) => item.id === record.machineId);
      if (!machine || record.transitionedAt || machineThroughServer(machine)) continue;
      waiting.push(`machine:${record.machineId}`);
    }
    const instances = await client.findWorkerInstances?.() ?? [];
    for (const instance of instances) {
      if (instance.instanceId !== handle.instanceId && instance.keyName === keyName) waiting.push(`instance:${instance.instanceId}`);
    }
    return waiting;
  }

  private async storedHandle(): Promise<AwsWorkerHandleInfo | undefined> {
    return (await this.deps.settings.getPublicSettings()).cloudRuns.awsHandle;
  }

  /** Saved over what is stored now, and only for the same moved instance. */
  private async saveLegacy(instanceId: string, patch: Partial<AwsLegacySsh>): Promise<boolean> {
    const stored = await this.storedHandle();
    if (!stored?.joined || stored.instanceId !== instanceId || !stored.legacySsh) return false;
    await this.deps.settings.saveAwsWorkerHandle({ ...stored, legacySsh: { ...stored.legacySsh, ...patch } });
    return true;
  }

  private isoNow(): string {
    return new Date(this.deps.now()).toISOString();
  }
}

/**
 * Takes this computer's key off the SSH user's authorized_keys, but only
 * while every service on the instance that runs the machine program has its
 * watchdog: an environment that has not moved still needs SSH to move, and a
 * user service cannot have a watchdog at all. Exits 3 with `waiting=<names>`
 * otherwise, and 4 when the instance's services cannot be read.
 */
export function ownKeyRemovalScript(publicKeyBody: string): string {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(publicKeyBody)) throw new Error("Not an SSH public key.");
  const listUnits = [
    "grep -l '/accordagents-machine\\.cjs' /etc/systemd/system/*.service 2>/dev/null",
    "for f in /home/*/.config/systemd/user/*.service /root/.config/systemd/user/*.service; do [ -f \"$f\" ] && grep -l '/accordagents-machine\\.cjs' \"$f\"; done",
    "true"
  ].join("; ");
  return [
    "set -u",
    `units=$(sudo -n sh -c ${shellQuotePosix(listUnits)}) || exit 4`,
    "[ -n \"$units\" ] || exit 4",
    "waiting=''",
    "for unit in $units; do",
    "  name=$(basename \"$unit\" .service)",
    "  case \"$unit\" in",
    `    /etc/systemd/system/*) sudo -n test -f "${MACHINE_WATCHDOG_CONFIG_DIR}/$name.env" && continue ;;`,
    "  esac",
    "  waiting=\"$waiting $name\"",
    "done",
    `if [ -n "$waiting" ]; then printf 'waiting=%s\\n' "$waiting"; exit ${WAITING_EXIT}; fi`,
    "f=\"$HOME/.ssh/authorized_keys\"",
    "[ -f \"$f\" ] || exit 0",
    "tmp=$(mktemp \"$f.XXXXXX\") || exit 5",
    `if awk -v body=${shellQuotePosix(publicKeyBody)} '{ for (i = 1; i <= NF; i++) if ($i == body) next; print }' "$f" > "$tmp" && chmod 600 "$tmp" && mv "$tmp" "$f"; then exit 0; fi`,
    "rm -f \"$tmp\"",
    "exit 5"
  ].join("\n");
}

/** This app's own SSH things for a key, as the app keeps them. */
export function forgetSshKeysWith(deleteKeyMaterial: (keyName: string) => Promise<void>, userDataPath: () => string): (keyName: string, instanceId: string) => Promise<void> {
  return async (keyName, instanceId) => {
    await deleteKeyMaterial(keyName);
    await forgetWorkerHostKey(awsWorkerKeyDir(userDataPath()), `accordagents-${instanceId}`);
  };
}
