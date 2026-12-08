import { chatParticipantHome } from "../../shared/chatParticipantHome";
import { mainSessionParticipantId } from "../../shared/mainSession";
import type { ChatMessage, ChatParticipant, Conversation, ReviewProgress } from "../../shared/types";
import {
  USAGE_ASSISTANT_ROLE_ID,
  USAGE_DAILY_ACTIVE,
  USAGE_FIRST_TURN_OUTCOME,
  USAGE_FIRST_TURN_WAITING,
  USAGE_PROVIDER_FAMILIES,
  usageDailyActiveAttributes,
  usageFirstTurnOutcomeAttributes,
  usageFirstTurnWaitingAttributes,
  usageProviderFamily,
  type UsageDailyActivity,
  type UsageProviderFamily,
  type UsageSignalAttributes,
  type UsageSignalContext,
  type UsageSignalName
} from "../../shared/usageSignals";
import {
  USAGE_FAILURE_KINDS,
  USAGE_FIRST_TURN_ATTEMPTS,
  USAGE_FIRST_TURN_WAITING_MARKS,
  USAGE_FIRST_TURN_WAITING_MARK_MS,
  USAGE_WAITING_FOR,
  isUsageDay,
  usageDaysSinceBucket,
  usageFailureKind,
  usageTurnDuration,
  usageTurnResult,
  usageUtcDay,
  type UsageFailureKind,
  type UsageFirstTurnWaitingMark,
  type UsageTurnResult,
  type UsageWaitingFor
} from "../../shared/usageTurns";
import {
  USAGE_DAILY_PERIOD_MAX_MS, USAGE_DAILY_SETTLE_MS, USAGE_SWEPT_TURN_GRACE_MS, USAGE_TURN_LOOKBACK_MS
} from "./usageDailyActivity";
import { usageProgressShowsOutput, usageTurnWaitingFor } from "./usageFirstTurnLive";

/** How long the day's signal waits after an attempt that could not read the
 *  period or send, before the next use tries again (a chat update is a use,
 *  and comes many times a second while a member streams). */
export const USAGE_DAILY_RETRY_MS = 10 * 60_000;

/** How long a send that failed waits for its empty chat to be put away
 *  (New chat does it at once) before it is no first turn that did not start. */
const USAGE_SEND_FAILURE_KEEP_MS = 60_000;

/** A turn answering the User, before the first reply, not told yet. */
interface UsageFirstTurnPending {
  /** Its reply's message id. */
  id: string;
  startedAt: string;
  family?: UsageProviderFamily;
  /** It runs on this computer: a start that finds it still listed knows the
   *  app closed under it (a machine's turn goes on without the app). */
  local: boolean;
  /** When it ended as the app quit, or was swept as still running (its run's
   *  own result may still replace the sweep). */
  endedAt?: string;
  /** How it ended, as seen while the app quit: told at the next start. */
  outcome?: UsageTurnResult;
  /** The app still ran with it then (all a crash leaves). */
  aliveAt?: string;
  /** What it waited for on a card when last seen running (told with it if
   *  it is interrupted); frozen once the app quits. */
  waitingFor?: UsageWaitingFor;
  /** The marks first_turn_waiting was sent at for it. */
  waitingTold?: UsageFirstTurnWaitingMark[];
  /** Its outcome went as the app quit, as this attempt (it is among the
   *  reported). Listed until the quit knows the record left the computer;
   *  if it never knew, the next start sends it again. */
  quitAttempt?: number;
}

/** A first turn running in this launch: what only this launch knows of it. */
interface UsageLiveTurn {
  conversationId?: string;
  participantId?: string;
  runId?: string;
  /** Its member has shown something: text or a step of its work. */
  outputSeen: boolean;
  timers: Array<ReturnType<typeof setTimeout>>;
}

/** What the quit sent of the first turns it ended, and whether it left. */
export interface UsageQuitDelivery {
  sent: number;
  delivered: boolean;
  ms: number;
}

interface UsageFirstTurns {
  /** The replies whose outcome went, in order (at most
   *  USAGE_FIRST_TURN_ATTEMPTS). */
  reported: string[];
  pending: UsageFirstTurnPending[];
}

/** What this part keeps in the installation's usage record
 *  (usage-milestones.json). */
export interface UsageDailyRecord {
  /** The UTC day the last daily signal went for, and where the period it
   *  counted ended: the next one counts from there. */
  dailyDay?: string;
  dailyCountedTo?: string;
  /** The turns answering the User before the first reply. */
  firstTurns?: UsageFirstTurns;
}

/** What it is given by UsageMilestones, which owns the record. */
export interface UsageDailyHost {
  /** The record while reports are on and its history is read; undefined
   *  otherwise (the same object as long as reports stay on). */
  record(): UsageDailyRecord | undefined;
  /** An existing installation's history is being read: nothing goes yet. */
  historyPending(): boolean;
  firstReplyReached(): boolean;
  /** Where counting starts (a minute before the first launch, or when
   *  reports came back on). */
  countingSince(): string | undefined;
  context(): UsageSignalContext;
  send(name: UsageSignalName, attributes: UsageSignalAttributes): boolean;
  /** Waits until what was handed to the reporting SDK has left the computer
   *  (or is kept by the SDK to send later); false when not in time. */
  flush(timeoutMs: number): Promise<boolean>;
  /** A window of the app is the one in front. */
  windowInFront(): boolean;
  /** When first_turn_waiting goes, after a turn's start (QA shortens them). */
  waitingMarksMs(): Readonly<Record<UsageFirstTurnWaitingMark, number>>;
  readDailyActivity(since: string, until: string): Promise<UsageDailyActivity>;
  quitting(): boolean;
  now(): Date;
  save(): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/**
 * The daily signal (daily_active: once per UTC day the app is used, with
 * what happened since the one before) and the first turns answering the User
 * (the first USAGE_FIRST_TURN_ATTEMPTS before the first reply): how each
 * ended (first_turn_outcome: replied, failed and why, stopped, interrupted,
 * or not started), and what one still running was doing 2 and 10 minutes
 * after it started (first_turn_waiting).
 */
export class UsageDailySignals {
  private dailyReading = false;
  /** No new attempt at the day's signal before then (ms). */
  private dailyRetryAt = 0;
  /** The first turns running in this launch, by their reply's id. */
  private readonly live = new Map<string, UsageLiveTurn>();
  /** Sends that failed, by chat: a chat put away empty right after is a
   *  first turn that did not start. */
  private readonly sendFailures = new Map<string, { at: number; failureKind: UsageFailureKind }>();

  constructor(private readonly host: UsageDailyHost) {}

  /** The app is in use (it started, its window came to the front, the User
   *  wrote): the day's signal goes, once per UTC day. */
  async noteUse(): Promise<void> {
    const record = this.host.record();
    if (!record || this.host.historyPending() || this.dailyReading) return;
    const now = this.host.now();
    const day = usageUtcDay(now);
    if (record.dailyDay === day || now.getTime() < this.dailyRetryAt) return;
    this.dailyReading = true;
    let failed = true;
    try {
      // The period ends a little before now, so a reply that ended just
      // before and is saved after the read counts next time.
      const until = new Date(now.getTime() - USAGE_DAILY_SETTLE_MS).toISOString();
      // Nothing from while reports were off, and at most one period.
      const since = latestMoment([record.dailyCountedTo, this.host.countingSince(), new Date(now.getTime() - USAGE_DAILY_PERIOD_MAX_MS).toISOString()]);
      const activity = await this.host.readDailyActivity(since, until);
      // Turned off, or the day's signal went, while it was read.
      if (this.host.record() !== record || record.dailyDay === day) {
        failed = false;
        return;
      }
      if (!this.host.send(USAGE_DAILY_ACTIVE, usageDailyActiveAttributes(this.host.context(), {
        day,
        days_since_last_active: usageDaysSinceBucket(record.dailyDay, day),
        ...activity
      }))) return;
      failed = false;
      record.dailyDay = day;
      record.dailyCountedTo = until;
      this.host.save();
    } catch (error) {
      this.host.log("usage.daily.read-failed", { message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.dailyReading = false;
      if (failed) this.dailyRetryAt = now.getTime() + USAGE_DAILY_RETRY_MS;
    }
  }

  /** The app still runs (a check every few minutes): a reply swept as still
   *  running whose run's own result never came is told, and a first turn of
   *  this computer's still running keeps the moment, so a crash that follows
   *  still tells how long the turn had run. */
  noteTurnsAlive(): void {
    this.reportEndedTurns(false);
    const record = this.host.record();
    const running = record?.firstTurns?.pending.filter((turn) => turn.local && !turn.endedAt) ?? [];
    if (running.length === 0 || this.host.historyPending() || this.host.quitting()) return;
    const stamp = this.host.now().toISOString();
    for (const turn of running) turn.aliveAt = stamp;
    this.host.save();
  }

  /** A chat update: a message the User wrote today is a use of the app on a
   *  new day (even with its window behind the others), and a first turn
   *  that started, waits on a card or ended. */
  observe(conversation: UsageObservedChat, messages: ReadonlyArray<ChatMessage> | undefined): void {
    if (!messages) return;
    this.observeUserMessages(messages);
    this.observeFirstTurns(conversation, messages);
  }

  /** A member's live progress: a first turn's member showed something. */
  observeProgress(progress: Pick<ReviewProgress, "agentProgress">): void {
    const id = progress.agentProgress?.messageId;
    const live = id ? this.live.get(id) : undefined;
    if (live && !live.outputSeen && usageProgressShowsOutput(progress)) live.outputSeen = true;
  }

  /** Tells the first turns that ended where no reply of theirs could tell
   *  it: at a start, those the app closed under (quit, crashed, the computer
   *  went off) and how the quit saw them end, and those the quit sent
   *  without knowing they left; and a reply swept as still running whose
   *  run's own result did not come in time. Turns still listed once the
   *  first reply came are no first turns. */
  reportEndedTurns(atStart: boolean): void {
    const record = this.host.record();
    const turns = record?.firstTurns;
    if (!record || !turns || turns.pending.length === 0 || this.host.historyPending() || this.host.quitting()) return;
    const replyReached = this.host.firstReplyReached();
    const now = this.host.now().getTime();
    // A machine's turn whose end never came (its machine went away) stops
    // taking a place once no turn could still run.
    const expired = now - USAGE_TURN_LOOKBACK_MS;
    let changed = false;
    for (const turn of [...turns.pending]) {
      if (!turns.pending.includes(turn)) continue;
      if (turn.quitAttempt !== undefined) {
        // Sent as the app quit, and the quit never knew it left: once more,
        // as the same attempt. While the app runs on (its quit was
        // cancelled) it waits for the next start or the next quit.
        if (!atStart || !turn.outcome) continue;
        if (!this.sendFirstTurn(turns, turn, turn.outcome, turn.family, durationOf(turn), turn.quitAttempt)) break;
        changed = true;
        continue;
      }
      if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS || turns.reported.includes(turn.id) || (replyReached && !turn.outcome) ||
          (!turn.local && !turn.endedAt && !turn.outcome && Date.parse(turn.startedAt) < expired)) {
        this.dropTurn(turns, turn);
        changed = true;
        continue;
      }
      const sweptLongAgo = turn.endedAt !== undefined && now - Date.parse(turn.endedAt) >= USAGE_SWEPT_TURN_GRACE_MS;
      if (!turn.outcome && !sweptLongAgo && !(atStart && turn.local)) continue;
      const result = turn.outcome ?? { outcome: "interrupted" as const };
      if (!this.sendFirstTurn(turns, turn, result, turn.family, durationOf(turn))) break;
      changed = true;
    }
    if (changed) this.host.save();
  }

  /**
   * The app quits (its turns were ended): the first turns it saw end go now,
   * not at the next start, and the quit waits up to `timeoutMs` for them to
   * leave the computer. Those it knows left are done; the rest stay listed
   * and go again at the next start, as the same attempt.
   */
  async deliverQuitSignals(timeoutMs: number): Promise<UsageQuitDelivery> {
    const started = Date.now();
    const record = this.host.record();
    const turns = record?.firstTurns;
    if (!record || !turns || this.host.historyPending()) return { sent: 0, delivered: true, ms: 0 };
    let sent = 0;
    for (const turn of [...turns.pending]) {
      if (!turns.pending.includes(turn) || !turn.outcome || turn.quitAttempt !== undefined || turns.reported.includes(turn.id)) continue;
      if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) break;
      const attempt = turns.reported.length + 1;
      if (!this.host.send(USAGE_FIRST_TURN_OUTCOME, this.outcomeAttributes(turn.outcome, turn.family, durationOf(turn), attempt, turn.waitingFor))) break;
      turns.reported.push(turn.id);
      turn.quitAttempt = attempt;
      sent += 1;
      this.forget(turn.id);
      if (turn.outcome.outcome === "replied") {
        // The first reply: the turns still listed that the quit did not
        // send are no first turns.
        turns.pending = turns.pending.filter((pending) => pending.quitAttempt !== undefined);
        break;
      }
    }
    // Nothing left to say about turns that waited for a place.
    if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) turns.pending = turns.pending.filter((pending) => pending.quitAttempt !== undefined);
    const waiting = turns.pending.filter((turn) => turn.quitAttempt !== undefined);
    if (waiting.length === 0) return { sent, delivered: true, ms: Date.now() - started };
    this.host.save();
    const delivered = await this.host.flush(timeoutMs).catch(() => false);
    if (delivered && this.host.record() === record) {
      turns.pending = turns.pending.filter((turn) => !waiting.includes(turn));
      this.host.save();
    }
    return { sent, delivered, ms: Date.now() - started };
  }

  /** Sending a message failed (not a Stop): if its chat is put away empty
   *  right after (New chat does it), it is a first turn that did not start. */
  noteSendFailed(conversationId: string, error: unknown): void {
    if (!this.host.record() || this.host.firstReplyReached()) return;
    const now = this.host.now().getTime();
    for (const [id, failure] of this.sendFailures) {
      if (now - failure.at > USAGE_SEND_FAILURE_KEEP_MS) this.sendFailures.delete(id);
    }
    this.sendFailures.set(conversationId, { at: now, failureKind: usageFailureKind(error instanceof Error ? error.message : String(error)) });
  }

  /** A chat was put away because nothing was said in it: after a failed send,
   *  its message never started a turn. */
  noteEmptyChatArchived(conversation: Pick<Conversation, "id" | "metadata">): void {
    const failure = this.sendFailures.get(conversation.id);
    this.sendFailures.delete(conversation.id);
    if (!failure || this.host.now().getTime() - failure.at > USAGE_SEND_FAILURE_KEEP_MS) return;
    const record = this.host.record();
    if (!record || this.host.historyPending() || this.host.firstReplyReached()) return;
    const turns = record.firstTurns ?? { reported: [], pending: [] };
    const id = `not-started:${conversation.id}`;
    if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS || turns.reported.includes(id)) return;
    if (!this.host.send(USAGE_FIRST_TURN_OUTCOME, this.outcomeAttributes(
      { outcome: "not_started", failureKind: failure.failureKind }, chatMemberFamily(conversation), Number.NaN, turns.reported.length + 1
    ))) return;
    turns.reported.push(id);
    if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) {
      for (const turn of turns.pending.filter((pending) => pending.quitAttempt === undefined)) this.dropTurn(turns, turn);
    }
    record.firstTurns = turns;
    this.host.save();
  }

  /** Reports stopped: nothing more is told from this launch. */
  stop(): void {
    for (const id of [...this.live.keys()]) this.forget(id);
    this.sendFailures.clear();
  }

  private observeUserMessages(messages: ReadonlyArray<ChatMessage>): void {
    const record = this.host.record();
    if (!record) return;
    const now = this.host.now();
    const day = usageUtcDay(now);
    if (record.dailyDay === day || now.getTime() < this.dailyRetryAt) return;
    const dayStart = Date.parse(`${day}T00:00:00.000Z`);
    if (messages.some((message) => message.role === "user" && Date.parse(message.createdAt) >= dayStart)) {
      void this.noteUse();
    }
  }

  private observeFirstTurns(conversation: UsageObservedChat, messages: ReadonlyArray<ChatMessage>): void {
    const record = this.host.record();
    if (!record || this.host.historyPending() || this.host.firstReplyReached()) return;
    const turns = record.firstTurns ?? { reported: [], pending: [] };
    if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) return;
    const since = this.host.countingSince();
    const sinceMs = since ? Date.parse(since) : Number.NaN;
    const participants = Array.isArray(conversation.metadata?.participants) ? conversation.metadata.participants : [];
    const memberOf = (message: ChatMessage) => participants.find((member) => member?.id === message.participantId);
    const now = this.host.now().getTime();
    let changed = false;
    for (const message of messages) {
      if (message.role !== "participant" || turns.reported.includes(message.id)) continue;
      // A reply copied from the User's server (made before this installation
      // reported) is not a first turn here.
      if (!(Date.parse(message.createdAt) >= sinceMs) || !answersUser(message, messages, conversation.messages)) continue;
      let known = turns.pending.find((turn) => turn.id === message.id);
      if (message.status === "pending") {
        if (!known && message.metadata?.hiddenFromTimeline !== true) {
          known = trackTurn(turns, message, memberOf(message));
          if (known) changed = true;
        }
        if (known && !known.outcome && !known.endedAt) this.follow(known, message, conversation.id);
        continue;
      }
      const read = usageTurnResult(usageTurnMessage(message));
      if (!read) {
        // Not an end: it goes on in another reply, or waits for its
        // background work.
        if (known) {
          this.dropTurn(turns, known);
          changed = true;
        }
        continue;
      }
      const swept = message.metadata?.staleRunRecovery;
      const quitting = this.host.quitting();
      if (quitting || swept) {
        known ??= trackTurn(turns, message, memberOf(message));
        if (!known) continue;
        this.forget(known.id);
        if (quitting) {
          // Seen as the app quits: the quit sends it once its turns have all
          // ended (deliverQuitSignals), else the next start does. A reply or
          // a failure as it is; a turn the quit cut short (its reply keeps
          // what the member wrote, as after a Stop) as interrupted.
          known.outcome = read.outcome === "replied" || read.outcome === "failed" ? read : { outcome: "interrupted" };
          known.endedAt = new Date(turnEndedAt(known.startedAt, message, known.endedAt ? Date.parse(known.endedAt) : now)).toISOString();
        } else if (!known.endedAt) {
          // Swept as still running: its run's own result may still replace
          // the sweep; interrupted if it does not come in time
          // (reportEndedTurns).
          const sweptAt = swept?.at;
          known.endedAt = sweptAt && Number.isFinite(Date.parse(sweptAt)) ? sweptAt : new Date(now).toISOString();
        }
        changed = true;
        continue;
      }
      const result = known?.outcome ?? read;
      const startedAt = known?.startedAt ?? message.metadata?.turnStartedAt ?? message.createdAt;
      const fallback = known?.endedAt ? Date.parse(known.endedAt) : result.outcome === "interrupted" ? Date.parse(known?.aliveAt ?? "") : now;
      const member = memberOf(message);
      const family = (member ? usageProviderFamily(member) : undefined) ?? known?.family;
      if (!this.sendFirstTurn(turns, known ?? message.id, result, family, turnEndedAt(startedAt, message, fallback) - Date.parse(startedAt))) break;
      changed = true;
      // After the first reply the turns still running are no first turns.
      if (result.outcome === "replied" || turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) break;
    }
    if (this.refreshWaiting(turns, conversation)) changed = true;
    if (changed && this.host.record() === record) {
      record.firstTurns = turns;
      this.host.save();
    }
  }

  /** A first turn running in this launch: its member and run, whether it
   *  shows text yet, and the moments first_turn_waiting goes (marks already
   *  past when it is first seen are not sent late). */
  private follow(turn: UsageFirstTurnPending, message: ChatMessage, conversationId: string | undefined): void {
    let live = this.live.get(turn.id);
    if (!live) {
      live = { outputSeen: false, timers: [] };
      this.live.set(turn.id, live);
      const marks = this.host.waitingMarksMs();
      const started = Date.parse(turn.startedAt);
      const now = this.host.now().getTime();
      for (const mark of USAGE_FIRST_TURN_WAITING_MARKS) {
        const delay = started + marks[mark] - now;
        if (turn.waitingTold?.includes(mark) || !Number.isFinite(delay) || delay < 0) continue;
        const timer = setTimeout(() => this.tellWaiting(turn.id, mark), delay);
        timer.unref?.();
        live.timers.push(timer);
      }
    }
    if (conversationId) live.conversationId = conversationId;
    if (message.participantId) live.participantId = message.participantId;
    if (typeof message.metadata?.runId === "string") live.runId = message.metadata.runId;
    if (typeof message.content === "string" && message.content.trim()) live.outputSeen = true;
  }

  /** Whether a card holds a first turn of this chat, read again on each of
   *  its updates (not while the app quits: the quit ends the cards with the
   *  turns, and a turn it interrupts says what it waited for before). */
  private refreshWaiting(turns: UsageFirstTurns, conversation: UsageObservedChat): boolean {
    if (this.live.size === 0 || !conversation.id || this.host.quitting()) return false;
    let changed = false;
    for (const turn of turns.pending) {
      const live = this.live.get(turn.id);
      if (!live || live.conversationId !== conversation.id || !live.participantId || turn.outcome || turn.endedAt) continue;
      const waitingFor = usageTurnWaitingFor(
        { participantId: live.participantId, startedAt: turn.startedAt, ...(live.runId ? { runId: live.runId } : {}) },
        conversation.metadata?.pendingAppToolApprovals,
        conversation.messages
      );
      if ((turn.waitingFor ?? "none") === waitingFor) continue;
      turn.waitingFor = waitingFor;
      changed = true;
    }
    return changed;
  }

  /** A first turn still running at one of its marks: what it is doing. A
   *  timer the computer's sleep held back says the latest mark the turn has
   *  really passed, and the earlier one is not told late. Once three first
   *  turns are told, the ones still running are not among them. */
  private tellWaiting(id: string, timerMark: UsageFirstTurnWaitingMark): void {
    const live = this.live.get(id);
    const record = this.host.record();
    const turns = record?.firstTurns;
    const turn = turns?.pending.find((pending) => pending.id === id);
    if (!live || !record || !turns || !turn || turn.outcome || turn.endedAt || turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS ||
        this.host.historyPending() || this.host.firstReplyReached() || this.host.quitting()) return;
    const marks = this.host.waitingMarksMs();
    const elapsedMs = this.host.now().getTime() - Date.parse(turn.startedAt);
    const passed = USAGE_FIRST_TURN_WAITING_MARKS.filter((mark) => mark === timerMark || elapsedMs >= marks[mark]);
    const mark = passed[passed.length - 1];
    if (!mark || turn.waitingTold?.includes(mark)) return;
    const waitingFor = turn.waitingFor ?? "none";
    if (!this.host.send(USAGE_FIRST_TURN_WAITING, usageFirstTurnWaitingAttributes(this.host.context(), {
      elapsed: mark,
      turn_state: waitingFor === "none" ? "working" : "waiting_for_user",
      waiting_for: waitingFor,
      output_seen: live.outputSeen,
      window_in_front: this.host.windowInFront(),
      ...(turn.family ? { provider_family: turn.family } : {})
    }))) return;
    turn.waitingTold = [...new Set([...(turn.waitingTold ?? []), ...passed])];
    this.host.save();
  }

  /** A first turn's outcome as it is sent. */
  private outcomeAttributes(result: UsageTurnResult, family: UsageProviderFamily | undefined, durationMs: number, attempt: number, waitingFor?: UsageWaitingFor): UsageSignalAttributes {
    const duration = usageTurnDuration(durationMs);
    return usageFirstTurnOutcomeAttributes(this.host.context(), {
      turn_outcome: result.outcome,
      ...(result.failureKind ? { failure_kind: result.failureKind } : {}),
      ...(duration ? { turn_duration: duration } : {}),
      ...(family ? { provider_family: family } : {}),
      ...(result.outcome === "interrupted" ? { waiting_for: waitingFor ?? "none" } : {}),
      attempt
    });
  }

  /** Sends one first turn's outcome; false when reports are off. The first
   *  reply ends the list: the turns still running end after it (those the
   *  quit sent stay until they are known to have left). `attempt` is given
   *  for one the quit sent already. */
  private sendFirstTurn(turns: UsageFirstTurns, turn: UsageFirstTurnPending | string, result: UsageTurnResult, family: UsageProviderFamily | undefined, durationMs: number, attempt?: number): boolean {
    const id = typeof turn === "string" ? turn : turn.id;
    const waitingFor = typeof turn === "string" ? undefined : turn.waitingFor;
    if (!this.host.send(USAGE_FIRST_TURN_OUTCOME, this.outcomeAttributes(result, family, durationMs, attempt ?? turns.reported.length + 1, waitingFor))) return false;
    if (attempt === undefined) turns.reported.push(id);
    this.forget(id);
    turns.pending = turns.pending.filter((pending) => pending.id !== id && (result.outcome !== "replied" || pending.quitAttempt !== undefined));
    // After the first reply, or once three are told, the turns still running
    // are no first turns.
    if (result.outcome === "replied" || turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) for (const liveId of [...this.live.keys()]) this.forget(liveId);
    return true;
  }

  /** A turn that is no first turn after all, or no longer one. */
  private dropTurn(turns: UsageFirstTurns, turn: UsageFirstTurnPending): void {
    turns.pending = turns.pending.filter((pending) => pending !== turn);
    this.forget(turn.id);
  }

  /** What this launch keeps of a first turn goes with it. */
  private forget(id: string): void {
    const live = this.live.get(id);
    if (!live) return;
    for (const timer of live.timers) clearTimeout(timer);
    this.live.delete(id);
  }
}

/** A chat update as the first turns read it. */
type UsageObservedChat = Pick<Conversation, "metadata"> & { id?: string; messages?: ReadonlyArray<ChatMessage> };

/** From a first turn's start to its end, as known. */
function durationOf(turn: UsageFirstTurnPending): number {
  return Date.parse(turn.endedAt ?? turn.aliveAt ?? "") - Date.parse(turn.startedAt);
}

/** The provider family a chat's first message goes to: its main session's,
 *  else that of the one member a person added. */
function chatMemberFamily(conversation: Pick<Conversation, "metadata">): UsageProviderFamily | undefined {
  const participants = (Array.isArray(conversation.metadata?.participants) ? conversation.metadata.participants : []) as ChatParticipant[];
  const mainId = mainSessionParticipantId(conversation.metadata);
  const main = mainId ? participants.find((member) => member?.id === mainId) : undefined;
  if (main) return usageProviderFamily(main);
  const added = participants.filter((member) => member && member.roleConfigId !== USAGE_ASSISTANT_ROLE_ID);
  return added.length === 1 ? usageProviderFamily(added[0]) : undefined;
}

/** Lists a turn answering the User (while fewer than
 *  USAGE_FIRST_TURN_ATTEMPTS are); undefined when there is no room. */
function trackTurn(turns: UsageFirstTurns, message: ChatMessage, member: ChatParticipant | undefined): UsageFirstTurnPending | undefined {
  if (turns.pending.length >= USAGE_FIRST_TURN_ATTEMPTS) return undefined;
  const family = member ? usageProviderFamily(member) : undefined;
  const turn: UsageFirstTurnPending = {
    id: message.id,
    startedAt: message.metadata?.turnStartedAt ?? message.createdAt,
    ...(family ? { family } : {}),
    local: !member || chatParticipantHome(member).kind === "this-machine"
  };
  turns.pending.push(turn);
  return turn;
}

/** When a turn ended: from its start and how long it worked, as its reply
 *  says; otherwise the moment given. */
function turnEndedAt(startedAt: string, message: ChatMessage, fallback: number): number {
  const worked = message.metadata?.workedMs;
  return typeof worked === "number" && worked >= 0 ? Date.parse(startedAt) + worked : fallback;
}

/** Whether a member's reply answers a message the User wrote (looked up in
 *  the update, then in the whole chat, newest first). */
function answersUser(message: ChatMessage, update: ReadonlyArray<ChatMessage>, all: ReadonlyArray<ChatMessage> | undefined): boolean {
  const sourceId = message.metadata?.sourceMessageId;
  if (!sourceId || message.metadata?.participantRequest) return false;
  const inUpdate = update.find((candidate) => candidate.id === sourceId);
  if (inUpdate) return inUpdate.role === "user";
  if (!all) return false;
  for (let index = all.length - 1; index >= 0; index -= 1) {
    if (all[index].id === sourceId) return all[index].role === "user";
  }
  return false;
}

/** A reply as usageTurnResult reads it. */
function usageTurnMessage(message: ChatMessage) {
  return {
    role: message.role,
    status: message.status,
    content: message.content,
    hidden: message.metadata?.hiddenFromTimeline === true,
    request: Boolean(message.metadata?.participantRequest),
    turnContinues: message.metadata?.turnContinues === true,
    terminalReason: message.metadata?.terminalReason,
    recovered: Boolean(message.metadata?.staleRunRecovery)
  };
}

/** The latest of some moments (ISO); the epoch when none is one. */
function latestMoment(moments: ReadonlyArray<string | undefined>): string {
  let latest = 0;
  for (const value of moments) {
    const at = value ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return new Date(latest).toISOString();
}

/** A stored outcome of a turn the quit saw end; undefined when malformed. */
function readTurnResult(value: unknown): UsageTurnResult | undefined {
  const stored = value as Partial<UsageTurnResult> | null | undefined;
  if (!stored || typeof stored !== "object") return undefined;
  if (stored.outcome === "failed") {
    const kind = USAGE_FAILURE_KINDS.find((known) => known === stored.failureKind) ?? "other";
    return { outcome: "failed", failureKind: kind };
  }
  return stored.outcome === "replied" || stored.outcome === "interrupted" ? { outcome: stored.outcome } : undefined;
}

/** This part's fields of a stored record; anything malformed is dropped. */
export function readUsageDailyRecord(parsed: { dailyDay?: unknown; dailyCountedTo?: unknown; firstTurns?: unknown }): UsageDailyRecord {
  const moment = (at: unknown) => (typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : undefined);
  const record: UsageDailyRecord = {};
  if (isUsageDay(parsed.dailyDay)) record.dailyDay = parsed.dailyDay;
  const countedTo = moment(parsed.dailyCountedTo);
  if (countedTo) record.dailyCountedTo = countedTo;
  const stored = parsed.firstTurns as { reported?: unknown; pending?: unknown } | null | undefined;
  if (stored && typeof stored === "object") {
    const reported = Array.isArray(stored.reported)
      ? stored.reported.filter((id): id is string => typeof id === "string").slice(0, USAGE_FIRST_TURN_ATTEMPTS)
      : [];
    const pending: UsageFirstTurnPending[] = [];
    for (const entry of Array.isArray(stored.pending) ? stored.pending : []) {
      const turn = entry as Partial<UsageFirstTurnPending> | null;
      const startedAt = moment(turn?.startedAt);
      if (!turn || typeof turn.id !== "string" || !startedAt) continue;
      const endedAt = moment(turn.endedAt);
      const outcome = readTurnResult(turn.outcome);
      const aliveAt = moment(turn.aliveAt);
      const waitingTold = Array.isArray(turn.waitingTold)
        ? USAGE_FIRST_TURN_WAITING_MARKS.filter((mark) => turn.waitingTold?.includes(mark))
        : [];
      const quitAttempt = typeof turn.quitAttempt === "number" && Number.isInteger(turn.quitAttempt) &&
        turn.quitAttempt >= 1 && turn.quitAttempt <= USAGE_FIRST_TURN_ATTEMPTS && outcome && reported.includes(turn.id)
        ? turn.quitAttempt
        : undefined;
      pending.push({
        id: turn.id,
        startedAt,
        ...((USAGE_PROVIDER_FAMILIES as readonly unknown[]).includes(turn.family) ? { family: turn.family } : {}),
        local: turn.local !== false,
        ...(endedAt ? { endedAt } : {}),
        ...(outcome ? { outcome } : {}),
        ...(aliveAt ? { aliveAt } : {}),
        ...((USAGE_WAITING_FOR as readonly unknown[]).includes(turn.waitingFor) ? { waitingFor: turn.waitingFor } : {}),
        ...(waitingTold.length > 0 ? { waitingTold } : {}),
        ...(quitAttempt !== undefined ? { quitAttempt } : {})
      });
    }
    record.firstTurns = { reported, pending: pending.slice(0, USAGE_FIRST_TURN_ATTEMPTS) };
  }
  return record;
}
