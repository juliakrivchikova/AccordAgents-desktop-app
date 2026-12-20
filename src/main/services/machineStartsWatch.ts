import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HubClient } from "./hubClient";
import type { MachineStartsResponse, MachineStartsView } from "../../shared/machineDiskKey";
import { machineCopyNotice, machineStartNotice } from "../../shared/machineStartTexts";

/** Read again this often, besides the server's live word about a change. */
const POLL_MS = 60_000;

/**
 * This computer's side of a virtual machine's start (agreement on disk
 * encryption, §7, §8; mockups v16 D1, D2, D9): reads the starts that wait
 * for the owner and the copies' events from her server, when it says live
 * that they changed and once a minute; tells her once per start with a
 * system notification, across restarts of the app; confirms and dismisses; and finishes a removal she
 * made from her phone (the server releases that machine's key no more).
 */
export class MachineStartsWatch {
  private current: MachineStartsView = { requests: [], events: [] };
  private readonly listeners = new Set<(view: MachineStartsView) => void>();
  private readonly told = new Set<string>();
  private readonly removing = new Set<string>();
  private timer?: NodeJS.Timeout;
  private reading?: Promise<void>;
  private again = false;
  private generation = 0;
  private toldRead?: Promise<void>;

  constructor(private readonly options: {
    client: () => HubClient | undefined;
    /** This computer's machines, with the device each joined the server as. */
    machines: () => Promise<Array<{ id: string; deviceId?: string; online?: boolean }>>;
    notify: (notice: { title: string; body: string }) => void;
    /** Takes the machine off this computer's machines and the roster. */
    finishRemoval: (machineId: string) => Promise<void>;
    log: (event: string, payload: Record<string, unknown>) => void;
    /** Where the starts and events already told are kept, so a restart of
     *  the app does not tell them again. */
    toldPath?: string;
    pollMs?: number;
  }) {}

  view(): MachineStartsView {
    return this.current;
  }

  onChanged(listener: (view: MachineStartsView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Another server (or the first): what the one before said is dropped. */
  serverChanged(): void {
    this.generation++;
    this.set({ requests: [], events: [] });
    clearInterval(this.timer);
    if (!this.options.client()) return;
    this.timer = setInterval(() => void this.refresh(), this.options.pollMs ?? POLL_MS);
    this.timer.unref();
    void this.refresh();
  }

  stop(): void {
    this.generation++;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Reads now; a read asked for while one runs runs once after it. */
  refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = (async () => {
      do {
        this.again = false;
        await this.read().catch((error: unknown) => this.options.log("machine-starts.read-error", { message: error instanceof Error ? error.message : String(error) }));
      } while (this.again);
    })().finally(() => { this.reading = undefined; });
    return this.reading;
  }

  async confirm(requestId: string, startHash: string): Promise<MachineStartsView> {
    await this.require().confirmMachineStart(requestId, startHash);
    await this.refresh();
    return this.current;
  }

  async dismiss(eventId: string): Promise<MachineStartsView> {
    await this.require().dismissMachineKeyEvent(eventId);
    await this.refresh();
    return this.current;
  }

  /** «Remove machine…» on a card: the server stops releasing its key at
   *  once, then the machine is removed here as from Settings. */
  async remove(deviceId: string): Promise<MachineStartsView> {
    const machineId = await this.machineIdOf(deviceId);
    // The server's live word about this removal does not start a second one meanwhile.
    this.removing.add(deviceId);
    try {
      try {
        await this.require().removeMachineByDevice(deviceId);
      } catch (error) {
        // Removed here anyway: the roster it publishes takes its key off the
        // server as a removal from Settings does.
        if (!machineId) throw error;
        this.options.log("machine-starts.remove-error", { deviceId, message: error instanceof Error ? error.message : String(error) });
      }
      if (machineId) await this.options.finishRemoval(machineId);
    } finally {
      this.removing.delete(deviceId);
    }
    await this.refresh();
    return this.current;
  }

  private async machineIdOf(deviceId: string): Promise<string | undefined> {
    return (await this.options.machines()).find((machine) => machine.deviceId === deviceId)?.id;
  }

  private require(): HubClient {
    const client = this.options.client();
    if (!client) throw new Error("This computer is not connected to the server.");
    return client;
  }

  private async read(): Promise<void> {
    const client = this.options.client();
    if (!client) return;
    const generation = this.generation;
    const answer: MachineStartsResponse = await client.machineStarts();
    await this.readTold();
    if (generation !== this.generation) return;
    const before = [...this.told].sort().join(",");
    for (const request of answer.requests) {
      if (this.told.has(request.requestId) || request.confirmedAt) continue;
      this.told.add(request.requestId);
      this.options.notify(machineStartNotice(request.machineName, request.addressChanged, "computer"));
    }
    for (const event of answer.events) {
      if (this.told.has(event.eventId)) continue;
      this.told.add(event.eventId);
      this.options.notify(machineCopyNotice(event.machineName));
    }
    // What the server no longer lists never comes back: it is forgotten.
    const listed = new Set([...answer.requests.map((request) => request.requestId), ...answer.events.map((event) => event.eventId)]);
    for (const id of this.told) if (!listed.has(id)) this.told.delete(id);
    if ([...this.told].sort().join(",") !== before) await this.writeTold();
    const machines = new Map((await this.options.machines()).flatMap((machine) => machine.deviceId ? [[machine.deviceId, machine] as const] : []));
    if (generation !== this.generation) return;
    for (const removal of answer.removals ?? []) {
      const machine = machines.get(removal.deviceId);
      if (machine) void this.finishRemoval(removal.deviceId, machine.id);
    }
    const withMachine = <T extends { deviceId: string }>(item: T) => {
      const machine = machines.get(item.deviceId);
      return machine ? { ...item, machineId: machine.id, online: machine.online === true } : item;
    };
    this.set({ requests: answer.requests.map(withMachine), events: answer.events.map(withMachine) });
  }

  private readTold(): Promise<void> {
    const file = this.options.toldPath;
    this.toldRead ??= !file ? Promise.resolve() : readFile(file, "utf8").then((text) => {
      const ids: unknown = JSON.parse(text);
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") this.told.add(id);
    }).catch(() => undefined);
    return this.toldRead;
  }

  private async writeTold(): Promise<void> {
    const file = this.options.toldPath;
    if (!file) return;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify([...this.told]), { mode: 0o600 })
      .catch((error: unknown) => this.options.log("machine-starts.told-error", { message: error instanceof Error ? error.message : String(error) }));
  }

  /** A removal made on her phone: the machine goes here too. */
  private async finishRemoval(deviceId: string, machineId: string): Promise<void> {
    if (this.removing.has(deviceId)) return;
    this.removing.add(deviceId);
    try {
      this.options.log("machine-starts.removal", { deviceId, machineId });
      await this.options.finishRemoval(machineId);
    } catch (error) {
      this.options.log("machine-starts.removal-error", { deviceId, message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.removing.delete(deviceId);
    }
  }

  private set(view: MachineStartsView): void {
    if (JSON.stringify(view) === JSON.stringify(this.current)) return;
    this.current = view;
    for (const listener of this.listeners) listener(view);
  }
}
