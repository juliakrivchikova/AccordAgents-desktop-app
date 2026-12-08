// How a member's turn ended, as the usage signals count it (daily_active,
// first_turn_outcome): replied, failed and why, stopped, or interrupted (the
// app closed or went down before the turn ended); and for a first turn, that
// it never started (its message could not be sent), or what it was doing
// while it still ran (first_turn_waiting). Worked out on the computer from
// the reply the chat shows; only the outcome and the class of failure leave
// it, never the text.

// Types only: usageSignals.ts imports this file.
import type { UsageCountBucket } from "./usageSignals";

/** `not_started` is only a first turn's: the chat was made, its message
 *  could not be sent and the empty chat was put away. */
export const USAGE_TURN_OUTCOMES = ["replied", "failed", "stopped", "interrupted", "not_started"] as const;

export type UsageTurnOutcome = typeof USAGE_TURN_OUTCOMES[number];

/** Why a turn failed, by what its reply says:
 *  - not_ready: the CLI is not installed or not signed in, as the app's own
 *    check says, or its program cannot be found;
 *  - sign_in: the CLI or a server it uses said sign-in, a key or
 *    authorization is missing;
 *  - limit: a usage or rate limit, credits, an overloaded provider;
 *  - network: no connection, DNS, a proxy or certificate;
 *  - timeout: the turn ran out of time;
 *  - cli_exit: the CLI's process could not start or ended under the turn;
 *  - refused: the app did not send the message (a mode that is not
 *    available, a member without a machine);
 *  - other: anything else. */
export const USAGE_FAILURE_KINDS = ["not_ready", "sign_in", "limit", "network", "timeout", "cli_exit", "refused", "other"] as const;

export type UsageFailureKind = typeof USAGE_FAILURE_KINDS[number];

export const USAGE_TURN_DURATIONS = ["<10s", "10-60s", "1-5m", "5-30m", "30m+"] as const;

export type UsageTurnDuration = typeof USAGE_TURN_DURATIONS[number];

/** How many turns before the first reply each send their outcome. */
export const USAGE_FIRST_TURN_ATTEMPTS = 3;

/** How long after it started a first turn still running is told
 *  (first_turn_waiting): once at each, so at most twice per turn. */
export const USAGE_FIRST_TURN_WAITING_MARKS = ["2m", "10m"] as const;

export type UsageFirstTurnWaitingMark = typeof USAGE_FIRST_TURN_WAITING_MARKS[number];

export const USAGE_FIRST_TURN_WAITING_MARK_MS: Readonly<Record<UsageFirstTurnWaitingMark, number>> = { "2m": 2 * 60_000, "10m": 10 * 60_000 };

/** A turn still running: working, or held up until the User answers a card. */
export const USAGE_TURN_STATES = ["working", "waiting_for_user"] as const;

export type UsageTurnState = typeof USAGE_TURN_STATES[number];

/** What a turn waits for the User on: a card that asks her leave (a tool's
 *  permission, a plan, a sign-in, bringing in members), or a question its
 *  member asked; none when it waits for nothing. */
export const USAGE_WAITING_FOR = ["permission", "choice", "none"] as const;

export type UsageWaitingFor = typeof USAGE_WAITING_FOR[number];

/** What a reply ended by the app's quit, or found still running by the next
 *  start, says when the member wrote nothing (chat/runs/interruptions.ts
 *  INTERRUPTED_REPLY_TEXT, kept equal by usageDailySignals.test.ts). */
export const USAGE_INTERRUPTED_REPLY_TEXT = "Interrupted before completion.";

const FAILURE_PATTERNS: ReadonlyArray<readonly [UsageFailureKind, RegExp]> = [
  // The app's own readiness check, and a program that is not there.
  ["not_ready", /cannot start on this computer|\bis not ready\b|is not installed|not found on PATH|executable is unavailable|executable lookup failed|\bspawn\b[^\n]*\bENOENT\b|command not found/i],
  ["sign_in", /needs authorization|AuthRequired|not logged in|not signed in|please (?:run \/login|log ?in|sign ?in)|\/login\b|log ?in again|sign ?in again|invalid (?:api|x-api) key|api key|authenticat|unauthori[sz]ed|\b401\b|\b403\b|forbidden|oauth|token (?:has )?expired|expired token|credentials/i],
  ["limit", /usage limit|rate limit|rate_limit|\b429\b|too many requests|quota|credit balance|out of credits|insufficient (?:credits|balance|funds)|limit (?:reached|exceeded)|overloaded|\b529\b/i],
  ["network", /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|getaddrinfo|network|connection (?:error|refused|reset|closed|lost)|unable to connect|could not connect|offline|proxy|certificate|\bTLS\b|\bSSL\b/i],
  ["timeout", /timed out|timeout/i],
  ["refused", /was not sent|did not start|is not available for|cannot start: |no machine to run on|has no chat session|is not a CLI agent|choose another mode/i],
  ["cli_exit", /stopped before it returned a response|ended the turn without a reply|exited with code|process exited|after signal|crash|SIGSEGV|SIGABRT|SIGKILL|command line is too long|ENAMETOOLONG|EINVAL|EPIPE|transport channel closed|stdin is closed|process is not running|could not be read|run was interrupted before a response/i]
];

/** The class of a failed turn, from what its reply says. */
export function usageFailureKind(text: unknown): UsageFailureKind {
  if (typeof text !== "string" || !text.trim()) return "other";
  for (const [kind, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(text)) return kind;
  }
  return "other";
}

/** A member's reply as the usage signals read it. */
export interface UsageTurnMessage {
  role?: unknown;
  status?: unknown;
  /** Its text; only read to tell a failure's class and whether it is empty. */
  content?: unknown;
  /** Instead of its text: whether it has any. */
  hasContent?: unknown;
  hidden?: unknown;
  /** It carries requests to other members (it is not a turn's reply). */
  request?: unknown;
  /** Its turn went on in the reply to a message delivered now. */
  turnContinues?: unknown;
  terminalReason?: unknown;
  /** The next start (or the quit) ended it as still running. */
  recovered?: unknown;
}

export interface UsageTurnResult {
  outcome: UsageTurnOutcome;
  failureKind?: UsageFailureKind;
}

/** How a member's turn ended, from its reply; undefined while it runs, and
 *  for what is not a turn's end (a message with requests, a part of a turn
 *  that goes on, a reply left empty while its background work runs). */
export function usageTurnResult(message: UsageTurnMessage): UsageTurnResult | undefined {
  if (message.role !== "participant" || message.hidden === true || message.request || message.turnContinues === true) return undefined;
  const content = typeof message.content === "string" ? message.content.trim() : "";
  if (message.recovered) return { outcome: "interrupted" };
  if (message.status === "done") return content || message.hasContent === true ? { outcome: "replied" } : undefined;
  if (message.status !== "error") return undefined;
  if (message.terminalReason === "user-stopped" || message.terminalReason === "stop-unconfirmed") {
    // The quit ends a turn as a Stop does, saying it was interrupted.
    return content === USAGE_INTERRUPTED_REPLY_TEXT ? { outcome: "interrupted" } : { outcome: "stopped" };
  }
  if (content === USAGE_INTERRUPTED_REPLY_TEXT) return { outcome: "interrupted" };
  return { outcome: "failed", failureKind: usageFailureKind(content) };
}

export function usageTurnDuration(ms: number): UsageTurnDuration | undefined {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 10_000) return "<10s";
  if (ms < 60_000) return "10-60s";
  if (ms < 5 * 60_000) return "1-5m";
  if (ms < 30 * 60_000) return "5-30m";
  return "30m+";
}

const USAGE_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A day in the form `usageUtcDay` writes, and one the calendar has. */
export function isUsageDay(value: unknown): value is string {
  return typeof value === "string" && USAGE_DAY_PATTERN.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

/** "2026-12-05": the calendar day of a moment, in UTC (as the ISO week of
 *  the weekly snapshot). */
export function usageUtcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Whole days from one UTC day to a later one, as a bucket; "0" when there
 *  was none before. */
export function usageDaysSinceBucket(previousDay: string | undefined, day: string): UsageCountBucket {
  if (!isUsageDay(previousDay) || !isUsageDay(day)) return "0";
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${previousDay}T00:00:00Z`)) / 86_400_000);
  if (!Number.isFinite(days) || days <= 0) return "0";
  if (days === 1) return "1";
  if (days === 2) return "2";
  if (days <= 5) return "3-5";
  if (days <= 10) return "6-10";
  return "11+";
}

/** A sorted list of known values, each once, or "none": the only form a
 *  list in a signal takes. */
export function usageValueList<T extends string>(known: readonly T[], values: Iterable<T>): string {
  const present = new Set(values);
  const listed = known.filter((value) => present.has(value)).slice().sort();
  return listed.length > 0 ? listed.join(",") : "none";
}

/** Whether a value is such a list of `known` values. */
export function isUsageValueList(known: readonly string[], value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value === "none") return true;
  const items = value.split(",");
  return items.length <= known.length &&
    items.every((item, index) => known.includes(item) && (index === 0 || items[index - 1] < item));
}
