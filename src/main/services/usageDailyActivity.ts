import type { ChatActivityRow } from "./storage/types";
import {
  USAGE_PROVIDER_FAMILIES, usageCountBucket, usageFailurePairs, usageProviderFamily, type UsageDailyActivity, type UsageProviderFamily
} from "../../shared/usageSignals";
import { USAGE_FAILURE_KINDS, usageTurnResult, usageValueList, type UsageFailureKind } from "../../shared/usageTurns";

/** How long before a daily signal's period a turn may have started and still
 *  end in it: a CLI turn's timeout is at most seven days
 *  (shared/cliAgentRunSettings.ts). */
export const USAGE_TURN_LOOKBACK_MS = 7 * 24 * 60 * 60_000;

/** The longest period one daily signal counts: the one before it went on an
 *  earlier day of use, and nothing is used between days of use. */
export const USAGE_DAILY_PERIOD_MAX_MS = 30 * 24 * 60 * 60_000;

/** How long before the daily signal goes its period ends: a reply that ended
 *  just before is saved (or comes from the User's server) after the period is
 *  read, and so counts in the next period rather than in none. */
export const USAGE_DAILY_SETTLE_MS = 10 * 60_000;

/** How long a reply swept as still running (by the quit, a start, or as its
 *  run was gone) waits for its run's own result, which replaces it when it
 *  does come (chat/runs/interruptions.ts); after that the turn was
 *  interrupted. */
export const USAGE_SWEPT_TURN_GRACE_MS = 10 * 60_000;

function moment(value: unknown): number {
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

/** When a reply's turn ended: its start and how long it worked; one swept as
 *  still running, once its run's own result could no longer replace it;
 *  otherwise when its bubble was made. */
function turnEndedAt(row: ChatActivityRow): number {
  if (row.recovered) {
    const recovered = moment(row.recoveredAt);
    if (Number.isFinite(recovered)) return recovered + USAGE_SWEPT_TURN_GRACE_MS;
  }
  const worked = typeof row.workedMs === "number" ? row.workedMs : Number.NaN;
  const started = Number.isFinite(moment(row.turnStartedAt)) ? moment(row.turnStartedAt) : moment(row.createdAt);
  return Number.isFinite(worked) && worked >= 0 ? started + worked : moment(row.createdAt);
}

/** What the User and the members did in [since, until): her messages by
 *  when she wrote them, the members' turns by when they ended, so a turn is
 *  counted in exactly one period however long it ran. */
export function usageDailyActivity(rows: ReadonlyArray<ChatActivityRow>, since: string, until: string): UsageDailyActivity {
  const from = Date.parse(since);
  const to = Date.parse(until);
  const inPeriod = (at: number) => Number.isFinite(at) && at >= from && at < to;
  let userMessages = 0;
  const chats = new Set<string>();
  let replies = 0;
  let failed = 0;
  let stopped = 0;
  let interrupted = 0;
  const failureKinds = new Set<UsageFailureKind>();
  const families = new Set<UsageProviderFamily>();
  const failuresByFamily = new Map<UsageProviderFamily, Map<UsageFailureKind, number>>();
  for (const row of rows) {
    if (row.role === "user") {
      if (row.hidden === true || row.hidden === 1 || !inPeriod(moment(row.createdAt))) continue;
      userMessages += 1;
      chats.add(row.conversationId);
      continue;
    }
    const result = usageTurnResult({
      role: row.role,
      status: row.status,
      content: row.content,
      hasContent: row.hasContent,
      hidden: row.hidden === true || row.hidden === 1,
      request: row.request,
      turnContinues: row.turnContinues === true || row.turnContinues === 1,
      terminalReason: row.terminalReason,
      recovered: row.recovered
    });
    if (!result || !inPeriod(turnEndedAt(row))) continue;
    const family = usageProviderFamily({ kind: row.memberKind, hostId: row.memberHostId, hostVendor: row.memberHostVendor });
    if (result.outcome === "replied") {
      replies += 1;
      if (family) families.add(family);
    } else if (result.outcome === "failed") {
      failed += 1;
      if (result.failureKind) {
        failureKinds.add(result.failureKind);
        // A member removed from its chat has no family left: counted above only.
        if (family) {
          const kinds = failuresByFamily.get(family) ?? new Map<UsageFailureKind, number>();
          kinds.set(result.failureKind, (kinds.get(result.failureKind) ?? 0) + 1);
          failuresByFamily.set(family, kinds);
        }
      }
    } else if (result.outcome === "stopped") {
      stopped += 1;
    } else {
      interrupted += 1;
    }
  }
  return {
    user_messages: usageCountBucket(userMessages),
    chats_active: usageCountBucket(chats.size),
    replies: usageCountBucket(replies),
    turns_failed: usageCountBucket(failed),
    turns_stopped: usageCountBucket(stopped),
    turns_interrupted: usageCountBucket(interrupted),
    failure_kinds: usageValueList(USAGE_FAILURE_KINDS, failureKinds),
    providers_replied: usageValueList(USAGE_PROVIDER_FAMILIES, families),
    failures_by_provider: usageFailurePairs(failuresByFamily)
  };
}
