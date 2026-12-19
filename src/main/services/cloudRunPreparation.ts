import { createHash, randomUUID } from "node:crypto";
import type { AwsWorkerStatus, CloudCliKind, CloudRunWorkerSettings } from "../../shared/types";
import type { MachineRecord } from "../../shared/machineLink";
import type { MachineInstallRecord, MachineInstallRequest, MachineInstallResult, MachineInstallSnapshot, MachineMirrorBootstrapResult } from "../../shared/machineInstall";
import { MACHINE_RECOVERY_OPERATION_PREFIX } from "../../shared/machineInstall";
import { MACHINE_RECOVERY_AFTER_MS } from "./machineRecovery";
import { isCloudCliKind, type CloudRunPreparationProgress, type CloudRunPreparationState, type PrepareCloudRunRequest, type PrepareCloudRunResult } from "../../shared/cloudRunPreparation";

interface Options {
  onProgress?(snapshot: CloudRunPreparationState): void;
  configuredInstanceId(): Promise<string | undefined>;
  appVersion: string;
  environmentId(): Promise<string>;
  aws: {
    status(): Promise<AwsWorkerStatus>;
    ensureExistingWorkerForRun(instanceId: string, options?: { start?: boolean }): Promise<CloudRunWorkerSettings>;
  };
  listMachines(): Promise<MachineRecord[]>;
  listInstalls(): Promise<MachineInstallRecord[]>;
  createMachine(name: string, awsInstanceId: string): Promise<MachineRecord>;
  /** Throws, with what Settings says, when there is no server of the User's
   *  for a cloud machine to connect through: checked before AWS is touched. */
  requireServer?(): Promise<void>;
  install(request: MachineInstallRequest, progress: (snapshot: MachineInstallSnapshot) => void): Promise<MachineInstallResult>;
  /** CLIs a key among the members' variables signs in on the machine. */
  signedInByKey?(): Promise<CloudCliKind[]>;
  /** A setup or update already running on the machine (the automatic
   *  upgrade after a desktop update): waited for, so selecting a member does
   *  not fail on a lock held by a background action. */
  awaitActiveInstall?: (machineId: string) => Promise<void>;
  isConnected(machineId: string): boolean;
  /** This computer has its own way into the machine's room on the User's
   *  server and it is down: the machine's absence there is not known, only
   *  that this side cannot look. */
  roomLinkDown?(machineId: string): boolean;
  /** ROOM_LINK_WAIT_MS unless given (tests). */
  roomLinkWaitMs?: number;
  /** Resolves true on the machine's next hello, false after `timeoutMs`:
   *  how a machine started for a turn is waited for while it boots. */
  waitForConnected(machineId: string, timeoutMs: number): Promise<boolean>;
  /** When the instance last started, while it runs (0: AWS does not say). */
  instanceRunningSince(): Promise<number | undefined>;
  bootstrapProject(machineId: string, localPath: string, signal?: AbortSignal, progress?: (message: string) => void): Promise<MachineMirrorBootstrapResult>;
  saveInstall(record: MachineInstallRecord): Promise<void>;
  /** The machine takes project copies through the server (its hello lists
   *  `project.copy`): it gets one whether or not this computer installed it. */
  copiesThroughServer?(machineId: string): boolean;
  /** Project copies of machines without an install record. */
  listCopies?(): Promise<Record<string, Record<string, string>>>;
  saveCopies?(machineId: string, projects: Record<string, string>): Promise<void>;
  prepareMachine(worker: CloudRunWorkerSettings, record: MachineInstallRecord): Promise<void>;
  prepareProvider(worker: CloudRunWorkerSettings, provider: PrepareCloudRunRequest["provider"], record: MachineInstallRecord,
    progress: (snapshot: Omit<CloudRunPreparationProgress, "operationId">) => void): Promise<void>;
  /** The configured instance joined the User's server by itself: its
   *  machine, made ready for the provider through the server; undefined for
   *  an instance reached over SSH. */
  joined?(request: { provider: CloudCliKind; startStopped: boolean }, report: (snapshot: Omit<CloudRunPreparationProgress, "operationId">) => void): Promise<MachineRecord | undefined>;
}

interface PreparedMachine {
  identity: string;
  instanceId: string;
  machine: MachineRecord;
  worker: CloudRunWorkerSettings;
  record: MachineInstallRecord;
  providers: Set<PrepareCloudRunRequest["provider"]>;
  retryProviders: Set<PrepareCloudRunRequest["provider"]>;
}

function preparationIdentity(machine: MachineRecord, record: MachineInstallRecord): string {
  return JSON.stringify([machine.id, machine.awsInstanceId, machine.deviceId, machine.lastHello?.instanceId,
    machine.lastHello?.instanceStartedAt, machine.lastHello?.instanceSequence, machine.lastHello?.appVersion,
    record.installRoot, record.userDataDir, record.profileHome, record.serviceName, record.serviceScope,
    record.target.host, record.target.port, record.target.user, record.target.identityFile, record.target.hostKeyAlias]);
}

function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** AWS states a turn may start the instance from (or wait for, while it is
 *  already starting). */
const STARTABLE_STATES = new Set<AwsWorkerStatus["state"]>(["stopped", "stopping", "pending"]);
/** How long a machine started for a turn is given to boot and greet before
 *  its program is treated as down (and set up again, as on a running one). */
export const STARTED_MACHINE_GREETING_WAIT_MS = 3 * 60_000;
/** How long a turn waits for this computer's link to its machine's room to
 *  come back (it rejoins within a minute or so) before it gives up, without
 *  touching the machine. */
export const ROOM_LINK_WAIT_MS = 3 * 60_000;
/** Back in the room, a machine that is there is seen at once: this long for
 *  it to be seen before it counts as absent. */
const ROOM_PRESENCE_GRACE_MS = 10_000;
const ROOM_LINK_POLL_MS = 2_000;

/** The instance is not running and this preparation may not start it;
 *  `startable`: a member's turn could. */
export class InstanceNotRunningError extends Error {
  // Its name stays "Error": callers show the message as before.
  constructor(message: string, readonly startable: boolean) {
    super(message);
  }
}

export function cloudEnvironmentDirectory(environmentId: string): string {
  if (!environmentId.trim()) throw new Error("This desktop has no environment identity.");
  return `accordagents-${createHash("sha256").update(environmentId).digest("hex").slice(0, 24)}`;
}

/** The user's Cloud run selection prepares the existing instance. This never
 * provisions another server, moves a participant or starts a provider turn.
 * Selecting Cloud never starts a stopped instance; a member's turn does
 * (`startStopped`), as the User's server does for a member already on it. */
export class CloudRunPreparationService {
  private active?: Promise<PrepareCloudRunResult>;
  private activeProvider?: PrepareCloudRunRequest["provider"];
  private activeInstance?: string;
  private listeners = new Set<(message: Omit<CloudRunPreparationProgress, "operationId">) => void>();
  private latest?: Omit<CloudRunPreparationProgress, "operationId">;
  private projects?: Promise<Map<string, Record<string, string>>>;
  private projectTasks = new Map<string, Promise<void>>();
  private recordWrites: Promise<unknown> = Promise.resolve();
  private states = new Map<string, CloudRunPreparationState>();
  private prepared?: PreparedMachine;

  constructor(private readonly options: Options) {}

  private key(request: Pick<PrepareCloudRunRequest, "provider" | "instanceId">): string {
    return `${request.provider}:${request.instanceId ?? "configured"}`;
  }

  snapshot(request: Pick<PrepareCloudRunRequest, "provider" | "instanceId">): CloudRunPreparationState | undefined {
    return this.states.get(this.key(request));
  }

  private publish(request: PrepareCloudRunRequest, phase: CloudRunPreparationState["phase"],
    snapshot: Omit<CloudRunPreparationProgress, "operationId">, machine?: MachineRecord): void {
    const state: CloudRunPreparationState = { ...snapshot, operationId: request.operationId,
      provider: request.provider, instanceId: request.instanceId, phase, ...(machine ? { machine } : {}) };
    this.states.set(this.key(request), state);
    this.options.onProgress?.(state);
  }

  private projectIndex(): Promise<Map<string, Record<string, string>>> {
    if (!this.projects) {
      const copies: Promise<Record<string, Record<string, string>>> = this.options.listCopies?.() ?? Promise.resolve({});
      const projects = Promise.all([this.options.listInstalls(), copies]).then(([records, joined]) => new Map<string, Record<string, string>>([
        ...Object.entries(joined),
        ...records.map((record): [string, Record<string, string>] => [record.machineId, record.projects ?? {}])
      ]));
      this.projects = projects;
      void projects.catch(() => { this.projects = undefined; });
      return projects;
    }
    return this.projects;
  }

  /** Where this desktop's projects are on a machine, however they got there. */
  async machineProjects(machineId: string): Promise<Record<string, string>> {
    return { ...(await this.projectIndex()).get(machineId) };
  }

  async repositoryPaths(sourcePath: string): Promise<Record<string, string>> {
    return Object.fromEntries([...(await this.projectIndex())].flatMap(([id, paths]) =>
      typeof paths[sourcePath] === "string" ? [[id, paths[sourcePath]]] : []));
  }

  /** Bootstrap once, outside the chat mutation lock. Existing projects and
   * participant-created worktrees are reused without another copy. */
  async prepareProject(machineId: string, localPath: string, signal?: AbortSignal, progress?: (message: string) => void,
    options: { checkCopy?: boolean } = {}): Promise<void> {
    signal?.throwIfAborted();
    progress?.("Preparing the project on your cloud machine…");
    let started = false;
    const task = this.inProjectQueue(machineId, async () => {
      started = true;
      signal?.throwIfAborted();
      const index = await this.projectIndex();
      signal?.throwIfAborted();
      // `checkCopy` (adding a project in Settings) asks the machine itself
      // whether the copy is there, so a recorded copy that went is made again.
      if (!options.checkCopy && index.get(machineId)?.[localPath]) return;
      const records = await this.options.listInstalls();
      const record = records.find(item => item.machineId === machineId);
      if (!record && !this.options.copiesThroughServer?.(machineId)) {
        if (options.checkCopy) throw new Error("This machine was not set up from this computer.");
        return; // Manually enrolled machines keep their own path.
      }
      signal?.throwIfAborted();
      const result = await this.options.bootstrapProject(machineId, localPath, signal, progress);
      signal?.throwIfAborted();
      // A dirty checkout is already the machine's working copy. Keep every
      // change and worktree, and run there; never copy over it to make it clean.
      if (!["clean", "dirty", "directory"].includes(result.inspection.state) || !result.inspection.path.startsWith("/")) {
        throw new Error(result.message || "The cloud project could not be prepared.");
      }
      await this.withRecordLock(async () => {
        const current = (await this.options.listInstalls()).find(item => item.machineId === machineId);
        if (!current && record) throw new Error("The machine was removed during project setup.");
        if (!current) {
          const copies = (await this.options.listCopies?.())?.[machineId] ?? {};
          const projects = { ...copies, [localPath]: result.inspection.path };
          signal?.throwIfAborted();
          await this.options.saveCopies?.(machineId, projects);
          index.set(machineId, projects);
          return;
        }
        const projects = { ...current.projects, [localPath]: result.inspection.path };
        signal?.throwIfAborted();
        await this.options.saveInstall({ ...current, projects });
        index.set(machineId, projects);
      });
    });
    // Cancelling a queued caller must not abort another chat's copy, release
    // its queue reservation early, or make the caller wait for that copy.
    let abortQueued: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abortQueued = () => { if (!started) reject(signal?.reason); };
      signal?.addEventListener("abort", abortQueued, { once: true });
    });
    try { await Promise.race([task, cancelled]); }
    finally { if (abortQueued) signal?.removeEventListener("abort", abortQueued); }
  }

  /**
   * Forgets the project copies the User deleted on the instance (Settings →
   * AWS), so the next turn in such a project copies it again, as the first
   * time, instead of starting in a folder that is gone. Returns what was
   * forgotten.
   */
  forgetRemovedCopies(removedPaths: string[]): Promise<Array<{ machineId: string; localPath: string }>> {
    const roots = removedPaths.map(withoutTrailingSlash).filter((root) => root.startsWith("/") && root !== "/");
    if (!roots.length) return Promise.resolve([]);
    // Every record on this computer is checked: a copy recorded for another
    // machine at the same path is only looked at again on its next turn.
    return this.forgetCopies((_machineId, _localPath, remotePath) => {
      const path = withoutTrailingSlash(remotePath);
      return roots.some((root) => path === root || path.startsWith(`${root}/`));
    });
  }

  /** Forgets one machine's copy of a project that turned out to be missing
   *  there, so the next turn in it copies it again. */
  async forgetProject(machineId: string, localPath: string): Promise<boolean> {
    return (await this.forgetCopies((id, path) => id === machineId && path === localPath)).length > 0;
  }

  /** Drops the recorded copies `gone` names. Only the record's read and
   *  write are serialized (with a copy's save): a copy still running for
   *  another project does not hold it up. */
  forgetCopies(gone: (machineId: string, localPath: string, remotePath: string) => boolean): Promise<Array<{ machineId: string; localPath: string }>> {
    return this.withRecordLock(async () => {
      const forgotten: Array<{ machineId: string; localPath: string }> = [];
      const split = (machineId: string, projects: Record<string, string> | undefined): { kept: Record<string, string>; dropped: string[] } => {
        const kept: Record<string, string> = {};
        const dropped: string[] = [];
        for (const [localPath, remotePath] of Object.entries(projects ?? {})) {
          if (typeof remotePath === "string" && gone(machineId, localPath, remotePath)) dropped.push(localPath);
          else kept[localPath] = remotePath;
        }
        return { kept, dropped };
      };
      for (const record of await this.options.listInstalls()) {
        const { kept, dropped } = split(record.machineId, record.projects);
        if (!dropped.length) continue;
        await this.options.saveInstall({ ...record, projects: kept });
        (await this.projectIndex()).set(record.machineId, kept);
        forgotten.push(...dropped.map((localPath) => ({ machineId: record.machineId, localPath })));
      }
      for (const [machineId, projects] of Object.entries(await this.options.listCopies?.() ?? {})) {
        const { kept, dropped } = split(machineId, projects);
        if (!dropped.length) continue;
        await this.options.saveCopies?.(machineId, kept);
        (await this.projectIndex()).set(machineId, kept);
        forgotten.push(...dropped.map((localPath) => ({ machineId, localPath })));
      }
      return forgotten;
    });
  }

  /** Install records' projects are read, changed and saved one at a time. */
  private withRecordLock<T>(work: () => Promise<T>): Promise<T> {
    const next = this.recordWrites.then(work, work);
    this.recordWrites = next.catch(() => undefined);
    return next;
  }

  /** Runs after every project task already queued for the machine. */
  private inProjectQueue(machineId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.projectTasks.get(machineId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(work);
    this.projectTasks.set(machineId, task);
    const forget = (): void => { if (this.projectTasks.get(machineId) === task) this.projectTasks.delete(machineId); };
    void task.then(forget, forget);
    return task;
  }

  /** `startStopped`: a member's turn asks for the machine, so a stopped
   *  instance is started and waited for; selecting Cloud leaves it as it is. */
  async prepare(request: PrepareCloudRunRequest, progress: (snapshot: CloudRunPreparationProgress) => void,
    options: { startStopped?: boolean } = {}): Promise<PrepareCloudRunResult> {
    if (typeof request?.operationId !== "string" || !request.operationId.trim() || !isCloudCliKind(request.provider)) {
      throw new Error("Choose a supported provider before preparing Cloud run.");
    }
    request = { ...request };
    const joined = await this.prepareJoined(request, progress, Boolean(options.startStopped));
    if (joined) return joined;
    let currentInstance: string | undefined;
    let prepared: PreparedMachine | undefined;
    try {
      currentInstance = await this.options.configuredInstanceId();
      if (request.instanceId && request.instanceId !== currentInstance) {
        throw new Error("This machine belongs to a different AWS instance. Select Cloud run to use the instance currently shown in Settings.");
      }
      prepared = await this.reusableMachine(currentInstance);
    }
    catch (error) {
      this.publish(request, "error", { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    if (prepared?.providers.has(request.provider)) {
      this.publish(request, "ready", { message: "Cloud run is ready." }, prepared.machine);
      progress({ operationId: request.operationId, message: "Cloud run is ready." });
      return { machine: prepared.machine };
    }
    // A second provider waits for the same machine, then checks its own login.
    if (this.active && (this.activeProvider !== request.provider || this.activeInstance !== currentInstance)) {
      const waiting = { message: "Waiting for the other cloud setup to finish…" };
      this.publish(request, "preparing", waiting);
      progress({ ...waiting, operationId: request.operationId });
      await this.active.catch(() => undefined);
      return this.prepare(request, progress, options);
    }
    const listener = (snapshot: Omit<CloudRunPreparationProgress, "operationId">): void => {
      this.publish(request, "preparing", snapshot);
      progress({ ...snapshot, operationId: request.operationId });
    };
    this.listeners.add(listener);
    if (this.latest) listener(this.latest);
    if (!this.active) {
      this.activeProvider = request.provider;
      this.activeInstance = currentInstance;
      this.active = this.run(request.provider, currentInstance, { startStopped: options.startStopped }).catch(error => {
        // Refresh access when retrying the failed provider, without making
        // another member repeat a preparation that already succeeded.
        if (this.prepared && this.prepared.instanceId === currentInstance) this.prepared.retryProviders.add(request.provider);
        throw error;
      }).finally(() => this.clearActive());
    }
    try {
      const result = await this.active;
      this.publish(request, "ready", { message: "Cloud run is ready." }, result.machine);
      return result;
    } catch (error) {
      // A turn that joined a selection's preparation, which stopped at the
      // stopped instance, starts the instance itself.
      if (options.startStopped && error instanceof InstanceNotRunningError && error.startable) {
        this.listeners.delete(listener);
        return this.prepare(request, progress, options);
      }
      this.publish(request, "error", { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    finally { this.listeners.delete(listener); }
  }

  /** A Cloud run member on an instance that joined the server by itself:
   *  nothing goes over SSH; undefined for one that did not. */
  private async prepareJoined(request: PrepareCloudRunRequest, progress: (snapshot: CloudRunPreparationProgress) => void,
    startStopped: boolean): Promise<PrepareCloudRunResult | undefined> {
    if (!this.options.joined) return undefined;
    const say = (snapshot: Omit<CloudRunPreparationProgress, "operationId">): void => {
      this.publish(request, "preparing", snapshot);
      progress({ operationId: request.operationId, ...snapshot });
    };
    try {
      const machine = await this.options.joined({ provider: request.provider, startStopped }, say);
      if (!machine) return undefined;
      this.publish(request, "ready", { message: "Cloud run is ready." }, machine);
      progress({ operationId: request.operationId, message: "Cloud run is ready." });
      return { machine };
    } catch (error) {
      this.publish(request, "error", { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  /** The instance started so recently that its program may still be
   *  coming up (as the automatic recovery counts it). */
  private async startedRecently(): Promise<boolean> {
    const since = await this.options.instanceRunningSince().catch(() => undefined);
    return since !== undefined && since > 0 && Date.now() - since < MACHINE_RECOVERY_AFTER_MS;
  }

  private clearActive(): void {
    this.active = undefined;
    this.activeProvider = undefined;
    this.activeInstance = undefined;
    this.latest = undefined;
  }

  private report(snapshot: Omit<CloudRunPreparationProgress, "operationId">): void {
    this.latest = snapshot;
    for (const listener of this.listeners) listener(snapshot);
  }

  /** Until the machine is seen, or this computer is back in its room and
   *  has looked, or ROOM_LINK_WAIT_MS passed. */
  private async waitForRoomLink(machineId: string): Promise<void> {
    const deadline = Date.now() + (this.options.roomLinkWaitMs ?? ROOM_LINK_WAIT_MS);
    while (Date.now() < deadline && !this.options.isConnected(machineId)) {
      if (!this.options.roomLinkDown?.(machineId)) {
        await this.options.waitForConnected(machineId, ROOM_PRESENCE_GRACE_MS);
        return;
      }
      await this.options.waitForConnected(machineId, Math.max(1, Math.min(ROOM_LINK_POLL_MS, deadline - Date.now())));
    }
  }

  private async reusableMachine(instanceId?: string): Promise<PreparedMachine | undefined> {
    const prepared = this.prepared;
    if (!prepared || prepared.instanceId !== instanceId || !this.options.isConnected(prepared.machine.id)) return;
    const [machines, installs] = await Promise.all([this.options.listMachines(), this.options.listInstalls()]);
    const machine = machines.find(item => item.id === prepared.machine.id);
    const record = installs.find(item => item.machineId === prepared.machine.id);
    if (!machine || !record || !this.options.isConnected(machine.id) || machine.lastHello?.appVersion !== this.options.appVersion
      || preparationIdentity(machine, record) !== prepared.identity) return;
    return { ...prepared, machine, record };
  }

  private remember(instanceId: string, machine: MachineRecord, record: MachineInstallRecord,
    worker: CloudRunWorkerSettings): PreparedMachine {
    const identity = preparationIdentity(machine, record);
    const providers = new Set(this.prepared?.identity === identity ? this.prepared.providers : undefined);
    return this.prepared = { instanceId, machine, record, worker, identity, providers, retryProviders: new Set() };
  }

  /**
   * Sets the program on the instance's cloud machine up again, without
   * preparing any provider: what the app does by itself when that program is
   * not running, and what Settings → Machines → AWS instance offers when it is not set up or
   * could not take its automatic-stop key. A machine that is
   * connected and current is left running; a setup already under way is
   * waited for, not raced. `machineId`: the machine to set up, when the
   * caller knows which. `agentsChecked`: the caller has just asked the
   * machine itself over SSH that no agent runs, so what its program last
   * reported (stale once it is down) does not hold the setup back while it
   * stays away; a program that is back by the time the setup starts is left
   * to the automatic update, and one back before the drain is not stopped.
   * `automatic`: the app's own recovery, which never starts, grows or holds
   * the instance to its configured size.
   */
  async prepareRuntime(options: { agentsChecked?: boolean; machineId?: string; automatic?: boolean;
    /** Each step of the setup, as it is reached. */
    progress?: (message: string) => void; } = {}): Promise<void> {
    while (this.active) await this.active.catch(() => undefined);
    const listener = options.progress ? (snapshot: Omit<CloudRunPreparationProgress, "operationId">): void => {
      try { options.progress?.(snapshot.message); } catch { /* A watcher never stops the setup. */ }
    } : undefined;
    if (listener) this.listeners.add(listener);
    // Claimed before anything is awaited, so a second caller waits for this one.
    this.active = (async () => {
      const currentInstance = await this.options.configuredInstanceId();
      this.activeInstance = currentInstance;
      return this.run(undefined, currentInstance, { agentsChecked: options.agentsChecked, machineId: options.machineId,
        ...(options.automatic ? { start: false } : {}) });
    })().finally(() => this.clearActive());
    try { await this.active; }
    finally { if (listener) this.listeners.delete(listener); }
  }

  private async run(provider: PrepareCloudRunRequest["provider"] | undefined, expectedInstanceId?: string,
    runtime: { agentsChecked?: boolean; machineId?: string; start?: boolean; startStopped?: boolean } = {}): Promise<PrepareCloudRunResult> {
    const prepared = await this.reusableMachine(expectedInstanceId);
    if (prepared && !provider && (!runtime.machineId || prepared.machine.id === runtime.machineId)) return { machine: prepared.machine };
    if (prepared && provider && !prepared.retryProviders.has(provider)) {
      if (!prepared.providers.has(provider)) {
        await this.options.prepareProvider(prepared.worker, provider, prepared.record, snapshot => this.report(snapshot));
        prepared.providers.add(provider);
      }
      return { machine: prepared.machine };
    }
    await this.options.requireServer?.();
    this.report({ message: "Checking your AWS instance…" });
    const status = await this.options.aws.status();
    // A turn starts a stopped instance (or waits for one already starting).
    const startable = STARTABLE_STATES.has(status.state);
    const starting = Boolean(runtime.startStopped && startable);
    if (!status.handle || !status.configured || (status.state !== "running" && !starting)) {
      const message = status.message || (!status.configured ? status.notices?.join(" ") : undefined) || "Start your AWS instance in Settings → Machines, then select Cloud run again.";
      throw new InstanceNotRunningError(message, Boolean(status.handle && status.configured && startable));
    }
    const instanceId = status.handle.instanceId;
    if (expectedInstanceId && instanceId !== expectedInstanceId) {
      throw new Error("This machine belongs to a different AWS instance. Select Cloud run to use the instance currently shown in Settings.");
    }
    const machines = await this.options.listMachines();
    const installs = await this.options.listInstalls();
    const installed = installs.find(item => item.target.hostKeyAlias === `accordagents-${instanceId}`);
    let machine = (runtime.machineId ? machines.find(item => item.id === runtime.machineId) : undefined)
      ?? machines.find(item => item.awsInstanceId === instanceId)
      ?? machines.find(item => item.id === installed?.machineId);
    if (machine && this.options.awaitActiveInstall) {
      await this.options.awaitActiveInstall(machine.id);
      const refreshed = (await this.options.listMachines()).find(item => item.id === machine?.id);
      if (refreshed) machine = refreshed;
    }
    // The machine said its program was down, and it is back: nothing to set
    // up here, and a version behind waits for the automatic update, which
    // waits for the machine to be idle.
    if (runtime.agentsChecked && machine && this.options.isConnected(machine.id)) return { machine };
    this.report({ message: starting ? "Starting your AWS instance…" : "Connecting to your AWS instance…" });
    const worker = await this.options.aws.ensureExistingWorkerForRun(instanceId, runtime.start === false ? { start: false } : {});
    if (!worker.host) throw new Error("AWS did not return an address for this instance.");
    const existing = installs.find(item => item.machineId === machine?.id);
    // A machine started just now (by this turn, from Settings, or by the
    // User's server) greets once it has booted: a turn waits for it, so its
    // program is not taken for down and set up again.
    let booted = false;
    if (runtime.startStopped && machine && existing?.installRoot && !this.options.isConnected(machine.id)
      && (starting || await this.startedRecently())) {
      this.report({ message: "Waiting for your cloud machine to connect…" });
      await this.options.waitForConnected(machine.id, STARTED_MACHINE_GREETING_WAIT_MS);
      booted = true;
      // Its greeting can start the automatic update: that one goes first.
      await this.options.awaitActiveInstall?.(machine.id);
      const greeted = (await this.options.listMachines()).find(item => item.id === machine?.id);
      if (greeted) machine = greeted;
    }
    // This computer cannot see into the machine's room (its own link is down:
    // the server, the network, or the link itself): the machine missing there
    // says nothing of its program, which is not set up again and restarted
    // for it. The turn waits for the link to come back; a machine booted
    // just now was waited for already, which the link would have ended.
    if (machine && existing?.installRoot && !this.options.isConnected(machine.id) && this.options.roomLinkDown?.(machine.id)) {
      this.report({ message: "Waiting for your cloud machine to connect…" });
      if (!booted) await this.waitForRoomLink(machine.id);
      const seen = (await this.options.listMachines()).find(item => item.id === machine?.id);
      if (seen) machine = seen;
      if (!this.options.isConnected(machine.id) && this.options.roomLinkDown?.(machine.id)) {
        throw new Error("This computer cannot reach your cloud machine through your server right now, so nothing on the machine was changed. Try again in a minute.");
      }
    }
    if (machine && existing?.installRoot && this.options.isConnected(machine.id) && machine.lastHello?.appVersion === this.options.appVersion) {
      // Selecting another member must never drain an already running machine.
      await this.options.prepareMachine(worker, existing);
      if (provider) await this.options.prepareProvider(worker, provider, existing, snapshot => this.report(snapshot));
      const remembered = this.remember(instanceId, machine, existing, worker);
      if (provider) remembered.providers.add(provider);
      this.report({ message: "Cloud run is ready." });
      return { machine };
    }
    // A program that crashed mid-turn keeps reporting that turn: that may
    // not keep it down once the machine itself said nothing runs (a turn
    // asked meanwhile waits on the User's server). A program that came back
    // meanwhile reports afresh, and that report counts again. A machine that
    // has just booted runs nothing, whatever it reported before it stopped.
    const checked = (runtime.agentsChecked || booted) && !(machine && this.options.isConnected(machine.id));
    if (!checked && machine?.lastHello?.activeRunIds?.length) {
      throw new Error("The cloud runtime needs an update. Finish its current runs, then select Cloud run again.");
    }
    machine ??= await this.options.createMachine("Cloud run", instanceId);
    // The AWS instance is shared, its enrollment, data and CLI home are not.
    // Keep legacy paths on the desktop that already owns them so its provider
    // sessions and participant-created worktrees are never moved or discarded.
    const environmentId = await this.options.environmentId();
    const directory = cloudEnvironmentDirectory(environmentId);
    const established = existing?.installRoot ? existing : undefined;
    const result = await this.options.install({
      // A setup that trusted the SSH check is marked, so the drain refuses a
      // program that came back while the new release was being staged.
      machineId: machine.id, operationId: `${runtime.agentsChecked || booted ? MACHINE_RECOVERY_OPERATION_PREFIX : ""}${randomUUID()}`, requiredProvider: provider,
      ...(provider ? { signedInByKey: await this.options.signedInByKey?.() } : {}),
      installRoot: established?.installRoot || `~/${directory}`,
      userDataDir: established?.userDataDir || undefined,
      serviceName: established?.serviceName || undefined,
      isolatedProfile: established ? established.isolatedProfile ?? Boolean(established.profileHome) : true,
      target: { host: worker.host, user: worker.user, port: worker.port, identityFile: worker.identityFile, hostKeyAlias: worker.hostKeyAlias }
    }, snapshot => this.report({ message: snapshot.error || snapshot.message, authUrl: snapshot.authUrl, authCode: snapshot.authCode,
      authProvider: snapshot.authProvider, authRequestId: snapshot.authRequestId }));
    if (result.snapshot.phase !== "ready") {
      throw new Error(result.snapshot.error || result.snapshot.message || "Cloud setup did not finish. Select Cloud run to retry.");
    }
    this.report({ message: "Cloud run is ready." });
    const restored = (await this.options.listMachines()).find(item => item.id === result.record.machineId);
    if (!restored) throw new Error("The cloud machine was removed during setup. Select Cloud run again.");
    const remembered = this.remember(instanceId, restored, result.record, worker);
    if (provider) remembered.providers.add(provider);
    return { machine: restored };
  }
}
