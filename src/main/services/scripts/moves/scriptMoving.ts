import type { ScriptMoveOutResult } from "../../../../shared/machineLink";
import type { ScriptRecord } from "../../scriptStore";
import { iso } from "../scriptText";
import type { ScriptModules } from "../modules";
import type { ScriptDependencies } from "../dependencies";
import { MOVE_PART_BYTES, packScript, readStateFiles, unpackScript, writeStateFiles } from "./movePackage";

/** This host's side of a scheduled task moving to another computer with the
 *  member that created it. The desktop asks for each step (scriptMoves.ts).
 *  From the first step to the last the task runs on neither: at the source
 *  its record says it moves out, at the destination that it came in and is
 *  not started yet. */
export class ScriptMoving {
  /** A task handed over in parts, packed once per move. */
  private readonly outgoing = new Map<string, { moveId: string; bytes: Buffer }>();
  private readonly incoming = new Map<string, { moveId: string; parts: Map<number, Buffer> }>();

  constructor(
    private readonly scripts: Pick<ScriptModules, "heldMessages" | "scheduler" | "scriptHost" | "scriptRecords" | "scriptRuns">,
    private readonly deps: Pick<ScriptDependencies, "now" | "options">
  ) {}

  /** Source: the task starts no more here, and its next part is handed over
   *  once its last run is over. */
  async out(scriptId: string, moveId: string, part: number): Promise<ScriptMoveOutResult> {
    let packed = this.outgoing.get(scriptId);
    if (part === 0 || packed?.moveId !== moveId) {
      if (part !== 0) throw new Error("The move started over.");
      const record = await this.mark(scriptId, { id: moveId, way: "out" });
      if (!record) return { state: "gone" };
      if (this.scripts.scriptRuns.isBusy(scriptId)) return { state: "running" };
      packed = { moveId, bytes: await this.scripts.heldMessages.whileQuiet(scriptId, () => this.pack(record)) };
      this.outgoing.set(scriptId, packed);
    }
    const parts = Math.max(1, Math.ceil(packed.bytes.length / MOVE_PART_BYTES));
    const slice = packed.bytes.subarray(part * MOVE_PART_BYTES, (part + 1) * MOVE_PART_BYTES);
    if (part === parts - 1) this.outgoing.delete(scriptId);
    return { state: "part", part, parts, dataBase64: slice.toString("base64") };
  }

  private async pack(record: ScriptRecord): Promise<Buffer> {
    const { secrets, store } = this.deps.options;
    const { id } = record;
    const names = await secrets.savedNames(id);
    return packScript({
      version: 1, record,
      files: await store.readInstalledFiles(id),
      ...await readStateFiles(store.stateDir(id)),
      runtime: await store.readRuntime(id),
      rate: await store.readRate(id),
      runs: await store.readRuns(id),
      held: await store.readHeld(id),
      keys: await secrets.values(id, names)
    });
  }

  /** Destination: a part arrives; with the last one the task is here, not
   *  running yet. */
  async in(scriptId: string, moveId: string, part: number, parts: number, bytes: Buffer): Promise<void> {
    let incoming = this.incoming.get(scriptId);
    if (part === 0 || incoming?.moveId !== moveId) {
      if (part !== 0) throw new Error("The move started over.");
      incoming = { moveId, parts: new Map() };
      this.incoming.set(scriptId, incoming);
    }
    incoming.parts.set(part, bytes);
    if (incoming.parts.size < parts) return;
    this.incoming.delete(scriptId);
    const received = incoming.parts;
    const { files, held, keys, rate, record, runs, runtime, state } = unpackScript(
      Buffer.concat(Array.from({ length: parts }, (_, index) => received.get(index)!)), scriptId);
    const { hostId, secrets, store } = this.deps.options;
    await store.withScript(scriptId, async () => {
      const here = await store.readRecord(scriptId);
      if (here && here.moving?.way !== "in") throw new Error("That scheduled task is on this computer already.");
      await store.installFiles(scriptId, files);
      await writeStateFiles(store.stateDir(scriptId), state);
      await store.writeRuntime(scriptId, runtime);
      await store.writeRate(scriptId, rate);
      await store.writeRuns(scriptId, runs);
      await store.writeHeld(scriptId, held);
      for (const [name, value] of Object.entries(keys)) await secrets.set(scriptId, name, value);
      // The record last: with it the task is here.
      await store.writeRecord({ ...record, hostId, moving: { id: moveId, way: "in" }, updatedAt: iso(this.deps.now()) });
    });
    this.scripts.scriptHost.changed();
  }

  /** Destination: it runs here from now on; false when it is not here. */
  async start(scriptId: string, moveId: string): Promise<boolean> {
    const started = await this.unmark(scriptId, moveId, "in");
    if (started) this.goesOn(started);
    return Boolean(started);
  }

  /** Source: it runs elsewhere now and is gone from here. */
  async done(scriptId: string, moveId: string): Promise<void> {
    const record = await this.deps.options.store.readRecord(scriptId);
    if (record?.moving?.id === moveId && record.moving.way === "out") await this.scripts.scriptRecords.removeScript(scriptId);
  }

  /** The move does not happen: the source runs it again, the destination
   *  drops what arrived. */
  async cancel(scriptId: string, moveId: string): Promise<void> {
    this.outgoing.delete(scriptId);
    this.incoming.delete(scriptId);
    const record = await this.deps.options.store.readRecord(scriptId);
    if (record?.moving?.id !== moveId) return;
    if (record.moving.way === "in") {
      await this.scripts.scriptRecords.removeScript(scriptId);
      return;
    }
    const kept = await this.unmark(scriptId, moveId, "out");
    if (kept) this.goesOn(kept);
  }

  private goesOn(record: ScriptRecord): void {
    this.scripts.scheduler.noteScheduled(record.id, record);
    this.scripts.scriptHost.changed();
    this.scripts.scheduler.schedule(0);
  }

  private async mark(scriptId: string, moving: NonNullable<ScriptRecord["moving"]>): Promise<ScriptRecord | undefined> {
    const { store } = this.deps.options;
    const marked = await store.withScript(scriptId, async () => {
      const record = await store.readRecord(scriptId);
      if (!record) return undefined;
      if (record.moving?.way === "in") throw new Error("That scheduled task has not started here yet.");
      if (record.pendingRevisionId) throw new Error("A change to it waits for the User's answer.");
      const next = { ...record, moving };
      await store.writeRecord(next);
      return next;
    });
    this.scripts.scheduler.noteScheduled(scriptId, undefined);
    return marked;
  }

  /** The record without its mark; one that has none already was unmarked by
   *  the same step asked before. */
  private async unmark(scriptId: string, moveId: string, way: "in" | "out"): Promise<ScriptRecord | undefined> {
    const { store } = this.deps.options;
    return store.withScript(scriptId, async () => {
      const record = await store.readRecord(scriptId);
      if (!record?.moving) return record;
      if (record.moving.id !== moveId || record.moving.way !== way) return undefined;
      const { moving: _moved, ...kept } = record;
      await store.writeRecord(kept);
      return kept;
    });
  }
}
