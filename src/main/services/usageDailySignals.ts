import { chatParticipantHome } from "../../shared/chatParticipantHome";
import type { ChatMessage, Conversation } from "../../shared/types";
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
  USAGE_FIRST_TURN_ATTEMPTS,
  isUsageDay,
  usageDaysSinceBucket,
  usageTurnDuration,
  usageTurnResult,
  usageUtcDay,
  type UsageTurnResult
} from "../../shared/usageTurns";
import { USAGE_DAILY_PERIOD_MAX_MS, USAGE_TURN_LOOKBACK_MS } from "./usageDailyActivity";

/** A turn answering the User, before the first reply, not ended when last
 *  seen. */
interface UsageFirstTurnPending {
  /** Its reply's message id. */
  id: string;
  startedAt: string;
  family?: UsageProviderFamily;
  /** It runs on this computer: a start that finds it still listed knows the
   *  app closed under it (a machine's turn goes on without the app). */
  local: boolean;
  /** The app quit while it ran. */
  endedAt?: string;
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
  /** The UTC day the last daily signal went for, and when it went: the next
   *  one counts what happened since then. */
  dailyDay?: string;
  dailySentAt?: string;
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

  constructor(private readonly host: UsageDailyHost) {}

  /** The app is in use (it started, its window came to the front, the User
   *  wrote): the day's signal goes, once per UTC day. */
  async noteUse(): Promise<void> {
    const record = this.host.record();
    if (!record || this.host.historyPending() || this.dailyReading) return;
    const now = this.host.now();
    const day = usageUtcDay(now);
    if (record.dailyDay === day) return;
    this.dailyReading = true;
    try {
      const until = now.toISOString();
      // Nothing from while reports were off, and at most one period.
      const since = latestMoment([record.dailySentAt, this.host.countingSince(), new Date(now.getTime() - USAGE_DAILY_PERIOD_MAX_MS).toISOString()]);
      const activity = await this.host.readDailyActivity(since, until);
      // Turned off, or the day's signal went, while it was read.
      if (this.host.record() !== record || record.dailyDay === day) return;
      if (!this.host.send(USAGE_DAILY_ACTIVE, usageDailyActiveAttributes(this.host.context(), {
        day,
        days_since_last_active: usageDaysSinceBucket(record.dailyDay, day),
        ...activity
      }))) return;
      record.dailyDay = day;
      record.dailySentAt = until;
      this.host.save();
    } catch (error) {
      this.host.log("usage.daily.read-failed", { message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.dailyReading = false;
    }
  }

  /** The app still runs with a first turn not ended: kept, so a crash that
   *  follows still tells how long the turn had run. */
  noteTurnsAlive(): void {
    const pending = this.host.record()?.firstTurns?.pending;
    if (!pending || pending.length === 0) return;
    const stamp = this.host.now().toISOString();
    for (const turn of pending) turn.aliveAt = stamp;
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

  /** A start that finds a first turn of this computer's still listed: the app
   *  closed (quit, crashed, the computer went off) before it ended. */
  reportTurnsTheAppClosedUnder(): void {
    const record = this.host.record();
    const turns = record?.firstTurns;
    if (!record || !turns || this.host.historyPending() || this.host.firstReplyReached()) return;
    let changed = false;
    // A machine's turn whose end never came (its machine went away) stops
    // taking a place once no turn could still run.
    const expired = this.host.now().getTime() - USAGE_TURN_LOOKBACK_MS;
    const live = turns.pending.filter((turn) => turn.local || Date.parse(turn.startedAt) >= expired);
    if (live.length !== turns.pending.length) {
      turns.pending = live;
      changed = true;
    }
    for (const turn of turns.pending.filter((pending) => pending.local)) {
      if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS || turns.reported.includes(turn.id)) {
        turns.pending = turns.pending.filter((pending) => pending !== turn);
        changed = true;
        continue;
      }
      const ended = Date.parse(turn.endedAt ?? turn.aliveAt ?? "");
      if (!this.sendFirstTurn(turns, turn.id, { outcome: "interrupted" }, turn.family, ended - Date.parse(turn.startedAt))) break;
      changed = true;
    }
    if (changed) this.host.save();
  }

  private observeUserMessages(messages: ReadonlyArray<ChatMessage>): void {
    const record = this.host.record();
    if (!record) return;
    const day = usageUtcDay(this.host.now());
    if (record.dailyDay === day) return;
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
    let changed = false;
    for (const message of messages) {
      if (message.role !== "participant" || turns.reported.includes(message.id)) continue;
      // A reply copied from the User's server (made before this installation
      // reported) is not a first turn here.
      if (!(Date.parse(message.createdAt) >= sinceMs) || !answersUser(message, messages, conversation.messages)) continue;
      const known = turns.pending.find((turn) => turn.id === message.id);
      if (message.status === "pending") {
        if (!known && turns.pending.length < USAGE_FIRST_TURN_ATTEMPTS && message.metadata?.hiddenFromTimeline !== true) {
          const member = memberOf(message);
          const family = member ? usageProviderFamily(member) : undefined;
          turns.pending.push({
            id: message.id,
            startedAt: message.metadata?.turnStartedAt ?? message.createdAt,
            ...(family ? { family } : {}),
            local: !member || chatParticipantHome(member).kind === "this-machine"
          });
          changed = true;
        }
        continue;
      }
      const read = usageTurnResult(usageTurnMessage(message));
      // One the quit ended is interrupted, whatever its reply kept.
      const result: UsageTurnResult | undefined = read && known?.endedAt ? { outcome: "interrupted" } : read;
      if (!result) {
        // Not an end: it goes on in another reply, or waits for its
        // background work.
        if (known) {
          turns.pending = turns.pending.filter((turn) => turn !== known);
          changed = true;
        }
        continue;
      }
      if (this.host.quitting()) {
        // Ended by the quit: told at the next start, not while the app goes.
        if (known && !known.endedAt) {
          known.endedAt = this.host.now().toISOString();
          changed = true;
        }
        continue;
      }
      const member = memberOf(message);
      const startedAt = known?.startedAt ?? message.metadata?.turnStartedAt ?? message.createdAt;
      const worked = message.metadata?.workedMs;
      const endedMs = result.outcome === "interrupted"
        ? Date.parse(known?.endedAt ?? known?.aliveAt ?? "")
        : typeof worked === "number" ? Date.parse(startedAt) + worked : this.host.now().getTime();
      const family = (member ? usageProviderFamily(member) : undefined) ?? known?.family;
      if (!this.sendFirstTurn(turns, message.id, result, family, endedMs - Date.parse(startedAt))) break;
      changed = true;
      if (turns.reported.length >= USAGE_FIRST_TURN_ATTEMPTS) break;
    }
    if (changed && this.host.record() === record) {
      record.firstTurns = turns;
      this.host.save();
    }
  }

  /** Sends one first turn's outcome; false when reports are off. */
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
    turns.pending = turns.pending.filter((turn) => turn.id !== id);
    return true;
  }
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

/** This part's fields of a stored record; anything malformed is dropped. */
export function readUsageDailyRecord(parsed: { dailyDay?: unknown; dailySentAt?: unknown; firstTurns?: unknown }): UsageDailyRecord {
  const moment = (at: unknown) => (typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : undefined);
  const record: UsageDailyRecord = {};
  if (isUsageDay(parsed.dailyDay)) record.dailyDay = parsed.dailyDay;
  const sentAt = moment(parsed.dailySentAt);
  if (sentAt) record.dailySentAt = sentAt;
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
      const aliveAt = moment(turn.aliveAt);
      pending.push({
        id: turn.id,
        startedAt,
        ...((USAGE_PROVIDER_FAMILIES as readonly unknown[]).includes(turn.family) ? { family: turn.family } : {}),
        local: turn.local !== false,
        ...(endedAt ? { endedAt } : {}),
        ...(aliveAt ? { aliveAt } : {})
      });
    }
    record.firstTurns = { reported, pending: pending.slice(0, USAGE_FIRST_TURN_ATTEMPTS) };
  }
  return record;
}
