import type { CloudCliKind } from "../../shared/types";
import type { MachineRecord } from "../../shared/machineLink";
import type { MachineInstallRecord, MachineMirrorBootstrapResult } from "../../shared/machineInstall";
import { isCloudCliKind, type CloudRunPreparationProgress, type CloudRunPreparationState, type PrepareCloudRunRequest, type PrepareCloudRunResult } from "../../shared/cloudRunPreparation";

interface Options {
  onProgress?(snapshot: CloudRunPreparationState): void;
  configuredInstanceId(): Promise<string | undefined>;
  listInstalls(): Promise<MachineInstallRecord[]>;
  bootstrapProject(machineId: string, localPath: string, signal?: AbortSignal, progress?: (message: string) => void): Promise<MachineMirrorBootstrapResult>;
  saveInstall(record: MachineInstallRecord): Promise<void>;
  /** The machine takes project copies through the server (its hello lists
   *  `project.copy`): it gets one whether or not this computer installed it. */
  copiesThroughServer?(machineId: string): boolean;
  /** Project copies of machines without an install record. */
  listCopies?(): Promise<Record<string, Record<string, string>>>;
  saveCopies?(machineId: string, projects: Record<string, string>): Promise<void>;
  /** The configured instance's machine, made ready for the provider through
   *  the server; undefined when no instance is set up. */
  joined(request: { provider: CloudCliKind; startStopped: boolean }, report: (snapshot: Omit<CloudRunPreparationProgress, "operationId">) => void): Promise<MachineRecord | undefined>;
}

type JoinedListener = (snapshot: Omit<CloudRunPreparationProgress, "operationId">) => void;

/** The preparation running now, and who hears its progress. */
interface JoinedPreparation {
  provider: CloudCliKind;
  done: Promise<MachineRecord | undefined>;
  listeners: Set<JoinedListener>;
  latest?: Omit<CloudRunPreparationProgress, "operationId">;
}

function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** The instance is not running and this preparation may not start it;
 *  `startable`: a member's turn could. */
export class InstanceNotRunningError extends Error {
  // Its name stays "Error": callers show the message as before.
  constructor(message: string, readonly startable: boolean) {
    super(message);
  }
}

/** The user's Cloud run selection prepares the existing instance's machine
 * through the User's server. This never provisions another server, moves a
 * participant or starts a provider turn. Selecting Cloud never starts a
 * stopped instance; a member's turn does (`startStopped`), as the User's
 * server does for a member already on it. */
export class CloudRunPreparationService {
  private projects?: Promise<Map<string, Record<string, string>>>;
  private projectTasks = new Map<string, Promise<void>>();
  private recordWrites: Promise<unknown> = Promise.resolve();
  private states = new Map<string, CloudRunPreparationState>();
  private active?: JoinedPreparation;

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
    try {
      const currentInstance = await this.options.configuredInstanceId();
      if (request.instanceId && request.instanceId !== currentInstance) {
        throw new Error("This machine belongs to a different AWS instance. Select Cloud run to use the instance currently shown in Settings.");
      }
    } catch (error) {
      this.publish(request, "error", { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    const joined = await this.prepareJoined(request, progress, Boolean(options.startStopped));
    if (joined) return joined;
    const message = "Set up your AWS instance in Settings → Machines → AWS instance, then select Cloud run again.";
    this.publish(request, "error", { message });
    throw new Error(message);
  }

  /** The configured instance's machine, made ready through the server. One
   *  preparation runs at a time, as over SSH: a caller for the same provider
   *  joins it and hears its progress, another provider waits for it and then
   *  checks its own sign-in. */
  private async prepareJoined(request: PrepareCloudRunRequest, progress: (snapshot: CloudRunPreparationProgress) => void,
    startStopped: boolean): Promise<PrepareCloudRunResult | undefined> {
    const say = (snapshot: Omit<CloudRunPreparationProgress, "operationId">): void => {
      this.publish(request, "preparing", snapshot);
      progress({ operationId: request.operationId, ...snapshot });
    };
    try {
      for (;;) {
        const active = this.active;
        if (active && active.provider !== request.provider) {
          say({ message: "Waiting for the other cloud setup to finish…" });
          await active.done.catch(() => undefined);
          continue;
        }
        const run = active ?? this.startJoined(request.provider, startStopped, say);
        if (active) {
          run.listeners.add(say);
          if (active.latest) say(active.latest);
        }
        try {
          const machine = await run.done;
          if (!machine) return undefined;
          this.publish(request, "ready", { message: "Cloud run is ready." }, machine);
          progress({ operationId: request.operationId, message: "Cloud run is ready." });
          return { machine };
        } catch (error) {
          // A turn that joined a selection's preparation, which stopped at
          // the stopped instance, starts the instance itself.
          if (active && startStopped && error instanceof InstanceNotRunningError && error.startable) continue;
          throw error;
        } finally {
          run.listeners.delete(say);
        }
      }
    } catch (error) {
      this.publish(request, "error", { message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  private startJoined(provider: CloudCliKind, startStopped: boolean, listener: JoinedListener): JoinedPreparation {
    const run: JoinedPreparation = { provider, listeners: new Set([listener]), done: Promise.resolve(undefined) };
    run.done = this.options.joined({ provider, startStopped }, (snapshot) => {
      run.latest = snapshot;
      for (const listener of run.listeners) listener(snapshot);
    }).finally(() => { if (this.active === run) this.active = undefined; });
    this.active = run;
    return run;
  }
}
