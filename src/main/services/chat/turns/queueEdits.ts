import type { HubOp, HubTurn } from "../../../../shared/hubOps";
import type { ChatMessage, Conversation, EditQueuedMessageRequest, EditQueuedMessageResult } from "../../../../shared/types";
import { attachedFiles, attachedTogether, storedAttached, tooMuchAttached } from "../../../../shared/attached";
import { nativeGoalOfEdit } from "../../../../shared/nativeGoalCommand";
import { userQueueOf, waitingMessages } from "../../../../shared/waitingMessages";
import { newOpId } from "../../chatServerOps";
import { CLAUDE_WARM_WITHDRAWN_MESSAGE } from "../../cliAgents/claude/constants";
import { deferredPromise } from "../../cliAgents/runs/records";
import type { ParticipantRunResult } from "../../providers";
import { takeAttached, type TakenAttachments } from "../attachments/attached";
import { chatParticipants } from "../members/identity";
import type { ChatModules } from "../modules";

/** How long a message stays held for an edit nobody ends (a window closed
 *  mid-edit): then it goes as it was. */
const EDIT_HOLD_MS = 10 * 60_000;

const TAKEN = "This message was already taken.";
const IN_ITS_OWN_QUEUE = "It is already with the agent, in its own queue: remove it from the queue and send it again instead.";
const ANOTHER_EDIT = "Another edit of this agent's queued messages is still going on: try again once it is saved or cancelled.";
const UNREACHABLE = "Its agent runs on another device, and your server cannot be reached: try again once it is back.";
/** After why a text cannot be saved. */
const GOES_AS_IT_WAS = "Your message goes as it was: copy your edit to send it again.";
/** How long her server's answer to an edit asked of a member on another device is waited for: then it is taken as asked. */
const SERVER_ANSWER_MS = 5_000;

interface Hold {
  release: () => void;
  released: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
}

/** One of a Claude Code member's messages kept in order while she edits one of them. */
interface OrderedRun {
  runId: string;
  /** Written again in its place (or its run ended, or a step took it first). */
  done: Promise<void>;
  finish: () => void;
  /** Its run waits for that place now (waitForWriteTurn). */
  waits?: boolean;
}

/** A Claude Code member's messages from the one she edits on: its CLI holds
 *  them in its own queue, so they are taken out of it (written ones) or kept
 *  from it (the rest), and written again in this order once she saves or
 *  cancels; the member's later messages wait for the last of them. */
interface WriteOrder {
  holdKey: string;
  released: Promise<void>;
  isReleased: boolean;
  runs: OrderedRun[];
}

/**
 * Her queued message being edited (the queue's pencil; the User, 2026-12-18:
 * while she edits it, it cannot go, nor can what was sent after it, and the
 * order never changes). A run waiting in this app's queue keeps its member's
 * place and waits there (waitWhileHeld), so every later turn of that member
 * waits behind it. A Claude Code member's CLI has the message in its own
 * queue already: it and what was written after it are taken out of that queue
 * (withdrawClaudeWarmReply) and written again in order (WriteOrder,
 * runInOrder). Save puts the new text in the message and in the runs it waits
 * as (TurnQueue.takeEdit), then the member takes it as a new message with that
 * text: a /goal she added, changed or took out counts. A member on another
 * device is asked through her server, as her phone asks (askElsewhere; that
 * device answers in editFromServer).
 */
export class QueueEdits {
  private readonly holds = new Map<string, Hold>();
  private readonly orders = new Map<string, WriteOrder>();
  /** Takes a run's message out of its Claude Code CLI's queue, or has its CLI take it now (CliAgentWarmOptions.onWithdrawable). */
  private readonly withdrawables = new Map<string, { withdraw: () => Promise<boolean>; sendNow: () => void }>();
  /** Her Send now on runs whose message is not in their CLI yet: told as it is written there (sendNow). */ private readonly sentNow = new Set<string>();
  /** Asked of the CLI and not answered yet: asked again, the same answer. */
  private readonly withdrawing = new Map<string, Promise<boolean>>();
  private watchingRuns = false;

  constructor(private readonly chat: Pick<ChatModules, "activeRuns" | "attachments" | "host" | "machineSupport" | "serverLink" | "serverTurns" | "store" | "turnQueue">) {}

  /** Her edit asked on another device of hers (turn.edit: the phone's pencil), done here as one asked here while still
   *  in time; a refusal is answered on her server, as a saved text is (edit). */
  async editFromServer(turn: HubTurn): Promise<void> {
    const asked = turn.editRequest!;
    if (!(Date.now() - Date.parse(asked.requestedAt) < EDIT_HOLD_MS)) return;
    const result = await this.edit({ conversationId: turn.conversationId, messageId: turn.messageId, action: asked.action, content: asked.content, attached: asked.attached, editId: asked.editId }, true);
    if (!result.ok) this.answer(turn.conversationId, turn.messageId, [turn], asked.editId, { action: "refused", reason: result.reason });
  }

  /** Her edit here: what she added to the message is among the chat's files first, and goes again when it was not saved. */
  async editHere({ inputs, ...request }: EditQueuedMessageRequest): Promise<EditQueuedMessageResult> {
    if (request.action !== "save" || !(inputs?.imageAttachments?.length || inputs?.fileAttachments?.length)) return this.edit(request);
    let taken: TakenAttachments | undefined;
    let result: EditQueuedMessageResult;
    try {
      const conversation = await this.chat.store.requireChat(request.conversationId);
      await this.assertFilesReach(conversation, request.messageId);
      taken = await takeAttached(this.chat, conversation.id, inputs);
      result = await this.edit({ ...request, attached: taken.attached });
    } catch (error) {
      await this.edit({ ...request, action: "cancel", content: undefined });
      result = { ok: false, reason: `${error instanceof Error ? error.message : String(error)} ${GOES_AS_IT_WAS}` };
    }
    // Refused by a member elsewhere, its members here may have saved it all the same.
    const named = result.ok || !taken ? undefined : (await this.chat.store.requireChat(request.conversationId)).messages.find(({ id }) => id === request.messageId)?.metadata;
    const ours = new Set(attachedFiles(taken?.attached).map(({ id }) => id));
    if (!result.ok && !attachedFiles(named).some(({ id }) => ours.has(id))) await taken?.drop("EditNotSaved", result.reason);
    return result;
  }

  /** A program from before would save her words and lose the files without one. */
  private async assertFilesReach(conversation: Conversation, messageId: string): Promise<void> {
    if (await this.chat.serverLink.current?.writtenFilesSupported?.() === false) throw new Error("Your server runs an older program that cannot add files to a queued message yet. Update your server in Settings and try again.");
    const waiting = new Set(this.turnsOf(conversation, messageId, false).map(({ participantId }) => participantId));
    for (const member of chatParticipants(conversation)) {
      const refusal = waiting.has(member.id) && this.chat.machineSupport.machineAnswerFilesRefusal(member);
      if (refusal) throw new Error(refusal);
    }
  }

  /** `fromServer`: asked by her other device, which asks every member's device itself. */
  async edit(request: EditQueuedMessageRequest, fromServer = false): Promise<EditQueuedMessageResult> {
    const key = `${request.conversationId}:${request.messageId}`;
    const editId = request.editId ?? newOpId();
    if (request.action === "cancel") {
      this.release(key);
      const conversation = fromServer ? undefined : await this.chat.store.requireChat(request.conversationId).catch(() => undefined);
      if (conversation) await this.askElsewhere(conversation, request, editId);
      return { ok: true };
    }
    const conversation = await this.chat.store.requireChat(request.conversationId);
    let result: EditQueuedMessageResult = { ok: false, reason: request.action === "hold" ? TAKEN : "It was already taken as it was: copy your edit to send it again." };
    let orders: WriteOrder[] = [];
    await this.chat.store.withChatMutation(conversation, async () => {
      const message = conversation.messages.find((item) => item.id === request.messageId);
      if (!message || message.role !== "user" || !userQueueOf(conversation.messages).queued.has(message.id)) return;
      if (request.action === "hold") {
        const ordered = this.membersToOrder(conversation.id, conversation.messages, message, chatParticipants(conversation), key);
        if (typeof ordered === "string") {
          result = { ok: false, reason: ordered };
          return;
        }
        this.hold(key);
        orders = ordered.map((participantId) => this.keepOrder(conversation.id, participantId, conversation.messages, message.id, key));
        result = { ok: true, content: message.content };
        return;
      }
      if (!this.holds.has(key)) return;
      const content = request.content?.trim();
      const attached = storedAttached(request.attached);
      // Only for her members waiting here: a device elsewhere writes what it saved itself, on her server.
      const here = this.turnsOf(conversation, message.id, true);
      if (content === message.content && !attached) {
        // Saved as it was: the editor on her other device waits for the answer all the same.
        if (fromServer) this.answer(conversation.id, message.id, here, editId, { action: "saved", content });
      } else if (content && here.length) {
        const together = attachedTogether([message.metadata, attached]);
        const tooMuch = attached && tooMuchAttached(attachedFiles(together));
        if (tooMuch) {
          result = { ok: false, reason: `${tooMuch} ${GOES_AS_IT_WAS}` };
          return;
        }
        const goal = nativeGoalOfEdit(content, message, chatParticipants(conversation));
        if (goal.refusal) {
          result = { ok: false, reason: `${goal.refusal} ${GOES_AS_IT_WAS}` };
          return;
        }
        message.content = content;
        message.metadata = { ...message.metadata, ...together, editedAt: new Date().toISOString(), nativeCommand: goal.nativeCommand };
        this.chat.turnQueue.takeEdit(conversation.id, message);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
        this.answer(conversation.id, message.id, here, editId, { action: "saved", content, ...(attached ? { attached } : {}) });
      }
      result = { ok: true };
    });
    if (request.action === "save") this.release(key);
    // Not saved here: her members elsewhere, held for the same edit, let it go too.
    if (request.action === "save" && !result.ok && !fromServer) void this.askElsewhere(conversation, { ...request, action: "cancel" }, editId);
    for (const order of orders) {
      if (await this.withdraw(order)) continue;
      this.release(key);
      return { ok: false, reason: TAKEN };
    }
    const elsewhere = result.ok && !fromServer && this.turnsOf(conversation, request.messageId, false).length > 0;
    const refusal = elsewhere ? await this.askElsewhere(conversation, request, editId) : undefined;
    if (refusal) {
      this.release(key);
      void this.askElsewhere(conversation, { ...request, action: "cancel" }, editId);
    }
    return refusal ? { ok: false, reason: refusal } : { ...result, ...(elsewhere ? { editId } : {}) };
  }

  /** Her edit asked of the members on her other devices through her server (turn.edit), as her phone asks it: the
   *  server's refusal, in her words (those devices answer on her message, ChatMessageMetadata.queueEdit). */
  private async askElsewhere(conversation: Conversation, request: EditQueuedMessageRequest, editId: string): Promise<string | undefined> {
    const link = this.chat.serverLink.current;
    const content = request.content?.trim();
    const ops = this.turnsOf(conversation, request.messageId, false).map(({ runId, participantId }) => ({ opId: newOpId(), kind: "turn.edit" as const,
      conversationId: conversation.id, runId, messageId: request.messageId, participantId, editId, action: request.action, ...(content ? { content } : {}), ...(request.attached ? { attached: request.attached } : {}) }));
    if (!ops.length) return undefined;
    if (!link) return UNREACHABLE;
    try {
      await link.enqueue(ops);
      if (request.action === "cancel") return undefined;
      const answers = await Promise.all(ops.map((op) => link.opAnswered(op.opId, AbortSignal.timeout(SERVER_ANSWER_MS)).catch(() => undefined)));
      return answers.find((answer) => answer?.status === "rejected")?.reason;
    } catch {
      return UNREACHABLE;
    }
  }

  /** Said on her server for her message's turns here: a refusal, for the device she edits on; a saved text, which her
   *  server writes into her message even when another device of hers wrote it (only that device may change it). */
  private answer(conversationId: string, messageId: string, turns: Array<Pick<HubTurn, "runId" | "participantId">>, editId: string, answer: Pick<Extract<HubOp, { kind: "turn.edit" }>, "action" | "attached" | "content" | "reason">): void {
    void this.chat.serverLink.current?.enqueue(turns.map(({ runId, participantId }) => ({ opId: newOpId(), kind: "turn.edit", conversationId, runId, messageId, participantId, editId, ...answer }))).catch(() => undefined);
  }

  /** The turns her message waits for, of the members here or of those elsewhere, by their ids on her server. */
  private turnsOf(conversation: Conversation, messageId: string, here: boolean): Array<Pick<HubTurn, "runId" | "participantId">> {
    return chatParticipants(conversation).filter((member) => this.chat.host.runsHere(member) === here).flatMap((member) => {
      const runId = waitingMessages(conversation.messages, member.id).get(messageId)?.runId;
      return runId ? [{ runId: this.chat.serverTurns.serverRunIdOfLocalRun(runId) ?? runId, participantId: member.id }] : [];
    });
  }

  /** A run waits here while its message is held for an edit, and while a
   *  Claude Code member's earlier messages wait to be written again. True when
   *  it waited for such messages. */
  async waitWhileHeld(conversationId: string, participantId: string, runId: string, trigger: ChatMessage, signal: AbortSignal): Promise<boolean> {
    const hold = this.holds.get(`${conversationId}:${trigger.id}`);
    const ordered = this.keepsOrder(conversationId, participantId);
    if (hold) await untilAborted(hold.released, signal);
    await this.waitForWriteTurn(conversationId, participantId, runId, trigger.id, signal);
    return ordered;
  }

  /** Whether a Claude Code member's messages are kept in order for an edit: one sent to it now waits too. */
  keepsOrder(conversationId: string, participantId: string): boolean {
    return this.orders.has(`${conversationId}:${participantId}`);
  }

  /** A run's message reached its Claude Code CLI's queue, from where it can be taken out again, or taken now. */
  withdrawable(runId: string, withdraw: () => Promise<boolean>, sendNow: () => void): void {
    this.withdrawables.set(runId, { withdraw, sendNow });
    this.watchRuns();
  }

  /** Her Send now on a Claude Code member's message: its CLI takes it now (its own send-now), once the message is in it;
   *  never while her edit holds it (an order not let go yet), and one asked before her edit ends with it. */
  sendNow(runId: string): void {
    const edited = [...this.orders.values()].some((order) => !order.isReleased && order.runs.some((item) => item.runId === runId));
    if (this.inCli(runId)) { if (!edited) this.withdrawables.get(runId)?.sendNow(); } else { this.sentNow.add(runId); this.watchRuns(); }
  }

  /** A run's message was written to its Claude Code CLI: in its place once she ended the edit; written while she
   *  edits (it was on its way), it is taken out again, unless a step took it already. */
  written(runId: string): void {
    if (this.sentNow.delete(runId)) this.sendNow(runId);
    for (const order of this.orders.values()) {
      const run = order.runs.find((item) => item.runId === runId);
      if (!run) continue;
      if (order.isReleased) run.finish();
      else void this.withdrawRun(runId).then((out) => out || run.finish());
    }
  }

  /** Runs a Claude Code member's CLI call in its place: it waits while her edit keeps the member's messages in
   *  order, and goes again, with what she saved, each time her edit took its message out of the CLI's queue. */
  async runInOrder(conversationId: string, participantId: string, runId: string, messageId: string, signal: AbortSignal | undefined,
    run: (kept: boolean) => Promise<ParticipantRunResult>): Promise<ParticipantRunResult> {
    try {
      let result = await run(await this.waitForWriteTurn(conversationId, participantId, runId, messageId, signal));
      while (result.error === CLAUDE_WARM_WITHDRAWN_MESSAGE && !signal?.aborted) {
        const kept = await this.waitForWriteTurn(conversationId, participantId, runId, messageId, signal);
        if (signal?.aborted) break;
        result = await run(kept);
      }
      return result;
    } finally {
      this.withdrawables.delete(runId);
    }
  }

  /** Waits for its place in a Claude Code member's write order (one not in it waits for all of it); true when it
   *  waited there: its prompt, made before, is made again, with what she saved in it and in the chat it reads. */
  private async waitForWriteTurn(conversationId: string, participantId: string, runId: string, messageId: string, signal: AbortSignal | undefined): Promise<boolean> {
    const order = this.orders.get(`${conversationId}:${participantId}`);
    if (!order) return false;
    const index = order.runs.findIndex((run) => run.runId === runId);
    const own = order.runs[index];
    if (own) own.waits = true;
    await untilAborted(Promise.all([order.released, ...(index < 0 ? order.runs : order.runs.slice(0, index)).map((run) => run.done)]), signal);
    // She edits it while it waits here (membersToOrder).
    for (let hold = this.holds.get(`${conversationId}:${messageId}`); hold && !signal?.aborted; hold = this.holds.get(`${conversationId}:${messageId}`)) await untilAborted(hold.released, signal);
    if (own) own.waits = false;
    if (signal?.aborted) own?.finish();
    return !signal?.aborted;
  }

  /** The members whose CLI has the message in its own queue (Claude Code here): theirs are kept in order; a refusal
   *  when the message cannot be held for one of its members. */
  private membersToOrder(conversationId: string, messages: readonly ChatMessage[], message: ChatMessage, members: ReturnType<typeof chatParticipants>,
    holdKey: string): string | string[] {
    const ordered: string[] = [];
    for (const member of members) {
      const waiting = waitingMessages(messages, member.id).get(message.id);
      // One elsewhere is asked through her server (askElsewhere).
      if (!waiting || !this.chat.host.runsHere(member) || this.chat.turnQueue.waitsForPlace(waiting.runId)) continue;
      const kept = this.orders.get(`${conversationId}:${member.id}`);
      // Out of the CLI, behind a goal she made of a message before it: held where it waits (waitForWriteTurn).
      if (kept?.isReleased && kept.runs.some((run) => run.runId === waiting.runId && run.waits)) continue;
      // A goal past its place waits for its CLI as it was handed over (runClaudeTurn).
      if (member.kind !== "claude-code" || !this.chat.activeRuns.waitingRunIds.has(waiting.runId) || message.metadata?.nativeCommand) return IN_ITS_OWN_QUEUE;
      if (kept && (kept.holdKey !== holdKey || kept.isReleased)) return ANOTHER_EDIT;
      ordered.push(member.id);
    }
    return ordered;
  }

  /** The member's messages from this one on, in the order they were sent (a second window's hold of the same
   *  message keeps the order it made). */
  private keepOrder(conversationId: string, participantId: string, messages: readonly ChatMessage[], messageId: string, holdKey: string): WriteOrder {
    const key = `${conversationId}:${participantId}`;
    const kept = this.orders.get(key);
    if (kept) return kept;
    const waiting = waitingMessages(messages, participantId);
    const from = messages.findIndex((item) => item.id === messageId);
    const order: WriteOrder = { holdKey, released: this.holds.get(holdKey)!.released, isReleased: false, runs: [] };
    for (const item of messages.slice(from)) {
      const runId = waiting.get(item.id)?.runId;
      if (!runId) continue;
      const { promise: done, resolve: finish } = deferredPromise<void>();
      order.runs.push({ runId, done, finish });
    }
    this.orders.set(key, order);
    this.watchRuns();
    void order.released.then(() => { order.isReleased = true; });
    void Promise.all([order.released, ...order.runs.map((run) => run.done)]).then(() => {
      if (this.orders.get(key) === order) this.orders.delete(key);
    });
    return order;
  }

  /** Takes the order's messages that are in the CLI's queue out of it, the last first, so the CLI, taking its queue
   *  from the front meanwhile, never takes a later one before an earlier one: false when a step took hers already
   *  (those it took are done; the rest are written again once the hold is let go). */
  private async withdraw(order: WriteOrder): Promise<boolean> {
    for (let index = order.runs.length - 1; index >= 0; index -= 1) {
      const run = order.runs[index]!;
      if (!this.inCli(run.runId)) continue;
      if (await this.withdrawRun(run.runId)) continue;
      for (const taken of order.runs.slice(0, index + 1)) taken.finish();
      return false;
    }
    return true;
  }

  private withdrawRun(runId: string): Promise<boolean> {
    const pending = this.withdrawing.get(runId) ?? this.withdrawables.get(runId)?.withdraw() ?? Promise.resolve(false);
    this.withdrawing.set(runId, pending);
    void pending.then(() => { if (this.withdrawing.get(runId) === pending) this.withdrawing.delete(runId); });
    return pending;
  }

  /** A run that ended is done in any order it was kept in, and nothing takes its message out any more. */
  private watchRuns(): void {
    if (this.watchingRuns) return;
    this.watchingRuns = true;
    this.chat.activeRuns.onParticipantRunSettled(({ runId }) => {
      this.withdrawables.delete(runId); this.sentNow.delete(runId);
      for (const order of this.orders.values()) order.runs.find((run) => run.runId === runId)?.finish();
    });
  }

  /** Its message is in its CLI now: written there, and the CLI has not returned it (taken out, or answered). */
  private inCli(runId: string): boolean {
    return this.chat.activeRuns.promptSentRunIds.has(runId) && !this.chat.activeRuns.cliReturnedRunIds.has(runId);
  }

  /** Held again (a second window): the same hold, its time counted anew; letting it go here would let the run go with the old text. */
  private hold(key: string): void {
    const held = this.holds.get(key);
    if (held) clearTimeout(held.timer);
    const fresh = deferredPromise<void>();
    const timer = setTimeout(() => this.release(key), EDIT_HOLD_MS);
    timer.unref?.();
    this.holds.set(key, { release: held?.release ?? fresh.resolve, released: held?.released ?? fresh.promise, timer });
  }

  private release(key: string): void {
    const hold = this.holds.get(key);
    if (!hold) return;
    this.holds.delete(key);
    clearTimeout(hold.timer);
    hold.release();
  }
}

async function untilAborted(wait: Promise<unknown>, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    signal?.addEventListener("abort", () => resolve(), { once: true });
    void wait.then(() => resolve());
  });
}
