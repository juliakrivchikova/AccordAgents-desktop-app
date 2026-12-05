import { chatParticipantHome } from "../../shared/chatParticipantHome";
import type { ChatMessage, ChatParticipant, Conversation } from "../../shared/types";
import {
  USAGE_DAILY_ACTIVE,
  USAGE_FIRST_TURN_OUTCOME,
  USAGE_PROVIDER_FAMILIES,
  usageDailyActiveAttributes,
  usageFirstTurnOutcomeAttributes,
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
  isUsageDay,
  usageDaysSinceBucket,
  usageTurnDuration,
  usageTurnResult,
  usageUtcDay,
  type UsageTurnResult
} from "../../shared/usageTurns";
import {
  USAGE_DAILY_PERIOD_MAX_MS, USAGE_DAILY_SETTLE_MS, USAGE_SWEPT_TURN_GRACE_MS, USAGE_TURN_LOOKBACK_MS
} from "./usageDailyActivity";

/** How long the day's signal waits after an attempt that could not read the
 *  period or send, before the next use tries again (a chat update is a use,
 *  and comes many times a second while a member streams). */
export const USAGE_DAILY_RETRY_MS = 10 * 60_000;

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
  readDailyActivity(since: string, until: string): Promise<UsageDailyActivity>;
  quitting(): boolean;
  now(): Date;
  save(): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/**
 * The daily signal (daily_active: once per UTC day the app is used, with
 * what happened since the one before) and the outcomes of the first turns
 * answering the User (first_turn_outcome: replied, failed and why, stopped,
 * or interrupted, for the first USAGE_FIRST_TURN_ATTEMPTS turns before the
 * first reply).
 */
export class UsageDailySignals {
  private dailyReading = false;
  /** No new attempt at the day's signal before then (ms). */
  private dailyRetryAt = 0;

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
   *  that started or ended. */
  observe(conversation: Pick<Conversation, "metadata"> & { messages?: ReadonlyArray<ChatMessage> }, messages: ReadonlyArray<ChatMessage> | undefined): void {
    if (!messages) return;
    this.observeUserMessages(messages);
    this.observeFirstTurns(conversation, messages);
  }

  /** Tells the first turns that ended where no reply of theirs could tell
   *  it: at a start, those the app closed under (quit, crashed, the computer
   *  went off) and how the quit saw them end; and a reply swept as still
   *  running whose run's own result did not come in time. Turns still
   *  listed once the first reply came are no first turns. */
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
      if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS || turns.reported.includes(turn.id) || (replyReached && !turn.outcome) ||
          (!turn.local && !turn.endedAt && !turn.outcome && Date.parse(turn.startedAt) < expired)) {
        turns.pending = turns.pending.filter((pending) => pending !== turn);
        changed = true;
        continue;
      }
      const sweptLongAgo = turn.endedAt !== undefined && now - Date.parse(turn.endedAt) >= USAGE_SWEPT_TURN_GRACE_MS;
      if (!turn.outcome && !sweptLongAgo && !(atStart && turn.local)) continue;
      const result = turn.outcome ?? { outcome: "interrupted" as const };
      const ended = Date.parse(turn.endedAt ?? turn.aliveAt ?? "");
      if (!this.sendFirstTurn(turns, turn.id, result, turn.family, ended - Date.parse(turn.startedAt))) break;
      changed = true;
    }
    if (changed) this.host.save();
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

  private observeFirstTurns(conversation: Pick<Conversation, "metadata"> & { messages?: ReadonlyArray<ChatMessage> }, messages: ReadonlyArray<ChatMessage>): void {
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
        if (!known && message.metadata?.hiddenFromTimeline !== true && trackTurn(turns, message, memberOf(message))) changed = true;
        continue;
      }
      const read = usageTurnResult(usageTurnMessage(message));
      if (!read) {
        // Not an end: it goes on in another reply, or waits for its
        // background work.
        if (known) {
          turns.pending = turns.pending.filter((turn) => turn !== known);
          changed = true;
        }
        continue;
      }
      const swept = message.metadata?.staleRunRecovery;
      const quitting = this.host.quitting();
      if (quitting || swept) {
        known ??= trackTurn(turns, message, memberOf(message));
        if (!known) continue;
        if (quitting) {
          // Seen as the app quits: told at the next start, not while the app
          // goes. A reply or a failure as it is; a turn the quit cut short
          // (its reply keeps what the member wrote, as after a Stop) as
          // interrupted.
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
      if (!this.sendFirstTurn(turns, message.id, result, family, turnEndedAt(startedAt, message, fallback) - Date.parse(startedAt))) break;
      changed = true;
      // After the first reply the turns still running are no first turns.
      if (result.outcome === "replied" || turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) break;
    }
    if (changed && this.host.record() === record) {
      record.firstTurns = turns;
      this.host.save();
    }
  }

  /** Sends one first turn's outcome; false when reports are off. The first
   *  reply ends the list: the turns still running end after it. */
  private sendFirstTurn(turns: UsageFirstTurns, id: string, result: UsageTurnResult, family: UsageProviderFamily | undefined, durationMs: number): boolean {
    const duration = usageTurnDuration(durationMs);
    if (!this.host.send(USAGE_FIRST_TURN_OUTCOME, usageFirstTurnOutcomeAttributes(this.host.context(), {
      turn_outcome: result.outcome,
      ...(result.failureKind ? { failure_kind: result.failureKind } : {}),
      ...(duration ? { turn_duration: duration } : {}),
      ...(family ? { provider_family: family } : {}),
      attempt: turns.reported.length + 1
    }))) return false;
    turns.reported.push(id);
    turns.pending = result.outcome === "replied" ? [] : turns.pending.filter((turn) => turn.id !== id);
    return true;
  }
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
      pending.push({
        id: turn.id,
        startedAt,
        ...((USAGE_PROVIDER_FAMILIES as readonly unknown[]).includes(turn.family) ? { family: turn.family } : {}),
        local: turn.local !== false,
        ...(endedAt ? { endedAt } : {}),
        ...(outcome ? { outcome } : {}),
        ...(aliveAt ? { aliveAt } : {})
      });
    }
    record.firstTurns = { reported, pending: pending.slice(0, USAGE_FIRST_TURN_ATTEMPTS) };
  }
  return record;
}
