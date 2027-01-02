import type { HubCard, HubTurn } from "../shared/hubOps";
import type { HubDevice, HubMachineWakeRequest, HubMachineStatus, HubPhoneScope } from "../shared/hubProtocol";
import { decodeMachineProgress, type MachineProgressFrame } from "../shared/machineProgress";
import { machineWakeRequest, webCryptoMachineWake, type MachineWakeSubtleCrypto } from "../shared/machineWakeRequest";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, Conversation, ReviewProgress } from "../shared/types";
import type { HubNotice } from "../main/services/hubStorage";
import type { StorageService } from "../main/services/storage";
import { handledMembersOf, mobileInterimPosts, phoneCombinedRequests, phoneTurnTiming, timelineAttachmentsFromMessage } from "../main/services/mobileTimeline";
import { answeredThroughGoOnLines, mainSessionParticipantId } from "../shared/mainSession";
import { timelinePlacedAt } from "../shared/timelineBottom";
import { chatInterimPostsOf } from "../shared/interimPosts";
import { phoneLiveOrder } from "../shared/liveReplyOrder";
import { replyCardsOfMessage, withReplyCardEvents } from "../shared/replyCards";
import { chatMessageVisualThreadRootId } from "../shared/chatParticipantRequestThreads";
import { compactingInTurn } from "../shared/chatRosterStatus";
import { isClaudeMember, phoneSessionsActivity } from "../shared/sessionsActivity";
import { runningReplyText } from "../shared/runningReply";

/**
 * What the hub works out for the phone, so that the phone needs no other
 * device to be awake: each running member's live progress, the notices a
 * phone is rung for, and the machines it can wake. The cards waiting for the
 * User are the server's own (hub_cards, HubOps).
 */

/** A run's live progress as the hub folded it from its author's frames. */
interface LiveRun {
  conversationId: string;
  streamId: string;
  sequence: number;
  progress: ReviewProgress;
  updatedAt: number;
}

/** Runs the hub keeps live progress for; the oldest are forgotten first. */
const LIVE_RUNS_MAX = 200;
/** A run that says nothing for this long is no longer shown as live. */
const LIVE_RUN_IDLE_MS = 30 * 60_000;
/** Text the phone is sent of a run's answer so far (its end). */
const LIVE_TEXT_TAIL_CHARS = 12_000;

export class HubProgress {
  private readonly runs = new Map<string, LiveRun>();

  constructor(private readonly now: () => number = Date.now) {}

  /** A progress frame, as the computer or a machine posted it. */
  noteFrame(frame: MachineProgressFrame): void {
    if (!frame || typeof frame.runId !== "string" || typeof frame.streamId !== "string" || typeof frame.conversationId !== "string" ||
        !Number.isSafeInteger(frame.sequence)) return;
    const current = this.runs.get(frame.runId);
    // Another stream of the same run (a restarted author) starts again from
    // its own first frame; a frame out of turn waits for the next base.
    const base = current && current.streamId === frame.streamId && frame.sequence === current.sequence + 1 ? current.progress : undefined;
    if (current && current.streamId === frame.streamId && frame.sequence <= current.sequence) return;
    let progress: ReviewProgress;
    try {
      progress = decodeMachineProgress(base, frame);
    } catch {
      // A frame whose base the hub missed: shown again from the next frame
      // that carries its whole text.
      return;
    }
    this.runs.delete(frame.runId);
    this.runs.set(frame.runId, { conversationId: frame.conversationId, streamId: frame.streamId, sequence: frame.sequence, progress, updatedAt: this.now() });
    while (this.runs.size > LIVE_RUNS_MAX) {
      const [oldest] = this.runs.keys();
      this.runs.delete(oldest);
    }
  }

  /** The run ended (its message settled in the hub's copy). */
  settle(runId: string): void {
    this.runs.delete(runId);
  }

  /** The live runs of one chat, newest progress each. */
  forConversation(conversationId: string): ReviewProgress[] {
    const now = this.now();
    const found: ReviewProgress[] = [];
    for (const [runId, run] of this.runs) {
      if (now - run.updatedAt > LIVE_RUN_IDLE_MS) {
        this.runs.delete(runId);
        continue;
      }
      if (run.conversationId === conversationId) found.push(run.progress);
    }
    return found;
  }
}

/** The chat with the approvals its devices settled on the server (each
 *  card's outcome): the server keeps no chat's approvals otherwise, and a
 *  turn's answered cards stand among its words and steps by them
 *  (replyCardsOfMessage). A copy; the chat's own approvals win. */
export function withSettledApprovals(conversation: Conversation, settled: readonly HubCard[]): Conversation {
  const own = Array.isArray(conversation.metadata.pendingAppToolApprovals) ? conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[] : [];
  const held = new Set(own.map((approval) => approval.id));
  const added = settled.flatMap((card) => {
    const approval = (card.outcome as { approval?: unknown } | undefined)?.approval;
    if (!approval || typeof approval !== "object" || held.has(card.cardId)) return [];
    return [{ ...(approval as ChatAppToolApproval), conversationId: conversation.id }];
  });
  if (added.length === 0) return conversation;
  return { ...conversation, metadata: { ...conversation.metadata, pendingAppToolApprovals: [...own, ...added] } };
}

/** The chat with the message each of its main session's replies answers
 *  (`answersMessageId`), where the line the reply went on from is not among
 *  these messages (a page starts after it, one message is read, the newest
 *  ones only): the line is read by id. Nothing can say it to the phone later,
 *  which is not sent those lines. A copy; the chat itself is not changed. */
export async function withAnsweredMessages(conversation: Conversation, readMessages: (ids: string[]) => Promise<ChatMessage[]>): Promise<Conversation> {
  const mainId = mainSessionParticipantId(conversation.metadata);
  if (!mainId) return conversation;
  const byId = new Map(conversation.messages.map((message) => [message.id, message]));
  const followed = new Set<string>();
  const lines: ChatMessage[] = [];
  let from = conversation.messages.filter((message) => message.role === "participant" && message.participantId === mainId);
  while (from.length > 0) {
    // A line can go on from another one: each is followed once.
    const sources = [...new Set(from.map((message) => message.metadata?.sourceMessageId))]
      .filter((id): id is string => typeof id === "string" && Boolean(id) && !followed.has(id));
    for (const id of sources) followed.add(id);
    const missing = sources.filter((id) => !byId.has(id));
    const read = (missing.length > 0 ? await readMessages(missing) : []).filter((message) => message.role === "system");
    lines.push(...read);
    from = [...read, ...sources.flatMap((id) => byId.get(id) ?? []).filter((message) => message.role === "system")];
  }
  if (lines.length === 0) return conversation;
  const all = [...lines, ...conversation.messages];
  return { ...conversation, messages: conversation.messages.map((message) => {
    const answersMessageId = message.participantId === mainId ? answeredThroughGoOnLines(all, message) : undefined;
    return answersMessageId ? { ...message, metadata: { ...message.metadata, answersMessageId } as ChatMessage["metadata"] } : message;
  }) };
}

/** The pending row a live run shows on the phone, built from the hub's copy
 *  and the progress the desktop and the machines report. */
export function liveTimelineEvents(conversation: Conversation, runs: ReviewProgress[]): Array<Record<string, unknown>> {
  const byRun = new Map(runs.map((progress) => [progress.runId, progress]));
  const events: Array<Record<string, unknown>> = [];
  for (const message of conversation.messages) {
    if (message.role !== "participant" || message.status !== "pending") continue;
    const runId = typeof message.metadata?.runId === "string" ? message.metadata.runId : undefined;
    const progress = runId ? byRun.get(runId) : undefined;
    const agent = progress?.agentProgress;
    const rawPartial = agent?.partialContent ?? "";
    const partial = rawPartial.trim();
    // The newest part of a long reply, cut where its words start: the phone
    // trims what it gets, and the pieces' offsets are in that text.
    const sent = partial ? partial.slice(-LIVE_TEXT_TAIL_CHARS).trimStart() : "";
    const content = sent ||
      agent?.remoteRunStatus?.label?.trim() || agent?.activity?.trim() ||
      runningReplyText(message.participantLabel);
    const mobileEventId = typeof message.metadata?.mobileEventId === "string" ? message.metadata.mobileEventId : undefined;
    const sourceMessageId = typeof message.metadata?.sourceMessageId === "string" && message.metadata.sourceMessageId ? message.metadata.sourceMessageId : undefined;
    const answersMessageId = answeredThroughGoOnLines(conversation.messages, message);
    // What the member posted so far in this turn is part of the running
    // reply (shared/interimPosts.ts), with the pictures they carry: a live
    // copy without them took them off the phone's row until the next page.
    const interimPosts = mobileInterimPosts(message);
    const attachments = interimPosts.length > 0 ? timelineAttachmentsFromMessage(message) : [];
    // Its steps so far, as their rows show them (short): the one live line
    // naming the step in progress opens to them, in either view (the User,
    // 2026-11-27).
    const steps = agent?.activityEvents ?? message.metadata?.activityEvents;
    const claude = isClaudeMember(conversation.metadata.participants, message.participantId);
    const activity = phoneSessionsActivity(steps, { claude, live: true });
    // Its words and steps in the order they came (the User, 2026-11-28), by
    // the text it sends: the newest part of a long reply, without the
    // whitespace around it.
    // Its answered cards among them, each where its turn asked it (replyCards.ts).
    const cards = replyCardsOfMessage(conversation, message.id);
    const order = phoneLiveOrder(sent, withReplyCardEvents(steps ?? [], cards), chatInterimPostsOf(message),
      { claude, offset: sent ? rawPartial.length - rawPartial.trimStart().length + partial.length - sent.length : 0 });
    events.push({
      id: message.id,
      role: "participant",
      ...(message.participantLabel ? { participantLabel: message.participantLabel } : {}),
      // With the run id, what a Stop names the turn on the server by.
      ...(message.participantId ? { participantId: message.participantId } : {}),
      ...(sourceMessageId ? { sourceMessageId } : {}),
      ...phoneCombinedRequests(message),
      ...(answersMessageId ? { answersMessageId } : {}),
      ...handledMembersOf(message),
      content,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(interimPosts.length > 0 ? { interimPosts } : {}),
      ...(activity ?? {}),
      ...(order ? { activityOrder: order } : {}),
      // Its text is where the run stands (a machine's status, the step in
      // progress), not words of the reply: the sessions view shows it as a
      // step, not as the reply's text.
      ...(!partial ? { liveStatus: true } : {}),
      // Its member compacts its context inside this turn: "Compacting", as on the desktop.
      ...(compactingInTurn(steps) ? { compacting: true } : {}),
      // Queued behind the member's turn before it, or when its own run began.
      ...phoneTurnTiming(message, agent?.remoteRunStatus ?? message.metadata?.remoteRunStatus),
      ...(timelinePlacedAt(message) !== message.createdAt ? { placedAt: timelinePlacedAt(message) } : {}),
      status: "pending",
      createdAt: message.createdAt,
      ...(runId ? { runId } : {}),
      messageId: message.id,
      ...(mobileEventId ? { mobileEventId } : {})
    });
  }
  return events;
}

/** Whether a phone's scope covers a chat. */
export function scopeCovers(scope: HubPhoneScope | undefined, conversationId: string): boolean {
  if (!scope) return false;
  return scope.scope === "device" || scope.conversationId === conversationId;
}

/** Where a tap on a notice lands: the message, and the thread it is shown
 *  in, by the rule the phone's timeline uses (mobileTimeline.ts). */
function noticeLanding(conversation: Conversation, messageId: string | undefined): Pick<HubNotice, "messageId" | "threadRootId"> {
  if (!messageId) return {};
  const message = conversation.messages.find((candidate) => candidate.id === messageId);
  const threadRootId = message ? chatMessageVisualThreadRootId(conversation, message) : undefined;
  return { messageId, ...(threadRootId && threadRootId !== messageId ? { threadRootId } : {}) };
}

/** A member's reply settled in the hub's copy: the notice a phone is shown. */
export function replyNotice(conversation: Conversation, message: ChatMessage): Omit<HubNotice, "seq"> {
  // Who, not what: the notification names the chat and the member; the text
  // is read in the app.
  const who = message.participantLabel?.trim() || "A member";
  return {
    conversationId: conversation.id,
    kind: "reply",
    title: conversation.title || "Chat",
    body: message.status === "error" ? `${who} stopped.` : `${who} replied.`,
    createdAt: new Date().toISOString(),
    ...noticeLanding(conversation, message.id)
  };
}

/** A member asks her to sign a paper, and no task's card says it: the notice a phone is shown. */
export function signNotice(conversation: Conversation, by: string): Omit<HubNotice, "seq"> {
  return { conversationId: conversation.id, kind: "approval", title: conversation.title || "Chat", body: `@${by} asks you to sign a paper.`, createdAt: new Date().toISOString(), ...noticeLanding(conversation, undefined) };
}

/** A card raised on the server for the User: the notice a phone is shown.
 *  Who asks, not what: the card is read in the app. */
export function cardNotice(conversation: Conversation, card: HubCard): Omit<HubNotice, "seq"> {
  const approval = (card.card as { approval?: ChatAppToolApproval }).approval;
  const participants = Array.isArray(conversation.metadata?.participants) ? conversation.metadata.participants as ChatParticipant[] : [];
  const handle = approval?.requesterHandle || participants.find((participant) => participant?.id === card.participantId)?.handle;
  const who = handle ? `@${handle.replace(/^@/, "")}` : "A member";
  // A choice waits under the message that asks it; a permission at the
  // chat's end, which is where the chat opens anyway.
  const asked = (card.card as { sourceMessageId?: unknown }).sourceMessageId;
  const choiceMessageId = card.cardKind === "choice" ? (typeof asked === "string" && asked ? asked : card.messageId) : undefined;
  return {
    conversationId: conversation.id,
    kind: "approval",
    title: conversation.title || "Chat",
    body: `${who} is waiting for your answer.`,
    createdAt: new Date().toISOString(),
    ...noticeLanding(conversation, choiceMessageId)
  };
}

/** Members a phone's message is for, as the phone resolved them, by home. */
export function phoneMessageHomes(conversation: Conversation, message: ChatMessage): string[] {
  const listed = (message.metadata as { deliveryTargets?: unknown } | undefined)?.deliveryTargets;
  const targets = Array.isArray(listed) ? listed.filter((id): id is string => typeof id === "string") : [];
  const participants = Array.isArray(conversation.metadata?.participants) ? conversation.metadata.participants as ChatParticipant[] : [];
  return [...new Set(targets.flatMap((id) => {
    const home = participants.find((participant) => participant?.id === id)?.homeMachineId;
    return typeof home === "string" && home ? [home] : [];
  }))];
}

/** The machines the members of these turns asked of them run on (a task's
 *  notice carries the turn that wakes its member). */
export function turnHomes(conversation: Conversation, turns: readonly Pick<HubTurn, "participantId" | "state">[]): string[] {
  const participants = Array.isArray(conversation.metadata?.participants) ? conversation.metadata.participants as ChatParticipant[] : [];
  return [...new Set(turns.filter((turn) => turn.state === "requested").flatMap((turn) => {
    const home = participants.find((participant) => participant?.id === turn.participantId)?.homeMachineId;
    return typeof home === "string" && home ? [home] : [];
  }))];
}

type WakeConfig = HubMachineWakeRequest["machines"][number];

/** How long a machine may leave work unread before the hub wakes it. */
export const HUB_WAKE_AFTER_MS = 30_000;
/** One start request per machine this often at most. */
const WAKE_MIN_INTERVAL_MS = 5 * 60_000;
/** AWS refused a start because the instance is still stopping (it stopped
 *  itself a moment ago): asked again this soon, and not counted as a try,
 *  for this long of such answers in a row; past that (an instance stuck
 *  stopping, or gone) it is an error like any other. */
const WAKE_WHILE_STOPPING_RETRY_MS = 30_000;
const WAKE_WHILE_STOPPING_GRACE_MS = 10 * 60_000;
/** A Wake from the phone is answered this often at most. */
const MANUAL_WAKE_MIN_INTERVAL_MS = 60_000;
/** Automatic starts for one piece of waiting work, at most, and how long
 *  work is waited for at all. */
const HUB_WAKES_PER_WORK_MAX = 3;
const HUB_WORK_WAIT_MAX_MS = 2 * 60 * 60_000;
const WAKE_CHECK_MS = 10_000;

/**
 * Starts a stopped AWS machine when work waits for it: work for one of its
 * members is on the server and the machine has not read its feed for a while.
 * The hub holds a key that can only start the User's tagged instances, given
 * by the owner desktop; the phone holds none and asks the hub instead.
 */
export class HubWaker {
  /** Work waiting per machine: since when, where in the feed, and how
   *  many times the hub started the machine for it. */
  private readonly waiting = new Map<string, { since: number; hubSeq: number; wakes: number }>();
  private readonly attempts = new Map<string, { at: number; manual: boolean; result: string; ok: boolean; stopping?: boolean; stoppingSince?: number }>();
  private checking = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly options: {
    storage: StorageService;
    fetchImpl?: typeof fetch;
    /** Local QA only: where the EC2 API is reached instead of AWS. */
    endpointOverride?: string;
    subtle?: MachineWakeSubtleCrypto;
    now?: () => number;
    log?: (event: string, payload: Record<string, unknown>) => void;
  }) {}

  start(): void {
    this.timer ??= setInterval(() => { void this.check().catch((error) => this.options.log?.("hub.wake.check-error", { message: error instanceof Error ? error.message : String(error) })); }, WAKE_CHECK_MS);
    this.timer.unref?.();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Work for a member homed on `machineId` landed at `hubSeq`. */
  noteWork(machineId: string, hubSeq: number): void {
    const current = this.waiting.get(machineId);
    if (!current) this.waiting.set(machineId, { since: this.now(), hubSeq, wakes: 0 });
    else current.hubSeq = Math.max(current.hubSeq, hubSeq);
  }

  private async configs(): Promise<Map<string, WakeConfig>> {
    const rows = await this.options.storage.hub().machineWake();
    const configs = new Map<string, WakeConfig>();
    for (const row of rows) {
      try {
        const config = JSON.parse(row.configJson) as WakeConfig;
        if (config.machineId === row.machineId) configs.set(row.machineId, config);
      } catch { /* an unreadable key is no key */ }
    }
    return configs;
  }

  private async machineDevices(): Promise<Map<string, HubDevice>> {
    return new Map((await this.options.storage.hub().devices())
      .filter((device) => device.role === "machine" && device.machineId)
      .map((device) => [device.machineId as string, device]));
  }

  /** Wakes the machines whose work has waited; forgets work they have read. */
  async check(): Promise<void> {
    // One pass at a time: a pass waits on AWS, and two would start a
    // machine twice.
    if (this.waiting.size === 0 || this.checking) return;
    this.checking = true;
    try {
      await this.checkNow();
    } finally {
      this.checking = false;
    }
  }

  private async checkNow(): Promise<void> {
    const devices = await this.machineDevices();
    // Where each machine read the server's feed (its work is placed there).
    const cursors = await this.options.storage.hubOps().cursorTimes();
    const configs = await this.configs();
    for (const [machineId, work] of [...this.waiting]) {
      const device = devices.get(machineId);
      const cursor = device ? cursors.get(device.deviceId) : undefined;
      // Read past the work: the machine is awake and has it.
      if (cursor && cursor.hubSeq >= work.hubSeq) {
        this.waiting.delete(machineId);
        continue;
      }
      const lastRead = cursor ? Date.parse(cursor.updatedAt) : 0;
      if (this.now() - work.since < HUB_WAKE_AFTER_MS || this.now() - lastRead < HUB_WAKE_AFTER_MS) continue;
      const config = configs.get(machineId);
      // A machine started this often for the same work that still does not
      // read it (an older runtime, a crash at start) is not started again
      // and again at the User's cost: new work, or the phone's Wake, tries.
      if (!config || work.wakes >= HUB_WAKES_PER_WORK_MAX || this.now() - work.since > HUB_WORK_WAIT_MAX_MS) {
        if (config) this.options.log?.("hub.wake.given-up", { machineId, wakes: work.wakes });
        this.waiting.delete(machineId);
        continue;
      }
      const result = await this.wake(config, false);
      if (result.attempted && !result.stopping) work.wakes += 1;
    }
  }

  /** The phone's Wake button: asks AWS now, unless it was just asked. */
  async wakeNow(machineId: string): Promise<{ ok: boolean; message: string }> {
    const config = (await this.configs()).get(machineId);
    if (!config) return { ok: false, message: "This server has no key to start that machine. Open Settings → Machines on your computer." };
    const { ok, message } = await this.wake(config, true);
    return { ok, message };
  }

  private async wake(config: WakeConfig, manual: boolean): Promise<{ ok: boolean; message: string; attempted: boolean; stopping?: boolean }> {
    const last = this.attempts.get(config.machineId);
    const interval = last?.stopping && !manual ? WAKE_WHILE_STOPPING_RETRY_MS : manual ? MANUAL_WAKE_MIN_INTERVAL_MS : WAKE_MIN_INTERVAL_MS;
    if (last && this.now() - last.at < interval) return { ok: last.ok, message: last.result, attempted: false };
    const at = this.now();
    let ok = false;
    let stopping = false;
    let stoppingSince: number | undefined;
    let message: string;
    try {
      const subtle = this.options.subtle ?? (globalThis.crypto?.subtle as unknown as MachineWakeSubtleCrypto);
      const signed = await machineWakeRequest({ action: "start", instanceId: config.instanceId, credentials: config.credentials, crypto: webCryptoMachineWake(subtle) });
      const url = this.options.endpointOverride ? this.options.endpointOverride : signed.url;
      const { host: _host, ...headers } = signed.headers;
      const response = await (this.options.fetchImpl ?? fetch)(url, {
        method: signed.method,
        // The host is the URL's: fetch sets it, and it is what was signed.
        headers,
        body: signed.body,
        signal: AbortSignal.timeout(15_000)
      });
      const text = await response.text().catch(() => "");
      ok = response.ok;
      const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
      // Still stopping: started once it has stopped. An episode is such
      // answers in a row; one from long before starts anew.
      const episode = last?.stoppingSince !== undefined && at - last.at <= WAKE_WHILE_STOPPING_GRACE_MS ? last.stoppingSince : at;
      // AWS accepts a start of an instance that has not stopped yet (still
      // running while its machine stops, reading nothing): the same wait.
      const previous = /<previousState>[\s\S]*?<name>([^<]+)<\/name>/.exec(text)?.[1];
      const notStoppedYet = response.ok && !manual && (previous === "running" || previous === "pending" || previous === "stopping");
      stoppingSince = (!response.ok && code === "IncorrectInstanceState") || notStoppedYet ? episode : undefined;
      stopping = stoppingSince !== undefined && at - stoppingSince <= WAKE_WHILE_STOPPING_GRACE_MS;
      message = response.ok && !stopping ? "Starting the machine."
        : notStoppedYet ? "The machine is still stopping; it is started once it has stopped."
        : stopping ? (manual ? "The machine is still stopping. Press Wake again in a minute." : "The machine is still stopping; it is started once it has stopped.")
          : `AWS refused to start the machine (${response.status}${code ? `: ${code}` : ""}).`;
    } catch (error) {
      message = `The machine could not be started: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.attempts.set(config.machineId, { at, manual, result: message, ok, ...(stopping ? { stopping } : {}), ...(stoppingSince !== undefined ? { stoppingSince } : {}) });
    await this.options.storage.hub().noteMachineWakeAttempt(config.machineId, new Date(at).toISOString(), message).catch(() => undefined);
    this.options.log?.("hub.wake.attempt", { machineId: config.machineId, manual, ok, message });
    return { ok, message, attempted: true, ...(stopping ? { stopping } : {}) };
  }

  /** What the phone shows about each machine. */
  async status(): Promise<HubMachineStatus[]> {
    const devices = await this.machineDevices();
    // When each machine last read the server's feed.
    const cursors = await this.options.storage.hubOps().cursorTimes();
    const configs = await this.configs();
    return [...devices.entries()].map(([machineId, device]) => {
      const cursor = cursors.get(device.deviceId);
      const attempt = this.attempts.get(machineId);
      const work = this.waiting.get(machineId);
      // Still stopping counts: it is started once it has stopped.
      const waking = Boolean(work && attempt && (attempt.ok || attempt.stopping) && attempt.at >= work.since && (!cursor || Date.parse(cursor.updatedAt) < attempt.at));
      return {
        machineId,
        name: device.name,
        ...(cursor ? { lastSeenAt: cursor.updatedAt } : {}),
        waking,
        ...(attempt && !attempt.ok && !attempt.stopping ? { wakeError: attempt.result } : {}),
        canWake: configs.has(machineId)
      };
    });
  }
}
