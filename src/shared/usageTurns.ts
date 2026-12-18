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
 *  - context_full: the conversation no longer fits the model's context;
 *  - limit: a usage or rate limit, credits, an overloaded provider;
 *  - network: no connection, DNS, a network proxy or certificate;
 *  - server_error: the provider's service answered with an error of its own
 *    (a 5xx, an internal or unavailable service);
 *  - bad_request: the provider refused the request itself (a 4xx that is
 *    not sign-in or a limit: a model it does not have, a bad parameter);
 *  - timeout: the turn ran out of time;
 *  - refused: the app did not send the message (a mode that is not
 *    available, a member without a machine);
 *  - machine: the machine the member runs on could not run the turn (not
 *    connected, not started, the turn failed there);
 *  - session_busy: the member's session was held by another copy of the app,
 *    or the app could not take it over;
 *  - cancelled: the reply says it was cancelled or stopped, but the app did
 *    not mark it as the User's Stop (older replies, a cancel of the app's);
 *  - cli_exit: the CLI's process could not start or ended under the turn;
 *  - no_reason: the CLI failed without saying why (the reply says only that
 *    it failed);
 *  - other: anything else. */
export const USAGE_FAILURE_KINDS = [
  "not_ready", "sign_in", "context_full", "limit", "network", "server_error", "bad_request", "timeout", "refused", "machine", "session_busy",
  "cancelled", "cli_exit", "no_reason", "other"
] as const;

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
  // A provider that refuses the country or region: its 403 is no sign-in
  // (Codex: "Access blocked by Cloudflare. This usually happens when
  // connecting from a restricted region").
  ["network", /blocked by Cloudflare|restricted region|unsupported_country|country, region,? or territory not supported|not available in your (?:country|region)/i],
  ["sign_in", /needs authorization|AuthRequired|not logged in|not signed in|please (?:run \/login|log ?in|sign ?in)|\/login\b|log ?in again|sign ?in again|invalid (?:api|x-api) key|api key|missing environment variable: `\w*(?:api_key|token)`|authenticat|unauthori[sz]ed|\b401\b|\b403\b|forbidden|oauth|token (?:has )?expired|expired token|credentials/i],
  // Before limit ("context limit"); "too many tokens" alone is a rate limit
  // on some providers, so it is not here.
  ["context_full", /prompt is too long|context[ _-]length[ _-]exceeded|maximum context length|context window|context limit|exceeds? the (?:maximum )?context|(?:input|conversation) is too long|maximum number of tokens/i],
  ["limit", /usage limit|rate limit|(?:reached|hit) your [^\n.]{0,40}\blimit\b|spend limit|rate_limit|\b429\b|too many requests|too many tokens|quota|RESOURCE_EXHAUSTED|credit balance|out of credits|insufficient (?:credits|balance|funds)|limit (?:reached|exceeded)|overloaded|\b529\b|spend cap|at capacity|capacity (?:is )?unavailable|high demand|upgrade to (?:plus|pro)\b|budget reached|\b402\b|payment required|requires SuperGrok|SuperGrok subscription required/i],
  // The app's own: before the provider's network and status codes, which
  // these texts can carry about the app's server or machine link.
  ["session_busy", /owned by another running app instance|process identity could not be recorded|already working on a turn in this process/i],
  ["machine", /machine runtime|has not connected|on its machine|AWS instance|Cloud Runs? is disabled|remote run failed|remote execution/i],
  // A proxy, but not the app's own MCP proxy for Antigravity
  // (geminiMcpProxy.ts), which is named in its errors and is no network.
  ["network", /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|getaddrinfo|network|connection (?:error|refused|reset|closed|lost)|ConnectionRefused|unable to connect|could not connect|offline|stream disconnected|\breconnecting\b|connection failed: |error sending request|reading the server response|error decoding response body|forcibly closed|actively refused|connection attempt failed|connection was aborted|os error 100(?:5\d|6[0-5])\b|(?<!mcp[- ])\bproxy\b|certificate|\bTLS\b|\bSSL\b/i],
  // Codex's own loop or thread ended; its words say "internal error" too.
  ["cli_exit", /agent loop died|turn aborted\. Something went wrong|no thread with id|did not return a thread id/i],
  // Upper case only: gRPC's statuses, not the word in a sentence.
  ["server_error", /(?:API Error|HTTP|[Ss]tatus)[: ]+5\d\d\b|\bapi_error\b|\b(?:UNAVAILABLE|INTERNAL)\b/],
  ["server_error", /internal server error|server[- ]side (?:issue|error)|bad gateway|service unavailable|gateway time-?out|internal error|upstream (?:error|connect)|empty response from model/i],
  ["timeout", /timed out|timeout|did not answer (?:within|the message in)\b/i],
  // A process that could not start or ended is told before the app's
  // refusals and cancels, whose words its text can also carry.
  ["cli_exit", /stopped before it returned a response|ended the turn without a reply|exited with code|process exited|after signal|crash|SIGSEGV|SIGABRT|SIGKILL|command line is too long|ENAMETOOLONG|EINVAL|EPIPE|transport channel closed|stdin is closed|process is not running|could not be read|run was interrupted before a response|\bFatal error: /i],
  ["refused", /was not sent|did not start|is not available for|cannot start: |no machine to run on|has no chat session|is not a CLI agent|choose another mode/i],
  ["bad_request", /(?:API Error|HTTP|[Ss]tatus)[: ]+4\d\d\b|invalid_request_error|not_found_error|invalid request|bad request|issue with the selected model|\bmodel\b[^\n]{0,60}\b(?:not found|does not exist|is not supported|not available)|unsupported (?:model|parameter|value)|invalid (?:model|parameter)\b|unknown model\b/i],
  // The app's own words for a cancel it did not record as the User's Stop.
  ["cancelled", /(?:was|run|turn|process) (?:was )?cancell?ed\b|stopped by user/i],
  // The reply says only that it failed: no reason after the sentence.
  ["no_reason", /failed before it returned a response\.|run failed before a response was produced\.|reported an error without saying what it was|see debug logs|codex app-server (?:reported an error|turn failed)\b|\b(?:thread|turn|session)\/[a-zA-Z/]+ failed\b|returned no session id|has no session to continue/i]
];

/** The class of a failed turn, from what its reply says. */
export function usageFailureKind(text: unknown): UsageFailureKind {
  if (typeof text !== "string" || !text.trim()) return "other";
  // An ACP agent (Grok, Antigravity) wraps its error in JSON-RPC's "Internal
  // error: …": the kind is in what it wraps, and the wrapper only if nothing is.
  const unwrapped = text.replace(/\bInternal error: (?=\S)/, "");
  for (const [kind, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(unwrapped)) return kind;
  }
  return unwrapped === text ? "other" : "server_error";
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
