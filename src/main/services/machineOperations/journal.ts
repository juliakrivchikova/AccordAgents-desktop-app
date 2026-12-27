import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MachineMaintenanceOp, MachineOperationEnd, MachineOperationProgress, MachineOperationSummary } from "../../../shared/machineMaintenance";

/** One operation as the machine keeps it. Never a secret: a sign-in code goes
 *  to the process that asked for it and nowhere else. */
export interface JournalEntry {
  requestId: string;
  /** sha256 of the operation's canonical JSON. */
  hash: string;
  op: MachineMaintenanceOp;
  state: MachineOperationSummary["state"];
  startedAt: string;
  endedAt?: string;
  seq: number;
  last?: MachineOperationProgress;
  error?: string;
  /** The result, when it is small enough to keep for an answer heard again. */
  result?: unknown;
  resultDropped?: boolean;
}

const KEEP_ENTRIES = 200;
const KEEP_MS = 7 * 24 * 60 * 60_000;
/** A result larger than this is not kept: asked again, the operation says it
 *  ended and its result is to be asked for anew. */
export const KEPT_RESULT_BYTES = 256 * 1024;

/**
 * The machine's journal of maintenance operations, in its data folder. It
 * survives a restart of the program: an operation that was under way then is
 * marked interrupted and never repeated blindly.
 */
export class OperationJournal {
  private entries: JournalEntry[] = [];

  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {
    this.entries = read(file);
    let changed = false;
    for (const entry of this.entries) {
      if (entry.state === "waiting" || entry.state === "running") {
        entry.state = "interrupted";
        entry.endedAt = this.now().toISOString();
        entry.error = "The machine's program restarted while this ran; it was not finished.";
        changed = true;
      }
    }
    if (changed) this.save();
  }

  get(requestId: string): JournalEntry | undefined {
    return this.entries.find((entry) => entry.requestId === requestId);
  }

  add(entry: JournalEntry): void {
    this.entries.unshift(entry);
    this.prune();
    this.save();
  }

  update(requestId: string, change: Partial<JournalEntry>): JournalEntry | undefined {
    const entry = this.get(requestId);
    if (!entry) return undefined;
    Object.assign(entry, change);
    this.save();
    return entry;
  }

  /** Newest first, without results. */
  summaries(limit = 20): MachineOperationSummary[] {
    return this.entries.slice(0, limit).map((entry) => ({
      requestId: entry.requestId, op: entry.op, state: entry.state, startedAt: entry.startedAt,
      ...(entry.endedAt ? { endedAt: entry.endedAt } : {}),
      ...(entry.last?.phase ? { phase: entry.last.phase } : {}),
      ...(entry.error ? { error: entry.error } : {})
    }));
  }

  private prune(): void {
    const oldest = this.now().getTime() - KEEP_MS;
    this.entries = this.entries
      .filter((entry) => entry.state === "waiting" || entry.state === "running" || Date.parse(entry.endedAt ?? entry.startedAt) >= oldest)
      .slice(0, KEEP_ENTRIES);
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.tmp`;
    // What a sign-in shows the User (its page, its device code) is for the
    // computer that waits for it, not for the disk.
    const entries = this.entries.map(({ last, ...entry }) => last ? { ...entry, last: withoutInteraction(last) } : entry);
    writeFileSync(temp, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}

function withoutInteraction(progress: MachineOperationProgress): MachineOperationProgress {
  const { interaction: _interaction, ...rest } = progress;
  return rest;
}

function read(file: string): JournalEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; entries?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter((entry): entry is JournalEntry => Boolean(entry) && typeof entry === "object"
      && typeof (entry as JournalEntry).requestId === "string" && typeof (entry as JournalEntry).hash === "string"
      && typeof (entry as JournalEntry).op === "string" && typeof (entry as JournalEntry).state === "string");
  } catch {
    return [];
  }
}

export type { MachineOperationEnd };
