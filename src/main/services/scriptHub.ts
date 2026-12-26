import type { MachineScriptMoveOperation, MachineScriptsOperation } from "../../shared/machineLink";
import { USER_COMPUTER_NAME } from "../../shared/memberSessionMove";
import {
  SCRIPT_DESKTOP_HOST_ID,
  machineScriptHostPhrase,
  type ScheduledScriptSummary,
  type ScriptRevisionContent,
  type ScriptRunRow
} from "../../shared/scripts";
import type { MachineScriptHost } from "./machineLink";
import { handleScriptsOperation, type ScriptService } from "./scripts";

/** What the hub needs from the machine link. */
export interface ScriptMachinesPort {
  scriptHosts(): MachineScriptHost[];
  scriptsRequest(machineId: string, operation: MachineScriptsOperation, timeoutMs?: number): Promise<unknown>;
}

/** A list is shown without waiting longer than this for a slow machine. */
const LIST_TIMEOUT_MS = 6000;

type ScriptControl = "runNow" | "delete" | "releaseHeld" | "discardHeld";

/** The desktop's one view of every scheduled script: its own, and those that
 *  live on its machines (asked over the link, so key values and commands go
 *  to the one machine that runs the script). */
export class ScriptHub {
  /** Last list each machine answered, shown while it is away. */
  private readonly machineCache = new Map<string, ScheduledScriptSummary[]>();
  /** At most one list request per machine at a time; later callers share it. */
  private readonly inflight = new Map<string, Promise<ScheduledScriptSummary[] | undefined>>();
  private moves?: { destinationOf(item: ScheduledScriptSummary): string | undefined };

  constructor(
    private readonly local: ScriptService,
    private readonly machines: () => ScriptMachinesPort | undefined,
    private readonly listTimeoutMs = LIST_TIMEOUT_MS
  ) {}

  /** A machine's record id, or undefined for this desktop. A machine's own
   *  `machine:` id never names a host here: requests name the record id. */
  private machineHost(hostId: string | undefined): string | undefined {
    if (!hostId || hostId === SCRIPT_DESKTOP_HOST_ID) return undefined;
    if (hostId.startsWith("machine:")) throw new Error("Name a machine by its id in Settings → Machines.");
    return hostId;
  }

  private stamp(host: Pick<MachineScriptHost, "machineId" | "name">, summary: ScheduledScriptSummary, reachable: boolean): ScheduledScriptSummary {
    return {
      ...summary,
      // A runtime of another version may leave a list out; the renderer reads them all.
      secretNames: Array.isArray(summary.secretNames) ? summary.secretNames : [],
      savedSecretNames: Array.isArray(summary.savedSecretNames) ? summary.savedSecretNames : [],
      heldMessageCount: typeof summary.heldMessageCount === "number" ? summary.heldMessageCount : 0,
      hostId: host.machineId,
      hostLabel: host.name,
      hostPhrase: machineScriptHostPhrase(host.name),
      hostReachable: reachable,
      ...(reachable ? {} : { running: false })
    };
  }

  /** Asks one machine for its list (sharing a request already on its way);
   *  undefined when it cannot answer now. */
  private fetchMachine(port: ScriptMachinesPort, host: MachineScriptHost): Promise<ScheduledScriptSummary[] | undefined> {
    const pending = this.inflight.get(host.machineId);
    if (pending) return pending;
    const request = (async () => {
      try {
        const listed = await port.scriptsRequest(host.machineId, { op: "list" }, this.listTimeoutMs);
        const stamped = (Array.isArray(listed) ? listed as ScheduledScriptSummary[] : []).map((item) => this.stamp(host, item, true));
        this.machineCache.set(host.machineId, stamped);
        return stamped;
      } catch {
        return undefined;
      } finally {
        this.inflight.delete(host.machineId);
      }
    })();
    this.inflight.set(host.machineId, request);
    return request;
  }

  /** Every script. Machines named in `refresh` (all of them when it is
   *  omitted) are asked afresh; the others show their last answer unless
   *  none is known yet. */
  async list(refresh?: string[]): Promise<ScheduledScriptSummary[]> {
    const own = await this.local.list();
    const remote = await Promise.all(this.machineHosts().map((host) => this.onHost(host, refresh)));
    return this.shown([...own, ...remote.flatMap(({ scripts }) => scripts)]);
  }

  /** Every script but those on one host, asked afresh, and the names of the
   *  machines that cannot be read now and never said what they have. */
  async elsewhere(except: string): Promise<{ scripts: ScheduledScriptSummary[]; unread: string[] }> {
    const own = except === SCRIPT_DESKTOP_HOST_ID ? [] : await this.local.list();
    const hosts = this.machineHosts().filter((host) => host.machineId !== except);
    const remote = await Promise.all(hosts.map((host) => this.onHost(host)));
    return {
      scripts: this.shown([...own, ...remote.flatMap(({ scripts }) => scripts)]),
      unread: hosts.filter((host, index) => remote[index]!.unread).map((host) => host.name)
    };
  }

  private machineHosts(): MachineScriptHost[] {
    return (this.machines()?.scriptHosts() ?? []).filter((host) => host.supported || this.machineCache.has(host.machineId));
  }

  /** One machine's scripts: as it says now, or as it last said. */
  private async onHost(host: MachineScriptHost, refresh?: string[]): Promise<{ scripts: ScheduledScriptSummary[]; unread?: true }> {
    const port = this.machines();
    const ask = host.connected && host.supported && (!refresh || refresh.includes(host.machineId) || !this.machineCache.has(host.machineId));
    const fresh = ask && port ? await this.fetchMachine(port, host) : undefined;
    if (fresh) return { scripts: fresh };
    const cached = this.machineCache.get(host.machineId);
    const reachable = host.connected && host.supported && !ask;
    return { scripts: (cached ?? []).map((item) => this.stamp(host, item, reachable)), ...(cached ? {} : { unread: true }) };
  }

  /** By name; a script on its way between two hosts once, where it leaves. */
  private shown(scripts: ScheduledScriptSummary[]): ScheduledScriptSummary[] {
    const leaving = new Set(scripts.filter((item) => item.moving === "out").map((item) => item.id));
    return scripts
      .filter((item) => item.moving !== "in" || !leaving.has(item.id))
      .map((item) => {
        const movesTo = this.moves?.destinationOf(item);
        return movesTo ? { ...item, movesTo } : item;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Who says where a script moves with its member (ScriptMoves). */
  setMoves(moves: { destinationOf(item: ScheduledScriptSummary): string | undefined }): void {
    this.moves = moves;
  }

  /** A host as a sentence names it. */
  hostPhrase(hostId: string): string {
    const machineId = this.machineHost(hostId);
    if (!machineId) return USER_COMPUTER_NAME;
    const name = this.machines()?.scriptHosts().find((item) => item.machineId === machineId)?.name;
    return name ? machineScriptHostPhrase(name) : "its machine";
  }

  /** One step of a move, on the host it is about. */
  move(hostId: string, operation: MachineScriptMoveOperation): Promise<unknown> {
    const machineId = this.machineHost(hostId);
    return machineId ? this.onMachine(machineId, operation) : handleScriptsOperation(this.local, operation);
  }

  /** One host's scripts as it has them now; throws when it cannot say. */
  async read(hostId: string): Promise<ScheduledScriptSummary[]> {
    const machineId = this.machineHost(hostId);
    if (!machineId) return this.local.list();
    const host = this.machines()?.scriptHosts().find((item) => item.machineId === machineId);
    if (!host) throw new Error("That machine is not set up on this computer.");
    return (await this.onMachine<ScheduledScriptSummary[]>(machineId, { op: "list" })).map((item) => this.stamp(host, item, true));
  }

  /** Whether a script can move to or from this host now: it is this
   *  computer, or a connected machine whose program hands them over. */
  canMove(hostId: string): boolean {
    const machineId = this.machineHost(hostId);
    if (!machineId) return true;
    const host = this.machines()?.scriptHosts().find((item) => item.machineId === machineId);
    return Boolean(host?.connected && host.movesSupported);
  }

  private async onMachine<T>(machineId: string, operation: MachineScriptsOperation): Promise<T> {
    const port = this.machines();
    if (!port) throw new Error("Machines are not available on this computer.");
    return await port.scriptsRequest(machineId, operation) as T;
  }

  private async summaryFrom(machineId: string, operation: MachineScriptsOperation): Promise<ScheduledScriptSummary> {
    const summary = await this.onMachine<ScheduledScriptSummary>(machineId, operation);
    const host = this.machines()?.scriptHosts().find((item) => item.machineId === machineId);
    return this.stamp({ machineId, name: host?.name ?? summary.hostLabel }, summary, true);
  }

  async revision(hostId: string | undefined, scriptId: string, revisionId?: string): Promise<ScriptRevisionContent> {
    const machineId = this.machineHost(hostId);
    if (machineId) return this.onMachine(machineId, { op: "revision", scriptId, ...(revisionId ? { revisionId } : {}) });
    return this.local.revisionContent(scriptId, revisionId);
  }

  async runs(hostId: string | undefined, scriptId: string): Promise<ScriptRunRow[]> {
    const machineId = this.machineHost(hostId);
    if (machineId) return this.onMachine(machineId, { op: "runs", scriptId });
    return this.local.runs(scriptId);
  }

  async setSecret(hostId: string | undefined, scriptId: string, name: string, value: string): Promise<ScheduledScriptSummary> {
    const machineId = this.machineHost(hostId);
    if (machineId) return this.summaryFrom(machineId, { op: "setSecret", scriptId, name, value });
    await this.local.setSecret(scriptId, name, value);
    return this.local.summary(scriptId);
  }

  async deleteSecret(hostId: string | undefined, scriptId: string, name: string): Promise<ScheduledScriptSummary> {
    const machineId = this.machineHost(hostId);
    if (machineId) return this.summaryFrom(machineId, { op: "deleteSecret", scriptId, name });
    await this.local.deleteSecret(scriptId, name);
    return this.local.summary(scriptId);
  }

  async setEnabled(hostId: string | undefined, scriptId: string, enabled: boolean): Promise<ScheduledScriptSummary> {
    const machineId = this.machineHost(hostId);
    if (machineId) return this.summaryFrom(machineId, { op: "setEnabled", scriptId, enabled });
    await this.local.setEnabled(scriptId, enabled);
    return this.local.summary(scriptId);
  }

  /** Run now, Delete, and the two held-message actions. */
  async control(hostId: string | undefined, op: ScriptControl, scriptId: string): Promise<void> {
    const machineId = this.machineHost(hostId);
    if (machineId) {
      await this.onMachine(machineId, { op, scriptId });
      return;
    }
    switch (op) {
      case "runNow": return this.local.runNow(scriptId);
      case "delete": return this.local.deleteScript(scriptId);
      case "releaseHeld": return this.local.releaseHeld(scriptId).then(() => undefined);
      case "discardHeld": return this.local.discardHeld(scriptId).then(() => undefined);
    }
  }
}
