// What leaves the User's machine in a crash or error report, and in a usage
// signal (the only logs that are sent). Shared because the renderer drops its
// own breadcrumbs before they reach the main process, and the main process
// scrubs every event (its own and the renderer's) before it is sent.

import {
  USAGE_BUILTIN_ROLE_IDS,
  USAGE_COUNT_BUCKETS,
  USAGE_DAILY_ACTIVE,
  USAGE_DAILY_ACTIVE_KEYS,
  USAGE_FIRST_TURN_KEYS,
  USAGE_FIRST_TURN_OUTCOME,
  USAGE_FIRST_TURN_WAITING,
  USAGE_FIRST_TURN_WAITING_KEYS,
  USAGE_ISO_WEEK_PATTERN,
  USAGE_PROVIDER_FAMILIES,
  USAGE_REPORTS_TURNED_OFF,
  USAGE_REPORTS_TURNED_OFF_KEYS,
  USAGE_WEEKLY_SNAPSHOT,
  USAGE_WEEKLY_SNAPSHOT_KEYS,
  USAGE_LOCALE_PATTERN,
  USAGE_SIGNAL_ATTRIBUTE_KEYS,
  USAGE_SIGNAL_NAMES,
  USAGE_UNKNOWN_SESSION_RECORD,
  USAGE_UNKNOWN_SESSION_RECORD_KEYS,
  isUsageFailurePairs,
  isUsageInstallCohort,
  isUsageOs,
  isUsageProviderFamily,
  isUsageReadyAttribute,
  isUsageRecordCliVersion,
  isUsageRecordKind
} from "./usageSignals";
import {
  USAGE_FAILURE_KINDS,
  USAGE_FIRST_TURN_ATTEMPTS,
  USAGE_FIRST_TURN_WAITING_MARKS,
  USAGE_TURN_DURATIONS,
  USAGE_TURN_OUTCOMES,
  USAGE_TURN_STATES,
  USAGE_WAITING_FOR,
  isUsageDay,
  isUsageValueList
} from "./usageTurns";
import { SECRET_KEY_WORDS, SECRET_TOKEN_PATTERNS } from "./secretPatterns";
import { sanitizeWindowCrashContext } from "./windowCrashDetails";
import { SQLITE_SHELL_ERROR_START, sqliteErrorKind } from "./sqliteErrorKind";

/** Longest piece of free text kept in a report; error messages can quote a
 *  prompt, a command line or a file, and the start is enough to group them. */
export const CRASH_REPORT_MAX_TEXT = 300;

/** Integrations that would send what the User typed or ran: the local
 *  variables of a failing frame (prompts, keys) under either of the names the
 *  SDK uses, console output, and native crash dumps, which upload raw process
 *  memory that no scrubber can see into (and which also replace the system's
 *  own crash dialog). A crashed window or helper process is still reported,
 *  without its memory. */
export const CRASH_REPORT_EXCLUDED_INTEGRATIONS: ReadonlySet<string> = new Set([
  "LocalVariables",
  "LocalVariablesAsync",
  "Console",
  "SentryMinidump"
]);

// Stops for a path that may contain spaces: a quote, a line end, or the
// punctuation that usually follows a path in an error message. A path that
// may contain spaces runs to the next stop, so the words after it can go too;
// losing them is better than sending the rest of the path.
const PATH_BODY = "[^'\"`\\n<>|:;,()]*";
// Node quotes the paths in fs and spawn errors; a quoted path is one path.
const QUOTED_PATH_PATTERN = /(['"`])(?:(?:~|\.{1,2})?[\/\\]|[a-z]:[\\/]|\\\\)[^'"`\n]*\1/gi;
// Both start only where a run starts, so a long unbroken token is not
// rescanned from every character.
const URL_PATTERN = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi;
const IP_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g;
// A bare host name ("ec2-52-29-1-2.eu-central-1.compute.amazonaws.com",
// "github.com/…"): only real top-level domains, so "error.message" stays.
const HOST_PATTERN = /(?<![\w@.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|io|dev|ai|app|cloud|co|sh|me|so|xyz|info|biz|tech|site|online|us|uk|eu|de|fr|nl|ru|ua|cy|cn|jp|in|ca|au|ch|se|no|fi|pl|es|it|il|br|kz)(?::\d+)?\b/gi;
const EMAIL_PATTERN = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const SECRET_KEYS = SECRET_KEY_WORDS;
// "PASSWORD=hunter2", "Authorization: Bearer …": whatever is assigned goes.
const SECRET_ASSIGNMENT_PATTERN = new RegExp(`\\b(${SECRET_KEYS})(\\s*[:=]\\s*)(?:bearer\\s+)?["']?[^\\s"',;]+`, "gi");
// "relay token 0123…": a long word after the key goes; "Unexpected token <" stays.
const SECRET_FOLLOWING_PATTERN = new RegExp(`\\b(${SECRET_KEYS})(\\s+)(?:bearer\\s+)?["']?[^\\s"',;]{8,}`, "gi");
const WINDOWS_PATH_PATTERN = new RegExp(`(?:\\b[a-z]:[\\\\/]|\\\\\\\\[^\\\\\\s]+\\\\)${PATH_BODY}`, "gi");
const HOME_PATH_PATTERN = new RegExp(`~[\\/\\\\]${PATH_BODY}`, "g");
// An absolute path of two or more segments, spaces and all.
const ABSOLUTE_PATH_PATTERN = new RegExp(`(?<![\\w.~/-])(?:\\.{1,2})?/[^\\s'"\`<>()[\\]{}|,;:/]+/${PATH_BODY}`, "g");
// A relative path: three or more segments, or two ending in a file name.
const RELATIVE_PATH_PATTERN = /(?<![\w.~\/:@-])[\w.-]+(?:\/[\w.-]+){2,}|(?<![\w.~\/:@-])[\w.-]+\/[\w-]+\.[a-z0-9]{1,6}\b/gi;
const TOKEN_PATTERNS = SECRET_TOKEN_PATTERNS;
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_OPAQUE_PATTERN = /[A-Za-z0-9+/_=-]{40,}/g;

/** How much of a text is scrubbed at all: enough to fill the kept part after
 *  paths shrink, small enough that scrubbing an error that quotes megabytes of
 *  output cannot stall the main process. */
const CRASH_REPORT_SCRUB_WINDOW = 2000;

/** Free text with paths, URLs, addresses and secrets removed, then shortened. */
export function scrubCrashReportText(text: string, homeDir = ""): string {
  // A cut can split a path or a secret; the partial run at the cut is dropped
  // rather than sent.
  let out = text.length > CRASH_REPORT_SCRUB_WINDOW ? text.slice(0, CRASH_REPORT_SCRUB_WINDOW).replace(/\S*$/, "") : text;
  // The sqlite3 shell's error output repeats the failing statement, and a
  // statement holds what the User wrote: from where it starts, only the kind
  // of failure is kept (sqliteErrorKind.ts).
  const sqliteOutput = SQLITE_SHELL_ERROR_START.exec(out);
  if (sqliteOutput) {
    out = `${out.slice(0, sqliteOutput.index)}${sqliteErrorKind(out.slice(sqliteOutput.index)) ?? "[sqlite error]"}`;
  }
  if (homeDir.length > 1) {
    out = out.split(homeDir).join("~");
  }
  out = out
    .replace(QUOTED_PATH_PATTERN, (_match, quote: string) => `${quote}[path]${quote}`)
    .replace(URL_PATTERN, "[link]")
    .replace(EMAIL_PATTERN, "[email]")
    .replace(IP_PATTERN, "[ip]")
    .replace(SECRET_ASSIGNMENT_PATTERN, "$1$2[secret]")
    .replace(SECRET_FOLLOWING_PATTERN, "$1$2[secret]")
    .replace(WINDOWS_PATH_PATTERN, "[path]")
    .replace(HOME_PATH_PATTERN, "[path]")
    .replace(ABSOLUTE_PATH_PATTERN, "[path]")
    .replace(RELATIVE_PATH_PATTERN, "[path]")
    .replace(HOST_PATTERN, "[host]");
  for (const pattern of TOKEN_PATTERNS) {
    out = out.replace(pattern, "[secret]");
  }
  out = out.replace(UUID_PATTERN, "[id]").replace(LONG_OPAQUE_PATTERN, "[secret]");
  return out.length > CRASH_REPORT_MAX_TEXT ? `${out.slice(0, CRASH_REPORT_MAX_TEXT)}…` : out;
}

export interface CrashReportBreadcrumb {
  category?: string;
  message?: string;
  data?: Record<string, unknown>;
}

// The SDK's breadcrumbs about the computer rather than the app: sleep and
// wake, battery, screen lock, displays added or changed, a screen reader or
// other accessibility tool turned on, the graphics card's details, and a
// proxy or certificate of the network the computer is on.
const COMPUTER_EVENT_BREADCRUMB = /^(?:(?:powerMonitor|screen)\.|app\.(?:accessibility-support-changed|gpu-info-update|certificate-error|select-client-certificate|login)$)/;

/** Console output can carry prompts and replies, and the click trail names
 *  chats and members; neither is sent. Nor are the computer's own events:
 *  a report keeps what the app did, not the computer. Network breadcrumbs
 *  keep the method and status, not the address. */
export function scrubCrashReportBreadcrumb<T extends CrashReportBreadcrumb>(breadcrumb: T, homeDir = ""): T | null {
  const category = breadcrumb.category ?? "";
  if (category === "console" || category.startsWith("ui.")) {
    return null;
  }
  if (category === "electron" && COMPUTER_EVENT_BREADCRUMB.test(breadcrumb.message ?? "")) {
    return null;
  }
  const scrubbed: CrashReportBreadcrumb = { ...breadcrumb };
  if (typeof scrubbed.message === "string") {
    scrubbed.message = scrubCrashReportText(scrubbed.message, homeDir);
  }
  if (scrubbed.data && typeof scrubbed.data === "object") {
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(scrubbed.data)) {
      if (typeof value === "string") {
        // Fetch breadcrumbs carry the query string and fragment apart from
        // the URL ("http.query": "?mailboxId=…").
        if (key === "http.query" || key === "http.fragment" || /^[?#]/.test(value)) continue;
        data[key] = scrubCrashReportText(value, homeDir);
      } else if (typeof value === "number" || typeof value === "boolean") {
        data[key] = value;
      }
    }
    scrubbed.data = data;
  }
  return scrubbed as T;
}

export interface CrashReportEvent {
  message?: string;
  transaction?: string;
  logentry?: { message?: string; formatted?: string; params?: unknown[] };
  exception?: { values?: Array<{ value?: string; mechanism?: { data?: Record<string, unknown> } }> };
  tags?: Record<string, unknown>;
  contexts?: Record<string, Record<string, unknown> | undefined>;
  breadcrumbs?: CrashReportBreadcrumb[];
  request?: unknown;
  extra?: Record<string, unknown>;
  user?: { id?: string | number; geo?: object };
}

/** What is kept of the contexts the SDK fills in: the app's version and the
 *  system's name and version. Everything else in them describes the computer
 *  or where it is: hardware, memory, screen, time zone, locale, when it was
 *  started. A context that is not listed is dropped whole. */
const CRASH_REPORT_CONTEXT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  app: ["app_name", "app_version"],
  os: ["name", "version"],
  // Ids the SDK made up for this report.
  trace: ["trace_id", "span_id", "parent_span_id"]
};

/** String values scrubbed, numbers and flags kept, objects passed through. */
function scrubStringValues(record: Record<string, unknown>, homeDir: string): Record<string, unknown> {
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    scrubbed[key] = typeof value === "string" ? scrubCrashReportText(value, homeDir) : value;
  }
  return scrubbed;
}

/** Applied to every event right before it is sent. */
export function scrubCrashReportEvent<T extends CrashReportEvent>(event: T, homeDir = ""): T {
  const scrubbed: CrashReportEvent = { ...event };
  if (typeof scrubbed.message === "string") {
    scrubbed.message = scrubCrashReportText(scrubbed.message, homeDir);
  }
  if (typeof scrubbed.transaction === "string") {
    scrubbed.transaction = scrubCrashReportText(scrubbed.transaction, homeDir);
  }
  if (scrubbed.tags) {
    scrubbed.tags = scrubStringValues(scrubbed.tags, homeDir);
  }
  if (scrubbed.contexts) {
    const contexts: Record<string, Record<string, unknown>> = {};
    for (const [name, fields] of Object.entries(CRASH_REPORT_CONTEXT_FIELDS)) {
      const context = scrubbed.contexts[name];
      if (!context) continue;
      const kept = Object.fromEntries(Object.entries(context).filter(([key]) => fields.includes(key)));
      if (Object.keys(kept).length > 0) contexts[name] = name === "trace" ? kept : scrubStringValues(kept, homeDir);
    }
    // A crashed window's sizes, exit code, screen and hang time
    // (windowCrashDetails.ts): numbers and a known screen name only.
    const windowCrash = sanitizeWindowCrashContext(scrubbed.contexts.window_crash);
    if (windowCrash) contexts.window_crash = { ...windowCrash };
    scrubbed.contexts = contexts;
  }
  if (scrubbed.logentry) {
    scrubbed.logentry = {
      ...(typeof scrubbed.logentry.message === "string" ? { message: scrubCrashReportText(scrubbed.logentry.message, homeDir) } : {}),
      ...(typeof scrubbed.logentry.formatted === "string" ? { formatted: scrubCrashReportText(scrubbed.logentry.formatted, homeDir) } : {})
    };
  }
  if (scrubbed.exception?.values) {
    scrubbed.exception = {
      ...scrubbed.exception,
      values: scrubbed.exception.values.map((value) => ({
        ...value,
        ...(typeof value.value === "string" ? { value: scrubCrashReportText(value.value, homeDir) } : {}),
        ...(value.mechanism?.data ? { mechanism: { ...value.mechanism, data: scrubStringValues(value.mechanism.data, homeDir) } } : {})
      }))
    };
  }
  if (scrubbed.breadcrumbs) {
    scrubbed.breadcrumbs = scrubbed.breadcrumbs
      .map((breadcrumb) => scrubCrashReportBreadcrumb(breadcrumb, homeDir))
      .filter((breadcrumb): breadcrumb is CrashReportBreadcrumb => breadcrumb !== null);
  }
  if (scrubbed.extra) {
    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(scrubbed.extra)) {
      if (typeof value === "string") {
        extra[key] = scrubCrashReportText(value, homeDir);
      } else if (typeof value === "number" || typeof value === "boolean") {
        extra[key] = value;
      }
    }
    scrubbed.extra = extra;
  }
  delete scrubbed.request;
  // Only the random install id identifies a user; nothing the SDK or a
  // renderer adds (IP, name, email) goes with it. The empty place is not
  // noise: without one Sentry looks up the city from the connection's IP
  // address, also when it stores no address.
  scrubbed.user = { ...(scrubbed.user?.id === undefined ? {} : { id: scrubbed.user.id }), geo: {} };
  return scrubbed as T;
}

export interface CrashReportLog {
  level: string;
  message: unknown;
  attributes?: Record<string, unknown>;
}

/** What Sentry adds to every log of its own accord and may go: the random
 *  install id, the release, the environment and the SDK. Its user name and
 *  email (never set here) and anything else it adds do not. */
const USAGE_LOG_SDK_ATTRIBUTES: ReadonlySet<string> = new Set([
  "user.id",
  "sentry.release",
  "sentry.environment",
  "sentry.sdk.name",
  "sentry.sdk.version"
]);

/** Added by the SDK after the log is built: an ordering number. */
const USAGE_LOG_SEQUENCE_ATTRIBUTE = "sentry.timestamp.sequence";

const APP_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** The attributes that belong to some signals only (the weekly snapshot's,
 *  the daily signal's, a first turn's outcome, a first turn still running
 *  and an unknown session record): on any other signal they are dropped. */
const USAGE_SIGNAL_ONLY_KEYS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const owners = new Map<string, Set<string>>();
  const own = (keys: readonly string[], signal: string) => {
    for (const key of keys) owners.set(key, (owners.get(key) ?? new Set<string>()).add(signal));
  };
  own(USAGE_WEEKLY_SNAPSHOT_KEYS, USAGE_WEEKLY_SNAPSHOT);
  own(USAGE_DAILY_ACTIVE_KEYS, USAGE_DAILY_ACTIVE);
  own(USAGE_FIRST_TURN_KEYS, USAGE_FIRST_TURN_OUTCOME);
  own(USAGE_FIRST_TURN_WAITING_KEYS, USAGE_FIRST_TURN_WAITING);
  own(USAGE_UNKNOWN_SESSION_RECORD_KEYS, USAGE_UNKNOWN_SESSION_RECORD);
  return owners;
})();

function isOneOfValues(values: readonly string[], value: unknown): boolean {
  return typeof value === "string" && values.includes(value);
}

/** Whether one attribute of a usage signal may leave, by its name and value. */
function usageLogAttributeAllowed(key: string, value: unknown, signal?: unknown): boolean {
  const owners = USAGE_SIGNAL_ONLY_KEYS.get(key);
  if (owners !== undefined && !(typeof signal === "string" && owners.has(signal))) return false;
  if (USAGE_LOG_SDK_ATTRIBUTES.has(key)) return typeof value === "string";
  // Turning reports off sends the fact alone: none of the installation's own
  // attributes (cohort, language, CLIs), only what Sentry adds to every
  // record (the install id, the release with the version and system).
  if (signal === USAGE_REPORTS_TURNED_OFF && !USAGE_REPORTS_TURNED_OFF_KEYS.has(key)) return false;
  if (isUsageReadyAttribute(key)) return typeof value === "boolean";
  switch (key) {
    case "milestone": return typeof value === "string" && USAGE_SIGNAL_NAMES.has(value);
    case "install_cohort": return isUsageInstallCohort(value);
    case "os": return isUsageOs(value);
    case "app_version": return typeof value === "string" && APP_VERSION_PATTERN.test(value);
    case "locale": return typeof value === "string" && USAGE_LOCALE_PATTERN.test(value);
    case "team_device": return typeof value === "boolean";
    case "provider_family": return isUsageProviderFamily(value);
    case "week": return typeof value === "string" && USAGE_ISO_WEEK_PATTERN.test(value);
    case "members_total":
    case "max_members_in_chat":
    case "chats_with_2plus_members":
    case "chats_sessions_view_active":
    case "chats_classic_view_active":
    case "days_since_last_active":
    case "user_messages":
    case "chats_active":
    case "replies":
    case "turns_failed":
    case "turns_stopped":
    case "turns_interrupted":
      return isOneOfValues(USAGE_COUNT_BUCKETS, value);
    case "day": return isUsageDay(value);
    // Lists of known values only, each once and sorted: nothing else fits.
    case "failure_kinds": return isUsageValueList(USAGE_FAILURE_KINDS, value);
    case "providers_replied": return isUsageValueList(USAGE_PROVIDER_FAMILIES, value);
    case "failures_by_provider": return isUsageFailurePairs(value);
    case "turn_outcome": return isOneOfValues(USAGE_TURN_OUTCOMES, value);
    case "failure_kind": return isOneOfValues(USAGE_FAILURE_KINDS, value);
    case "turn_duration": return isOneOfValues(USAGE_TURN_DURATIONS, value);
    case "attempt": return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= USAGE_FIRST_TURN_ATTEMPTS;
    case "elapsed": return isOneOfValues(USAGE_FIRST_TURN_WAITING_MARKS, value);
    case "turn_state": return isOneOfValues(USAGE_TURN_STATES, value);
    case "waiting_for": return isOneOfValues(USAGE_WAITING_FOR, value);
    case "output_seen":
    case "window_in_front":
      return typeof value === "boolean";
    // A CLI's own name for a kind of record, and its version: names in form, never text.
    case "record_kind": return isUsageRecordKind(value);
    case "record_cli_version": return isUsageRecordCliVersion(value);
    case "distinct_roles_in_use":
    case "custom_roles_count":
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000;
    case "builtin_roles_in_use": {
      // Only the app's own role ids, each once and sorted: a role the person
      // made is never named, and the value cannot grow past the list.
      if (typeof value !== "string") return false;
      if (value === "none") return true;
      const ids = value.split(",");
      return ids.length <= USAGE_BUILTIN_ROLE_IDS.size &&
        ids.every((id, index) => USAGE_BUILTIN_ROLE_IDS.has(id) && (index === 0 || ids[index - 1] < id));
    }
    default: return false;
  }
}

/**
 * The only logs that leave the computer are usage signals, with the known
 * attributes and values only; any other log, from the SDK or a library, is
 * dropped whole.
 */
export function scrubUsageLog<T extends CrashReportLog>(log: T): T | null {
  const attributes = log.attributes ?? {};
  const name = attributes.milestone;
  if (log.message !== name || typeof name !== "string" || !USAGE_SIGNAL_NAMES.has(name)) {
    return null;
  }
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (USAGE_SIGNAL_ATTRIBUTE_KEYS.has(key) || USAGE_LOG_SDK_ATTRIBUTES.has(key)) {
      if (usageLogAttributeAllowed(key, value, name)) kept[key] = value;
    }
  }
  return { ...log, level: "info", attributes: kept };
}

/** A log as the SDK sends it: each attribute a typed value. */
interface SerializedUsageLog {
  body?: unknown;
  attributes?: Record<string, { value?: unknown; type?: unknown } | undefined>;
  [field: string]: unknown;
}

/**
 * The same rules applied once more to logs about to be sent, whatever path
 * they took: the window's logs and attributes set on a scope reach the
 * envelope without passing `scrubUsageLog`. Logs that are not usage signals
 * go; the rest keep only the allowed attributes. Returns the logs to send.
 */
export function scrubSerializedUsageLogs(items: ReadonlyArray<unknown>): SerializedUsageLog[] {
  const kept: SerializedUsageLog[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const log = item as SerializedUsageLog;
    const attributes = log.attributes ?? {};
    const name = attributes.milestone?.value;
    if (typeof log.body !== "string" || log.body !== name || !USAGE_SIGNAL_NAMES.has(log.body)) continue;
    const keptAttributes: Record<string, { value?: unknown; type?: unknown }> = {};
    for (const [key, attribute] of Object.entries(attributes)) {
      if (!attribute) continue;
      if (key === USAGE_LOG_SEQUENCE_ATTRIBUTE ? typeof attribute.value === "number" : usageLogAttributeAllowed(key, attribute.value, name)) {
        keptAttributes[key] = attribute;
      }
    }
    kept.push({ ...log, attributes: keptAttributes });
  }
  return kept;
}
