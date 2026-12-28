// The usage signals that go with crash and usage reports: which first steps an
// installation has reached, which provider families it uses, its system and
// its language. Each is a fixed name and a few known values; nothing a member
// or the User wrote, named or chose freely goes into one. Shared because the
// privacy rules in crashReportPrivacy.ts check every signal against these
// very lists before it leaves the computer.

import {
  USAGE_FAILURE_KINDS, type UsageFailureKind, type UsageFirstTurnWaitingMark, type UsageTurnDuration, type UsageTurnOutcome,
  type UsageTurnState, type UsageWaitingFor
} from "./usageTurns";

/** The steps an installation reaches once each, in the order growth reads
 *  them as a funnel. `second_model` is a chat with members of two provider
 *  families (two models of one family do not count). */
export const USAGE_MILESTONES = [
  "first_launch",
  "cli_ready",
  "first_chat",
  "first_reply",
  "second_model",
  "first_member_request",
  "first_accord_started",
  "first_accord_signed",
  "first_cloud_machine",
  // Roles and members.
  "custom_role_created",
  "member_role_changed",
  "multi_role_chat",
  "behavior_rule_attached",
  // Other features, the first time each is used.
  "document_created",
  "scheduled_task_created",
  "memory_note_written",
  "phone_paired",
  "terminal_opened",
  "dictation_used",
  "file_preview_opened",
  "connector_signed_in",
  "urgent_alert_set_up",
  "skill_invoked"
] as const;

export type UsageMilestone = typeof USAGE_MILESTONES[number];

/** Sent once by an installation that was already in use before it could
 *  report steps, instead of `first_launch`. */
export const USAGE_EXISTING_INSTALL = "existing_install";
/** Sent the first time an installation has a member on a provider family. */
export const USAGE_PROVIDER_FIRST_USED = "provider_first_used";
/** Sent once per ISO week: how many members and roles the chats have,
 *  as buckets and counts only. */
export const USAGE_WEEKLY_SNAPSHOT = "weekly_snapshot";
/** Sent once per UTC day the app is used (it starts, its window comes to the
 *  front, or the User writes), with what happened since the one before. */
export const USAGE_DAILY_ACTIVE = "daily_active";
/** Sent when a turn answering the User ends, for the first turns before the
 *  first reply (usageTurns.ts USAGE_FIRST_TURN_ATTEMPTS); as the app quits
 *  for one its quit ends. Also when such a turn never started: its chat was
 *  made, its message could not be sent (`not_started`). */
export const USAGE_FIRST_TURN_OUTCOME = "first_turn_outcome";
/** Sent for such a turn still running 2 and 10 minutes after it started
 *  (usageTurns.ts USAGE_FIRST_TURN_WAITING_MARKS): what it was doing then. */
export const USAGE_FIRST_TURN_WAITING = "first_turn_waiting";
/** Sent once per CLI, version and kind: a CLI's session record held a record
 *  of a kind the app does not know, met as a session was read to move it to
 *  another provider. Which kind, by its name; never what the record holds. */
export const USAGE_UNKNOWN_SESSION_RECORD = "unknown_session_record";
/** The last thing an installation sends: the User turned reports off in
 *  Settings. Only the fact, with `team_device` (USAGE_REPORTS_TURNED_OFF_KEYS)
 *  and what Sentry adds itself; nothing after it, unless saving the choice
 *  failed and reports start again at the next launch. */
export const USAGE_REPORTS_TURNED_OFF = "reports_turned_off";

export type UsageSignalName = UsageMilestone | typeof USAGE_EXISTING_INSTALL | typeof USAGE_PROVIDER_FIRST_USED | typeof USAGE_WEEKLY_SNAPSHOT
  | typeof USAGE_DAILY_ACTIVE | typeof USAGE_FIRST_TURN_OUTCOME | typeof USAGE_FIRST_TURN_WAITING | typeof USAGE_UNKNOWN_SESSION_RECORD
  | typeof USAGE_REPORTS_TURNED_OFF;

export const USAGE_SIGNAL_NAMES: ReadonlySet<string> = new Set<string>([
  ...USAGE_MILESTONES, USAGE_EXISTING_INSTALL, USAGE_PROVIDER_FIRST_USED, USAGE_WEEKLY_SNAPSHOT, USAGE_DAILY_ACTIVE, USAGE_FIRST_TURN_OUTCOME,
  USAGE_FIRST_TURN_WAITING, USAGE_UNKNOWN_SESSION_RECORD, USAGE_REPORTS_TURNED_OFF
]);

/** The app's own roles. Only these ids are ever sent; a role the person
 *  made is counted and never named (its id may come from its name). Kept
 *  equal to the built-in roles in settings.ts by usageMilestones.test.ts. */
export const USAGE_BUILTIN_ROLE_IDS: ReadonlySet<string> = new Set([
  "administrator",
  "generic-participant",
  "synthesizer",
  "arbiter",
  "software-engineer",
  "product-strategist",
  "brand-strategist",
  "naming-consultant",
  "product-marketer",
  "ux-content-strategist",
  "trademark-attorney",
  "domain-seo-specialist",
  "engineering-manager",
  "product-designer",
  "devex-reviewer",
  "debugger",
  "qa-lead",
  "security-reviewer",
  "release-engineer",
  "code-reviewer",
  "workflow-manager",
  "main-session"
]);

/** The Assistant's role: every chat has it without anyone adding it. */
export const USAGE_ASSISTANT_ROLE_ID = "administrator";
/** The role the app gives a member it adds on its own ("Generic Member"). */
export const USAGE_DEFAULT_MEMBER_ROLE_ID = "generic-participant";
/** The main session's role: every chat made since 2026-11-20 has it without
 *  anyone choosing it, as chats before had the Assistant (docs/main-session.md). */
export const USAGE_MAIN_SESSION_ROLE_ID = "main-session";

/** Whether a member's role is one someone chose, not the app's default. */
export function usageRoleChosen(roleConfigId: unknown): boolean {
  return typeof roleConfigId === "string" && roleConfigId !== "" &&
    roleConfigId !== USAGE_ASSISTANT_ROLE_ID && roleConfigId !== USAGE_DEFAULT_MEMBER_ROLE_ID &&
    roleConfigId !== USAGE_MAIN_SESSION_ROLE_ID;
}

/** Whether a chat has two or more members a person added with different
 *  roles (the Assistant and the main session, which the app adds, not
 *  counted). */
export function usageMultiRoleChat(members: ReadonlyArray<{ roleConfigId?: unknown } | null | undefined>): boolean {
  const roles = new Set<string>();
  let added = 0;
  for (const member of members) {
    if (!member || member.roleConfigId === USAGE_ASSISTANT_ROLE_ID || member.roleConfigId === USAGE_MAIN_SESSION_ROLE_ID) continue;
    added += 1;
    if (typeof member.roleConfigId === "string" && member.roleConfigId) roles.add(member.roleConfigId);
  }
  return added >= 2 && roles.size >= 2;
}

/** How many, in the buckets growth reads: exact up to two, then ranges. */
export const USAGE_COUNT_BUCKETS = ["0", "1", "2", "3-5", "6-10", "11+"] as const;

export type UsageCountBucket = typeof USAGE_COUNT_BUCKETS[number];

export function usageCountBucket(count: number): UsageCountBucket {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count === 1) return "1";
  if (count === 2) return "2";
  if (count <= 5) return "3-5";
  if (count <= 10) return "6-10";
  return "11+";
}

/** The form `usageIsoWeek` writes. */
export const USAGE_ISO_WEEK_PATTERN = /^\d{4}-W\d{2}$/;

/** "2026-W47": the ISO week of a moment, in UTC. */
export function usageIsoWeek(at: Date): string {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** The attributes only a weekly snapshot carries. */
export const USAGE_WEEKLY_SNAPSHOT_KEYS = [
  "week",
  "members_total",
  "max_members_in_chat",
  "chats_with_2plus_members",
  "distinct_roles_in_use",
  "custom_roles_count",
  "builtin_roles_in_use",
  "chats_sessions_view_active",
  "chats_classic_view_active"
] as const;

/** The numbers a weekly snapshot carries. */
export interface UsageWeeklySnapshot {
  week: string;
  members_total: UsageCountBucket;
  max_members_in_chat: UsageCountBucket;
  chats_with_2plus_members: UsageCountBucket;
  distinct_roles_in_use: number;
  custom_roles_count: number;
  /** Built-in role ids members have, sorted and comma-separated; "none". */
  builtin_roles_in_use: string;
  /** Chats with a User message in the seven days before the snapshot, by
   *  the view each is shown in (docs/main-session.md): whether anyone still
   *  works in the classic view before it is removed. */
  chats_sessions_view_active: UsageCountBucket;
  chats_classic_view_active: UsageCountBucket;
}

/** The attributes only a daily signal carries. */
export const USAGE_DAILY_ACTIVE_KEYS = [
  "day",
  "days_since_last_active",
  "user_messages",
  "chats_active",
  "replies",
  "turns_failed",
  "turns_stopped",
  "turns_interrupted",
  "failure_kinds",
  "providers_replied",
  "failures_by_provider"
] as const;

/** What happened since the daily signal before (none before: since this
 *  installation began reporting), all counts as buckets. */
export interface UsageDailyActivity {
  /** Messages the User wrote. */
  user_messages: UsageCountBucket;
  /** Chats she wrote in. */
  chats_active: UsageCountBucket;
  /** Members' replies. */
  replies: UsageCountBucket;
  turns_failed: UsageCountBucket;
  turns_stopped: UsageCountBucket;
  /** Ended by the app's quit or found still running at its next start. */
  turns_interrupted: UsageCountBucket;
  /** The classes of the failures (usageTurns.ts), sorted; "none". */
  failure_kinds: string;
  /** The provider families of the members that replied, sorted; "none". */
  providers_replied: string;
  /** Which provider family failed how and how often: "family:kind:bucket"
   *  for each family and kind of failure, sorted; "none" (usageFailurePairs). */
  failures_by_provider: string;
}

export interface UsageDailyActive extends UsageDailyActivity {
  /** The UTC day it is sent for (usageTurns.ts usageUtcDay). */
  day: string;
  /** Days since the day of the one before; "0" when none was sent before. */
  days_since_last_active: UsageCountBucket;
}

/** The attributes only a first turn's outcome carries (and the member's
 *  provider family; `waiting_for` it shares with first_turn_waiting). */
export const USAGE_FIRST_TURN_KEYS = ["turn_outcome", "failure_kind", "turn_duration", "attempt", "waiting_for"] as const;

export interface UsageFirstTurnOutcome {
  turn_outcome: UsageTurnOutcome;
  /** Only when it failed or did not start. */
  failure_kind?: UsageFailureKind;
  turn_duration?: UsageTurnDuration;
  /** Which turn before the first reply: 1 to USAGE_FIRST_TURN_ATTEMPTS. */
  attempt: number;
  provider_family?: UsageProviderFamily;
  /** Only when it was interrupted: what it waited for on a card then. */
  waiting_for?: UsageWaitingFor;
}

/** The attributes only a first turn still running carries (and the member's
 *  provider family; `waiting_for` it shares with first_turn_outcome). */
export const USAGE_FIRST_TURN_WAITING_KEYS = ["elapsed", "turn_state", "waiting_for", "output_seen", "window_in_front"] as const;

export interface UsageFirstTurnWaiting {
  /** How long after it started. */
  elapsed: UsageFirstTurnWaitingMark;
  turn_state: UsageTurnState;
  waiting_for: UsageWaitingFor;
  /** The member had shown something of its turn: text or a step. */
  output_seen: boolean;
  /** A window of the app was the one in front (focused). */
  window_in_front: boolean;
  provider_family?: UsageProviderFamily;
}

/** The attributes only an unknown session record carries (and its CLI, as the provider family). */
export const USAGE_UNKNOWN_SESSION_RECORD_KEYS = ["record_kind", "record_cli_version"] as const;

export interface UsageUnknownSessionRecord {
  provider_family: UsageProviderFamily;
  /** Where the CLI keeps it and the kind's own name ("attachment.auto_mode_rules"), or "other". */
  record_kind: string;
  /** The CLI's version, as its session names it; "other" when it names none. */
  record_cli_version: string;
}

/** What stands for a kind's name or a version that is not plainly one. */
const NOT_PLAIN = "other";
const RECORD_KIND_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
/** An id where a kind's name should be: a UUID, or a long run of digits and hex letters. */
const ID_PATTERN = /[0-9a-f]{8}-?[0-9a-f]{4}|[0-9a-f]{12}/i;
const CLI_VERSION_PATTERN = /^\d{1,5}\.\d{1,5}\.\d{1,8}(?:-[0-9A-Za-z.]{1,24})?$/;

export function isUsageRecordKind(value: unknown): value is string {
  return typeof value === "string" && RECORD_KIND_PATTERN.test(value) && !ID_PATTERN.test(value);
}

export function isUsageRecordCliVersion(value: unknown): value is string {
  return value === NOT_PLAIN || (typeof value === "string" && CLI_VERSION_PATTERN.test(value));
}

/** An unknown record as the signal tells it; undefined for a CLI that is none of the known. */
export function usageUnknownSessionRecord(cli: string, met: { kind: string; cliVersion?: string }): UsageUnknownSessionRecord | undefined {
  const family = usageProviderFamily({ kind: cli });
  return family && {
    provider_family: family,
    record_kind: isUsageRecordKind(met.kind) ? met.kind : NOT_PLAIN,
    record_cli_version: isUsageRecordCliVersion(met.cliVersion) ? met.cliVersion : NOT_PLAIN
  };
}

/** A chat's view, as chatViewFor (shared/mainSession.ts) reads it. */
export type UsageChatView = "classic" | "sessions";

/** How long before the snapshot a User message makes a chat active. The
 *  snapshot goes at the first chance in an ISO week, so the week it names
 *  has barely begun: the seven days before it are the week of use. */
export const USAGE_ACTIVE_CHAT_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** Roles the person made that are still in use (not deleted). */
export function usageCustomRoleCount(roles: ReadonlyArray<{ id: string; builtIn?: boolean; archivedAt?: string }>): number {
  return roles.filter((role) => !role.builtIn && !role.archivedAt && !USAGE_BUILTIN_ROLE_IDS.has(role.id)).length;
}

/** The weekly numbers from each chat's members and the roles the person
 *  made. Members are counted once across chats (the same saved member in
 *  three chats is one member); the Assistant is never counted. */
export function usageWeeklySnapshot(
  week: string,
  chats: ReadonlyArray<ReadonlyArray<{ roleConfigId?: unknown; participantConfigId?: unknown; handle?: unknown }>>,
  customRolesCount: number,
  /** The view of each chat with a User message in the week of use. */
  activeChatViews: ReadonlyArray<UsageChatView> = []
): UsageWeeklySnapshot {
  const members = new Set<string>();
  const roles = new Set<string>();
  let maxInChat = 0;
  let chatsWithTwoPlus = 0;
  for (const chat of chats) {
    const added = chat.filter((member) => member && member.roleConfigId !== USAGE_ASSISTANT_ROLE_ID);
    maxInChat = Math.max(maxInChat, added.length);
    if (added.length >= 2) chatsWithTwoPlus += 1;
    for (const member of added) {
      const key = typeof member.participantConfigId === "string" && member.participantConfigId
        ? `config:${member.participantConfigId}`
        : `handle:${typeof member.handle === "string" ? member.handle.toLowerCase() : ""}:${String(member.roleConfigId ?? "")}`;
      members.add(key);
      if (typeof member.roleConfigId === "string" && member.roleConfigId) roles.add(member.roleConfigId);
    }
  }
  const builtIn = [...roles].filter((role) => USAGE_BUILTIN_ROLE_IDS.has(role)).sort();
  return {
    week,
    members_total: usageCountBucket(members.size),
    max_members_in_chat: usageCountBucket(maxInChat),
    chats_with_2plus_members: usageCountBucket(chatsWithTwoPlus),
    distinct_roles_in_use: roles.size,
    custom_roles_count: Math.max(0, Math.floor(customRolesCount)),
    builtin_roles_in_use: builtIn.length > 0 ? builtIn.join(",") : "none",
    chats_sessions_view_active: usageCountBucket(activeChatViews.filter((view) => view === "sessions").length),
    chats_classic_view_active: usageCountBucket(activeChatViews.filter((view) => view === "classic").length)
  };
}

export const USAGE_PROVIDER_FAMILIES = [
  "claude-code",
  "codex",
  "antigravity",
  "grok",
  "glm",
  "kimi",
  "minimax",
  "deepseek",
  "anthropic-api",
  "openai-api",
  "gemini-api",
  "custom"
] as const;

export type UsageProviderFamily = typeof USAGE_PROVIDER_FAMILIES[number];

/** Failures counted by the member's provider family and the kind of failure,
 *  as `failures_by_provider` carries them: "antigravity:network:1,
 *  claude-code:other:3-5" (no spaces), sorted; "none" when nothing failed.
 *  Only known families, kinds and buckets, each pair once. */
export function usageFailurePairs(counts: ReadonlyMap<UsageProviderFamily, ReadonlyMap<UsageFailureKind, number>>): string {
  const items: string[] = [];
  for (const family of USAGE_PROVIDER_FAMILIES) {
    for (const kind of USAGE_FAILURE_KINDS) {
      const count = counts.get(family)?.get(kind) ?? 0;
      if (count > 0) items.push(`${family}:${kind}:${usageCountBucket(count)}`);
    }
  }
  return items.length > 0 ? items.sort().join(",") : "none";
}

/** Whether a value is such a list: nothing else can leave in it. */
export function isUsageFailurePairs(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value === "none") return true;
  const items = value.split(",");
  if (items.length > USAGE_PROVIDER_FAMILIES.length * USAGE_FAILURE_KINDS.length) return false;
  const pairs = new Set<string>();
  return items.every((item, index) => {
    const [family, kind, bucket, ...rest] = item.split(":");
    if (rest.length > 0 || !family || !kind || !bucket) return false;
    if (!(USAGE_PROVIDER_FAMILIES as readonly string[]).includes(family) || !(USAGE_FAILURE_KINDS as readonly string[]).includes(kind)) return false;
    if (bucket === "0" || !(USAGE_COUNT_BUCKETS as readonly string[]).includes(bucket)) return false;
    const pair = `${family}:${kind}`;
    if (pairs.has(pair)) return false;
    pairs.add(pair);
    return index === 0 || items[index - 1]! < item;
  });
}

export const USAGE_INSTALL_COHORTS = ["new", "existing"] as const;

export type UsageInstallCohort = typeof USAGE_INSTALL_COHORTS[number];

export const USAGE_OS_VALUES = ["mac", "win", "linux", "other"] as const;

export type UsageOs = typeof USAGE_OS_VALUES[number];

/** The flags `cli_ready` carries: which CLIs are ready. */
export const USAGE_READY_ATTRIBUTES = ["claude_code_ready", "codex_ready", "antigravity_ready"] as const;

export type UsageReadyAttribute = typeof USAGE_READY_ATTRIBUTES[number];

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

export function isUsageProviderFamily(value: unknown): value is UsageProviderFamily {
  return isOneOf(USAGE_PROVIDER_FAMILIES, value);
}

export function isUsageInstallCohort(value: unknown): value is UsageInstallCohort {
  return isOneOf(USAGE_INSTALL_COHORTS, value);
}

export function isUsageOs(value: unknown): value is UsageOs {
  return isOneOf(USAGE_OS_VALUES, value);
}

export function isUsageReadyAttribute(value: unknown): value is UsageReadyAttribute {
  return isOneOf(USAGE_READY_ATTRIBUTES, value);
}

/** The release every report from this app carries. The system is in it
 *  because Sentry counts active installs only by release and environment. */
const CRASH_REPORT_RELEASE_PREFIX = "AccordAgents@";

export function usageOs(platform: string): UsageOs {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "win";
  if (platform === "linux") return "linux";
  return "other";
}

/** "AccordAgents@1.11.9+mac", "AccordAgents@1.11.9-beta.1+win". */
export function crashReportReleaseName(version: string, platform: string): string {
  return `${CRASH_REPORT_RELEASE_PREFIX}${version}+${usageOs(platform)}`;
}

// A language tag and nothing else: "en", "zh-CN", "zh-Hans-CN", "es-419".
const LOCALE_PATTERN = /^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}|\d{3}))?$/i;

/** The form `usageLocale` writes, which is all a signal may carry. */
export const USAGE_LOCALE_PATTERN = /^(?:other|[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?)$/;

/** The first candidate that is a plain language tag, written the usual way
 *  ("zh-Hans-CN"); "other" when none is. Variants, extensions and private
 *  parts are never kept. */
export function usageLocale(candidates: ReadonlyArray<unknown>): string {
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const match = LOCALE_PATTERN.exec(candidate.trim().replace(/_/g, "-"));
    if (!match) continue;
    const [, language, script, region] = match;
    return [
      language.toLowerCase(),
      ...(script ? [script[0].toUpperCase() + script.slice(1).toLowerCase()] : []),
      ...(region ? [region.toUpperCase()] : [])
    ].join("-");
  }
  return "other";
}

const HOST_VENDOR_FAMILIES: Readonly<Record<string, UsageProviderFamily>> = {
  anthropic: "anthropic-api",
  openai: "openai-api",
  google: "gemini-api",
  zai: "glm",
  moonshot: "kimi",
  minimax: "minimax",
  deepseek: "deepseek",
  custom: "custom"
};

const CLI_FAMILIES: Readonly<Record<string, UsageProviderFamily>> = {
  "claude-code": "claude-code",
  "codex-cli": "codex",
  "gemini-cli": "antigravity",
  "grok-cli": "grok"
};

/** A member's provider family: an added provider by its vendor (any endpoint
 *  of the User's own is just "custom"), otherwise the CLI it runs. */
export function usageProviderFamily(member: { kind?: unknown; hostId?: unknown; hostVendor?: unknown }): UsageProviderFamily | undefined {
  if (typeof member.hostVendor === "string" && member.hostVendor) {
    return HOST_VENDOR_FAMILIES[member.hostVendor] ?? "custom";
  }
  if (typeof member.hostId === "string" && member.hostId.trim()) {
    return "custom";
  }
  return typeof member.kind === "string" ? CLI_FAMILIES[member.kind] : undefined;
}

/** The provider families of one chat's members. */
export function usageMemberFamilies(members: ReadonlyArray<{ kind?: unknown; hostId?: unknown; hostVendor?: unknown } | null | undefined>): Set<UsageProviderFamily> {
  const families = new Set<UsageProviderFamily>();
  for (const member of members) {
    const family = usageProviderFamily(member ?? {});
    if (family) families.add(family);
  }
  return families;
}

/** What every signal says about the installation. */
export interface UsageSignalContext {
  os: UsageOs;
  appVersion: string;
  locale: string;
  cohort: UsageInstallCohort;
  /** One of the team's own installations: the numbers about real people
   *  leave it out (`!team_device:true`). */
  teamDevice: boolean;
}

/** What a signal may add: which CLIs are ready, or a provider family. */
export type UsageSignalExtra = Partial<Record<UsageReadyAttribute, boolean>> & {
  provider_family?: UsageProviderFamily;
};

export type UsageSignalAttributes = Record<string, string | boolean | number>;

/** The attributes a signal is sent with, and the only ones a usage record
 *  may leave the computer with besides what Sentry adds itself. */
export const USAGE_SIGNAL_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  "milestone",
  "install_cohort",
  "os",
  "app_version",
  "locale",
  "team_device",
  ...USAGE_READY_ATTRIBUTES,
  "provider_family",
  ...USAGE_WEEKLY_SNAPSHOT_KEYS,
  ...USAGE_DAILY_ACTIVE_KEYS,
  ...USAGE_FIRST_TURN_KEYS,
  ...USAGE_FIRST_TURN_WAITING_KEYS,
  ...USAGE_UNKNOWN_SESSION_RECORD_KEYS
]);

export function usageSignalAttributes(name: UsageSignalName, context: UsageSignalContext, extra: UsageSignalExtra = {}): UsageSignalAttributes {
  const attributes: UsageSignalAttributes = {
    milestone: name,
    install_cohort: context.cohort,
    os: context.os,
    app_version: context.appVersion,
    locale: context.locale,
    team_device: context.teamDevice
  };
  for (const key of USAGE_READY_ATTRIBUTES) {
    const value = extra[key];
    if (typeof value === "boolean") attributes[key] = value;
  }
  if (isUsageProviderFamily(extra.provider_family)) {
    attributes.provider_family = extra.provider_family;
  }
  return attributes;
}

/** The only attributes of the turned-off signal, besides what Sentry adds. */
export const USAGE_REPORTS_TURNED_OFF_KEYS: ReadonlySet<string> = new Set(["milestone", "team_device"]);

/** The turned-off signal's attributes: its name and whether the
 *  installation is one of the team's, so the team's own can be left out. */
export function usageReportsTurnedOffAttributes(teamDevice: boolean): UsageSignalAttributes {
  return { milestone: USAGE_REPORTS_TURNED_OFF, team_device: teamDevice };
}

/** A weekly snapshot's attributes: the usual ones and its numbers. */
export function usageWeeklySnapshotAttributes(context: UsageSignalContext, snapshot: UsageWeeklySnapshot): UsageSignalAttributes {
  return { ...usageSignalAttributes(USAGE_WEEKLY_SNAPSHOT, context), ...snapshot };
}

/** A daily signal's attributes: the usual ones and the day's numbers. */
export function usageDailyActiveAttributes(context: UsageSignalContext, daily: UsageDailyActive): UsageSignalAttributes {
  return { ...usageSignalAttributes(USAGE_DAILY_ACTIVE, context), ...daily };
}

/** A first turn's outcome: the usual attributes, how it ended and on which
 *  provider family. */
export function usageFirstTurnOutcomeAttributes(context: UsageSignalContext, turn: UsageFirstTurnOutcome): UsageSignalAttributes {
  const attributes: UsageSignalAttributes = {
    ...usageSignalAttributes(USAGE_FIRST_TURN_OUTCOME, context, turn.provider_family ? { provider_family: turn.provider_family } : {}),
    turn_outcome: turn.turn_outcome,
    attempt: turn.attempt
  };
  if ((turn.turn_outcome === "failed" || turn.turn_outcome === "not_started") && turn.failure_kind &&
      (USAGE_FAILURE_KINDS as readonly string[]).includes(turn.failure_kind)) {
    attributes.failure_kind = turn.failure_kind;
  }
  if (turn.turn_duration) attributes.turn_duration = turn.turn_duration;
  if (turn.turn_outcome === "interrupted" && turn.waiting_for) attributes.waiting_for = turn.waiting_for;
  return attributes;
}

/** A first turn still running: the usual attributes, how long after its
 *  start, what it was doing and on which provider family. */
export function usageFirstTurnWaitingAttributes(context: UsageSignalContext, turn: UsageFirstTurnWaiting): UsageSignalAttributes {
  return {
    ...usageSignalAttributes(USAGE_FIRST_TURN_WAITING, context, turn.provider_family ? { provider_family: turn.provider_family } : {}),
    elapsed: turn.elapsed,
    turn_state: turn.turn_state,
    waiting_for: turn.waiting_for,
    output_seen: turn.output_seen,
    window_in_front: turn.window_in_front
  };
}

/** An unknown session record: the usual attributes, whose record it is and its kind's name. */
export function usageUnknownSessionRecordAttributes(context: UsageSignalContext, record: UsageUnknownSessionRecord): UsageSignalAttributes {
  return { ...usageSignalAttributes(USAGE_UNKNOWN_SESSION_RECORD, context), ...record };
}
