import type { CutRun, CutWork } from "./cutTurns";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Where the members that work here are kept (HubStorage.clientState). */
const WORKING_MEMBERS_KEY = "chat.working-members";

interface StoredWork {
  /** Work the app's end cut that the User has not decided on yet. */
  cut: CutWork[];
  working: CutWork[];
}

/**
 * Which members work on this computer, stored each time that changes: what
 * the store holds as the app starts is what its last end cut, whether it was
 * quit, restarted for an update (which skips the quit's steps) or crashed.
 * Members on machines are kept too, and left out as they are read
 * (CutMembers): the app's end does not stop them. A machine keeps nothing.
 */
export class WorkingMembers {
  private cut: CutWork[] = [];
  /** The app is ending: the work as it stood then stays stored, whatever the
   *  ending itself does to it. */
  private held?: CutWork[];
  private loading?: Promise<void>;
  private writing?: Promise<void>;
  private stale = false;
  private written = "";

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "backgroundTasks" | "host" | "selfCompactionResumes" | "turnQueue">,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "storage">
  ) {}

  /** A member's turn or background work began or ended here, or its CLI took
   *  its message. */
  changed(): void {
    if (this.chat.host.machineRuntime) return;
    this.stale = true;
    this.writing ??= this.write().finally(() => { this.writing = undefined; });
  }

  /** The app ends: what works now is what its end cuts. */
  hold(): void {
    if (this.held || this.chat.host.machineRuntime) return;
    this.held = this.workingNow();
    this.changed();
  }

  /** The app did not end after all: what its end cut waits for a decision. */
  release(): void {
    if (!this.held) return;
    this.cut = mergedWork([...this.cut, ...stamped(this.held)]);
    this.held = undefined;
    this.changed();
  }

  /** The work the app's last end cut, until it is decided on. */
  async cutWork(): Promise<CutWork[]> {
    if (this.chat.host.machineRuntime) return [];
    await this.load().catch((error) => this.logError("load", error));
    return this.cut;
  }

  /** Decided: these are not offered again. */
  async decided(work: readonly CutWork[]): Promise<void> {
    const done = new Set(work);
    this.cut = this.cut.filter((item) => !done.has(item));
    this.changed();
    await this.writing;
  }

  /** What the store cannot give now is read again at the next change, and
   *  nothing is written over it until then. */
  private load(): Promise<void> {
    this.loading ??= (async () => {
      const stored = storedWork(await this.deps.storage.hub().clientState(WORKING_MEMBERS_KEY));
      this.cut = mergedWork([...stored.cut, ...stored.working, ...this.cut]);
    })().catch((error) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  private async write(): Promise<void> {
    try {
      await this.load();
      while (this.stale) {
        this.stale = false;
        const working = this.held ?? this.workingNow();
        const now = JSON.stringify([this.cut, working]);
        if (now === this.written) continue;
        const work: StoredWork = { cut: this.cut, working: stamped(working) };
        await this.deps.storage.hub().setClientState(WORKING_MEMBERS_KEY, JSON.stringify(work));
        this.written = now;
      }
    } catch (error) {
      this.logError("write", error);
    }
  }

  private workingNow(): CutWork[] {
    const { activeRuns, turnQueue } = this.chat;
    const work: CutWork[] = activeRuns.activeParticipantRuns().map(({ conversationId, participantId, runId }) => {
      const triggerId = turnQueue.triggerIdOf(runId);
      return { conversationId, participantId, runs: [{ runId, ...(triggerId ? { triggerId } : {}), ...(activeRuns.cliHas(runId) ? { taken: true } : {}) }] };
    });
    // A member compacting its own context at its request ended its turn, and
    // goes on by itself after it.
    for (const { conversationId, participantId, runId } of this.chat.selfCompactionResumes.goingOn()) {
      work.push({ conversationId, participantId, runs: [{ runId, taken: true }] });
    }
    for (const { conversationId, participantId, tasks } of this.chat.backgroundTasks.localBackgroundTasks()) {
      work.push({ conversationId, participantId, runs: [], backgroundOf: [...new Set(tasks.flatMap((task) => task.messageId ?? []))] });
    }
    return mergedWork(work);
  }

  private logError(step: string, error: unknown): void {
    void this.deps.debugLogs.write("chat.working-members.error", { step, message: error instanceof Error ? error.message : String(error) });
  }
}

function stamped(work: readonly CutWork[]): CutWork[] {
  const at = new Date().toISOString();
  return work.map((item) => ({ ...item, at }));
}

/** One entry for each member; the entries of one that has just one as they are. */
export function mergedWork(work: readonly CutWork[]): CutWork[] {
  const byMember = new Map<string, CutWork>();
  for (const item of work) {
    const key = `${item.conversationId}\u0000${item.participantId}`;
    const known = byMember.get(key);
    byMember.set(key, known ? joined(known, item) : item);
  }
  return [...byMember.values()];
}

function joined(known: CutWork, item: CutWork): CutWork {
  const runs = new Map<string, CutRun>();
  for (const run of [...known.runs, ...item.runs]) runs.set(run.runId, { ...runs.get(run.runId), ...run });
  const backgroundOf = known.backgroundOf || item.backgroundOf ? [...new Set([...known.backgroundOf ?? [], ...item.backgroundOf ?? []])] : undefined;
  const at = [known.at, item.at].filter(Boolean).sort().at(-1);
  return {
    conversationId: item.conversationId, participantId: item.participantId, runs: [...runs.values()],
    ...(backgroundOf ? { backgroundOf } : {}), ...(at ? { at } : {})
  };
}

function storedWork(text: string | undefined): StoredWork {
  try {
    const value = JSON.parse(text ?? "{}") as Partial<StoredWork>;
    return { cut: value.cut ?? [], working: value.working ?? [] };
  } catch {
    return { cut: [], working: [] };
  }
}
