import { createHash, randomUUID } from "node:crypto";
import type { MachineScriptMoveOperation, ScriptMoveOutResult } from "../../shared/machineLink";
import { SCRIPT_DESKTOP_HOST_ID, scriptRuntimeRunsOn, type ChatScriptChangeRequest, type ScheduledScriptSummary } from "../../shared/scripts";
import type { ScriptHub } from "./scriptHub";
import { scriptContentHash } from "./scriptStore";
import { MOVE_PART_BYTES, packScript, stateFilesThatFit, unpackScript } from "./scripts/moves/movePackage";

/** A member whose tasks go after it: where it left. Kept until none of its
 *  tasks is left there. */
interface MemberMove {
  conversationId: string;
  participantId: string;
  from: string;
  /** Where it was when last looked at, for Settings. */
  to?: string;
}

/**
 * One task on its way. `out`: the source hands it over; `arrived`: the
 * destination has it, started nowhere; `started`: it runs there, the source
 * still has its stopped copy; `cancel`: it stays where it was.
 */
interface ScriptMove {
  id: string;
  scriptId: string;
  name: string;
  conversationId: string;
  /** The member it goes after. */
  participantId: string;
  from: string;
  to: string;
  step: "out" | "arrived" | "started" | "cancel";
  /** Members it wakes. */
  participantIds: string[];
  /** Not as she approved it: the chat's line lets it wake nobody. */
  unapproved?: true;
  /** What the chat is told besides the move itself. */
  arrivedOff?: true;
  /** Switched off there because that computer has no bash. */
  noBash?: true;
  stateLeftOut?: true;
  /** Some of its own files have names the new computer cannot keep. */
  stateNamesUnfit?: true;
}

/** A task that arrived on a machine switched off: once the User switches it on
 *  there (`on`), a line in the chat lets it wake the members it woke before. */
interface ArrivedOff extends Pick<ScriptMove, "id" | "scriptId" | "name" | "conversationId" | "participantId" | "to" | "participantIds"> {
  on?: true;
}

interface StoredMoves {
  version: 1;
  members: MemberMove[];
  scripts: ScriptMove[];
  off: ArrivedOff[];
  /** Tasks of machines whose code the User approved on this computer. */
  approved: string[];
}

/** A member as its tasks' move needs it. */
export interface MovingMember {
  /** The host it runs on; undefined while its machine is not known yet. */
  home?: string;
  /** Whether it creates tasks without a card (her switch and its mode). */
  createsWithoutCard: boolean;
}

export interface ScriptMovesOptions {
  hub: Pick<ScriptHub, "canMove" | "move" | "read">;
  read: () => Promise<StoredMoves | undefined>;
  write: (moves: StoredMoves) => Promise<void>;
  /** Undefined when the member or its chat is gone. */
  member: (conversationId: string, participantId: string) => Promise<MovingMember | undefined>;
  /** False for a machine that was removed. */
  hostExists: (hostId: string) => Promise<boolean>;
  hostPhrase: (hostId: string) => string;
  /** The system this computer runs on (this process's own when absent). */
  platform?: NodeJS.Platform;
  /** Puts the line in the chat, once, and returns when the User's server has it. */
  tell: (conversationId: string, line: { id: string; text: string; scriptId: string; participantIds: string[] }) => Promise<void>;
  onChanged: () => void;
  log: (event: string, payload: Record<string, unknown>) => void;
}

const RETRY_MS = 60_000;
const APPROVED_MAX = 2_000;
const OFF_MAX = 200;

/**
 * A member moved to another computer: its scheduled tasks go with it (the
 * User, 2026-12-26). The desktop leads, because it alone reaches every one
 * of her machines; each step is kept before the next one, so a restart goes
 * on where it was, and no step does anything twice.
 *
 * A task runs where it was until both computers are connected, on neither
 * while it is carried over, and on the new one from then on. One with a
 * change waiting for the User's answer moves after it.
 */
export class ScriptMoves {
  private moves?: StoredMoves;
  private queue: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(private readonly options: ScriptMovesOptions) {}

  // --- what starts it -------------------------------------------------------

  /** The member runs somewhere else from now on. */
  memberMoved(conversationId: string, participantId: string, from: string): Promise<void> {
    return this.inTurn(async (moves) => {
      if (!moves.members.some((item) => item.conversationId === conversationId && item.participantId === participantId && item.from === from)) {
        moves.members.push({ conversationId, participantId, from });
        await this.save(moves);
      }
      await this.pass(moves);
    });
  }

  /** The User approved a task's code on this computer, for a member on a
   *  machine: such a task may come here with its member and go on running. */
  noteApproved(request: ChatScriptChangeRequest): Promise<void> {
    return this.inTurn(async (moves) => {
      if (!request.contentHash) return;
      moves.approved = [...new Set([...moves.approved, approvalKey(request.scriptId, request.contentHash, request)])].slice(-APPROVED_MAX);
      await this.save(moves);
    });
  }

  /** The User switched a task on in Settings, having read its code there. */
  switchedOn(scriptId: string): Promise<void> {
    return this.inTurn(async (moves) => {
      const items = moves.off.filter((item) => item.scriptId === scriptId);
      if (items.length === 0) return;
      for (const item of items) item.on = true;
      await this.save(moves);
      await this.pass(moves);
    });
  }

  /** A machine connected, a task changed, or the app started. */
  check(): Promise<void> {
    return this.inTurn((moves) => this.pass(moves));
  }

  /** The app opened (or its quit was cancelled). */
  start(): Promise<void> {
    this.stopped = false;
    return this.check();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Where Settings says a task moves. */
  destinationOf(item: ScheduledScriptSummary): string | undefined {
    const { members = [], scripts = [] } = this.moves ?? {};
    const to = scripts.find((move) => move.scriptId === item.id && move.step !== "cancel")?.to ??
      members.find((member) => member.participantId === item.createdByParticipantId && member.conversationId === item.createdInChatId && member.from === item.hostId)?.to;
    return to ? this.options.hostPhrase(to) : undefined;
  }

  // --- one after another ----------------------------------------------------

  private inTurn(work: (moves: StoredMoves) => Promise<void>): Promise<void> {
    const run = this.queue.then(async () => {
      if (this.stopped) return;
      this.moves ??= await this.options.read() ?? { version: 1, members: [], scripts: [], off: [], approved: [] };
      await work(this.moves);
    }).catch((error: unknown) => this.options.log("scripts.move.error", { message: messageOf(error) }));
    this.queue = run.then(() => this.again());
    return run;
  }

  private async save(moves: StoredMoves): Promise<void> {
    await this.options.write(moves);
    this.options.onChanged();
  }

  /** Something still waits (a machine that is off, a run that goes on). */
  private again(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || !this.moves || this.moves.members.length + this.moves.scripts.length + this.moves.off.filter((item) => item.on).length === 0) return;
    this.timer = setTimeout(() => void this.check(), RETRY_MS);
    this.timer.unref?.();
  }

  private async pass(moves: StoredMoves): Promise<void> {
    for (const move of [...moves.scripts]) await this.goOn(moves, move);
    for (const item of moves.off.filter(({ on }) => on)) await this.sayItIsOn(moves, item);
    for (const member of [...moves.members]) {
      try {
        if (await this.followed(moves, member)) {
          moves.members = moves.members.filter((item) => item !== member);
          await this.save(moves);
        }
      } catch (error) {
        this.options.log("scripts.move.member-waits", { conversationId: member.conversationId, participantId: member.participantId, message: messageOf(error) });
      }
    }
  }

  /** Takes the member's tasks after it; true once none is left behind. */
  private async followed(moves: StoredMoves, member: MemberMove): Promise<boolean> {
    const { hub } = this.options;
    const now = await this.options.member(member.conversationId, member.participantId);
    if (!now || now.home === member.from || !await this.options.hostExists(member.from)) return true;
    if (member.to !== now.home) {
      member.to = now.home;
      await this.save(moves);
    }
    if (!now.home || !hub.canMove(member.from) || !hub.canMove(now.home)) return false;
    const tasks = (await hub.read(member.from)).filter((item) =>
      item.createdByParticipantId === member.participantId && item.createdInChatId === member.conversationId);
    let left = false;
    for (const task of tasks) {
      if (moves.scripts.some((move) => move.scriptId === task.id)) {
        left = true;
        continue;
      }
      if (!task.approved || task.pendingApprovalId) {
        left = true;
        continue;
      }
      const move: ScriptMove = {
        id: randomUUID(), scriptId: task.id, name: task.name, conversationId: member.conversationId, participantId: member.participantId, from: member.from, to: now.home,
        step: "out", participantIds: task.permissions.participantIds
      };
      moves.scripts.push(move);
      await this.save(moves);
      await this.goOn(moves, move);
      if (moves.scripts.includes(move) || move.step === "cancel") left = true;
    }
    return !left;
  }

  // --- one task -------------------------------------------------------------

  private async goOn(moves: StoredMoves, move: ScriptMove): Promise<void> {
    try {
      if (move.step === "out") await this.carry(moves, move);
      if (move.step === "arrived") await this.startThere(moves, move);
      if (move.step === "started") {
        if (await this.options.hostExists(move.from)) await this.step(move.from, { op: "moveDone", scriptId: move.scriptId, moveId: move.id });
        await this.over(moves, move);
      }
      if (move.step === "cancel") {
        for (const host of [move.from, move.to]) {
          if (await this.options.hostExists(host)) await this.step(host, { op: "moveCancel", scriptId: move.scriptId, moveId: move.id });
        }
        await this.over(moves, move);
      }
    } catch (error) {
      this.options.log("scripts.move.waits", { scriptId: move.scriptId, step: move.step, from: move.from, to: move.to, message: messageOf(error) });
    }
  }

  /** From the source to the destination. A task still running there is taken
   *  once its run is over; whatever goes wrong leaves it at the source. */
  private async carry(moves: StoredMoves, move: ScriptMove): Promise<void> {
    try {
      const member = await this.options.member(move.conversationId, move.participantId);
      if (!member || (member.home && member.home !== move.to)) throw new Error("Its member is somewhere else by now.");
      if (!this.options.hub.canMove(move.from) || !this.options.hub.canMove(move.to)) throw new Error("One of the two computers is not connected.");
      const taken = await this.take(move);
      if (taken === "running") return;
      if (taken === "gone") return await this.over(moves, move);
      const bytes = await this.checked(move, taken);
      const parts = Math.ceil(bytes.length / MOVE_PART_BYTES);
      for (let part = 0; part < parts; part += 1) {
        await this.step(move.to, { op: "moveIn", scriptId: move.scriptId, moveId: move.id, part, parts,
          dataBase64: bytes.subarray(part * MOVE_PART_BYTES, (part + 1) * MOVE_PART_BYTES).toString("base64") });
      }
      await this.reach(moves, move, "arrived");
    } catch (error) {
      this.options.log("scripts.move.cancelled", { scriptId: move.scriptId, from: move.from, to: move.to, message: messageOf(error) });
      await this.reach(moves, move, "cancel");
    }
  }

  private async take(move: ScriptMove): Promise<Buffer | "running" | "gone"> {
    const received: Buffer[] = [];
    for (;;) {
      const answer = await this.step(move.from, { op: "moveOut", scriptId: move.scriptId, moveId: move.id, part: received.length }) as ScriptMoveOutResult;
      if (answer.state !== "part") return answer.state;
      received.push(Buffer.from(answer.dataBase64, "base64"));
      if (received.length >= answer.parts) return Buffer.concat(received);
    }
  }

  /** What the source handed over. A machine's word is not the User's: its
   *  task goes on running elsewhere only with the code, chats, members and
   *  environment variables she approved here, or when its member creates
   *  tasks without a card anyway; otherwise it arrives switched off. So does
   *  a bash task on Windows, where it cannot run. */
  private async checked(move: ScriptMove, bytes: Buffer): Promise<Buffer> {
    const script = unpackScript(bytes, move.scriptId);
    const { files, record } = script;
    const platform = this.options.platform ?? process.platform;
    move.name = record.name;
    if (script.stateLeftOut) move.stateLeftOut = true;
    const member = await this.options.member(move.conversationId, move.participantId);
    const hash = scriptContentHash(record.runtime, record.entry, files);
    const trusted = move.from === SCRIPT_DESKTOP_HOST_ID || member?.createsWithoutCard === true ||
      Boolean(this.moves?.approved.includes(approvalKey(record.id, hash, record)));
    move.participantIds = record.permissions.participantIds;
    const runsThere = move.to !== SCRIPT_DESKTOP_HOST_ID || scriptRuntimeRunsOn(record.runtime, platform);
    if (move.to === SCRIPT_DESKTOP_HOST_ID) {
      const fitting = stateFilesThatFit(script.state, platform);
      if (fitting.length < script.state.length) move.stateNamesUnfit = true;
      script.state = fitting;
    }
    if (!trusted) move.unapproved = true;
    if ((trusted && runsThere) || !record.enabled) return move.stateNamesUnfit ? packScript(script) : bytes;
    if (runsThere) move.arrivedOff = true;
    else move.noBash = true;
    return packScript({ ...script, record: { ...record, enabled: false } });
  }

  private async startThere(moves: StoredMoves, move: ScriptMove): Promise<void> {
    // Its new machine, its member or their chat is gone: the source, which still has it, keeps it.
    if (!await this.options.hostExists(move.to) || !await this.options.member(move.conversationId, move.participantId)) return this.reach(moves, move, "cancel");
    // Before it runs: the server lets a machine's task wake the members this
    // line names (hubMachineScope machineTaskMayWake).
    await this.options.tell(move.conversationId, {
      id: `script-moved-${move.id}`, scriptId: move.scriptId, participantIds: move.unapproved ? [] : move.participantIds,
      text: [
        `Moved the scheduled task "${move.name}" to ${this.options.hostPhrase(move.to)}.`,
        move.stateLeftOut ? "What it had saved for itself was too large to move, so it starts there without it." : "",
        move.stateNamesUnfit ? "Some files it had saved for itself have names that computer cannot keep, so it starts there without them." : "",
        move.noBash ? "It is switched off there: it is a bash script, and Windows has no bash. Ask for a Node.js version to run it there." : "",
        move.arrivedOff ? "It is switched off there: this is not the version you approved on this computer. Check it in Settings → Scheduled Tasks before you switch it on." : ""
      ].filter(Boolean).join(" ")
    });
    const there = await this.step(move.to, { op: "moveStart", scriptId: move.scriptId, moveId: move.id });
    if (there && move.unapproved && move.to !== SCRIPT_DESKTOP_HOST_ID) {
      const { id, scriptId, name, conversationId, participantId, to, participantIds } = move;
      moves.off = [...moves.off.filter((item) => item.scriptId !== scriptId), { id, scriptId, name, conversationId, participantId, to, participantIds }].slice(-OFF_MAX);
    }
    await this.reach(moves, move, there ? "started" : "cancel");
  }

  private async sayItIsOn(moves: StoredMoves, item: ArrivedOff): Promise<void> {
    try {
      if (await this.options.member(item.conversationId, item.participantId)) {
        await this.options.tell(item.conversationId, { id: `script-switched-on-${item.id}`, scriptId: item.scriptId, participantIds: item.participantIds,
          text: `Switched on the scheduled task "${item.name}" on ${this.options.hostPhrase(item.to)}.` });
      }
      moves.off = moves.off.filter((other) => other !== item);
      await this.save(moves);
    } catch (error) {
      this.options.log("scripts.move.waits", { scriptId: item.scriptId, step: "on", message: messageOf(error) });
    }
  }

  private step(host: string, operation: MachineScriptMoveOperation): Promise<unknown> {
    return this.options.hub.move(host, operation);
  }

  private async reach(moves: StoredMoves, move: ScriptMove, step: ScriptMove["step"]): Promise<void> {
    move.step = step;
    await this.save(moves);
  }

  private async over(moves: StoredMoves, move: ScriptMove): Promise<void> {
    moves.scripts = moves.scripts.filter((item) => item !== move);
    await this.save(moves);
    this.options.log("scripts.move.over", { scriptId: move.scriptId, from: move.from, to: move.to, step: move.step });
  }
}

/** One approved version of a task, with what it may reach. */
function approvalKey(scriptId: string, contentHash: string, { environmentNames = [], permissions }: Pick<ChatScriptChangeRequest, "environmentNames" | "permissions">): string {
  const reach = [permissions.chatIds, permissions.participantIds, environmentNames].map((names) => [...names].sort());
  return createHash("sha256").update(JSON.stringify([scriptId, contentHash, ...reach])).digest("hex");
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
