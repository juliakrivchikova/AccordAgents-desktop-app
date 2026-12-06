import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { PlanUsage } from "./cliAgents/usage/planUsage";
import test from "node:test";

import {
  antigravityPlanUsage, claudePlanUsage, codexPlanUsage, codexWindowLabel, grokPlanUsage, mergeClaudeRateLimitEvent, mergeCodexRateLimitsUpdate
} from "./cliPlanUsage";

// The shapes below are the CLIs' real answers on 2026-11-27 (ids removed):
// Claude Code 2.1.329 `get_usage` on a Max plan, Codex 0.155
// `account/rateLimits/read` on Pro Lite, agy 1.5 `/usage --output-format json`.
const claudeGetUsage = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: null,
    seven_day: { utilization: 89, resets_at: "2026-11-29T16:00:00.251735+00:00" },
    seven_day_opus: null,
    seven_day_sonnet: null,
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, currency: null },
    limits: [
      { kind: "weekly_all", group: "weekly", percent: 89, severity: "warning", resets_at: "2026-11-29T16:00:00.251735+00:00", scope: null, is_active: true },
      { kind: "weekly_scoped", group: "weekly", percent: 23, severity: "normal", resets_at: "2026-11-29T16:00:00.251974+00:00",
        scope: { model: { id: null, display_name: "Fable" }, surface: null }, is_active: false }
    ],
    model_scoped: [{ display_name: "Fable", utilization: 23, resets_at: "2026-11-29T16:00:00.251974+00:00" }]
  }
};

const rateLimitEvent = (info: Record<string, unknown>) => ({ type: "rate_limit_event", rate_limit_info: info, uuid: "u", session_id: "s" });

test("Incomplete reads preserve the last Claude windows and forced checks respect Retry-After", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const answers: Array<Record<string, unknown> | Error> = [claudeGetUsage, { rate_limits_available: true, rate_limits: null },
    new Error("429 Retry-After: 120"), { rate_limits_available: false }];
  const service = new PlanUsage({
    warmAgents: { entries: new Map([["member", { providerKind: "claude-code", ownSignIn: true, closed: false,
      cliCapabilities: () => new Set(["get_usage_detached_v1"]), control: async () => {
        const response = answers.shift();
        if (!response || response instanceof Error) throw response;
        return response;
      }
    }]]) },
    cliRuns: { codexExecutableForRun: async () => "codex", writeDebugLog: async () => {} }
  }, {});
  const off = service.onChanged(() => {});
  const check = () => service.refresh("claude-code", "check");
  await check();
  const original = service.list()[0];
  t.mock.timers.tick(1001);
  await check();
  assert.equal(service.list()[0].failure, "read-failed");
  assert.deepEqual(service.list()[0].windows, original.windows);
  assert.equal(service.list()[0].checkedAt, original.checkedAt);
  t.mock.timers.tick(5001);
  await check();
  const failedAt = service.list()[0].attemptedAt;
  t.mock.timers.tick(119999);
  await check();
  assert.equal(service.list()[0].attemptedAt, failedAt);
  t.mock.timers.tick(2);
  await check();
  assert.equal(service.list()[0].hasPlanLimits, false);
  assert.equal(answers.length, 0);
  off();
});

test("Claude: /usage's rows, the server's severity and headline, and an event newer than the read", () => {
  const read = claudePlanUsage({ usage: { value: claudeGetUsage, at: "2026-11-27T10:00:00.000Z" } });
  assert.deepEqual(read?.windows.map((w) => [w.label, w.usedPercent, w.tone]), [
    ["Current week (all models)", 89, "warning"],
    ["Current week (Fable)", 23, "normal"]
  ]);
  assert.equal(read?.plan, "Max plan");
  assert.equal(read?.headlineId, "seven_day");
  assert.deepEqual(read?.facts, [{ label: "Extra usage", value: "Off" }]);
  assert.equal(read?.refused, undefined);

  // A response later the CLI says the week is used up and requests are refused.
  const readAt = { value: claudeGetUsage, at: "2026-11-27T10:00:00.000Z" };
  const refused = claudePlanUsage(mergeClaudeRateLimitEvent({ usage: readAt }, rateLimitEvent({
    status: "rejected", rateLimitType: "seven_day", utilization: 1, resetsAt: 1796306400,
    unifiedWindows: {
      five_hour: { utilization: 0.12, resetsAt: 1796220000, status: "allowed" },
      seven_day: { utilization: 1, resetsAt: 1796306400, status: "rejected" }
    }
  }), "2026-11-27T10:05:00.000Z"));
  assert.deepEqual(refused?.windows.map((w) => [w.id, w.usedPercent, w.tone]), [
    ["five_hour", 12, "normal"], ["seven_day", 100, "reached"], ["model:Fable", 23, "normal"]
  ]);
  assert.equal(refused?.refused, true);
  assert.equal(refused?.headlineId, "seven_day");

  // Extra usage covers it: past the limit, but not refused.
  const covered = claudePlanUsage(mergeClaudeRateLimitEvent({}, rateLimitEvent({
    status: "rejected", overageStatus: "allowed", rateLimitType: "seven_day",
    unifiedWindows: { seven_day: { utilization: 1.02, resetsAt: 1796306400, status: "rejected" } }
  }), "2026-11-27T10:05:00.000Z"));
  assert.deepEqual(covered?.windows.map((w) => [w.usedPercent, w.tone]), [[100, "warning"]]);
  assert.equal(covered?.refused, undefined);
});

test("Claude: a model's own limit refuses, leads, and stays through later events about other windows", () => {
  const usage = { value: claudeGetUsage, at: "2026-11-27T10:00:00.000Z" };
  // The "Fable limit" in Claude Code, while the general windows are fine.
  const byModel = mergeClaudeRateLimitEvent({ usage }, rateLimitEvent({
    status: "rejected", rateLimitType: "seven_day_overage_included", utilization: 1, resetsAt: 1796306400,
    unifiedWindows: {
      five_hour: { utilization: 0.12, resetsAt: 1796220000, status: "allowed" },
      seven_day: { utilization: 0.4, resetsAt: 1796306400, status: "allowed" }
    }
  }), "2026-11-27T10:05:00.000Z");
  const first = claudePlanUsage(byModel);
  assert.deepEqual(first?.windows.find((w) => w.id === "model:Fable"), {
    id: "model:Fable", label: "Current week (Fable)", model: "Fable", usedPercent: 100, resetsAt: "2026-12-03T14:00:00.000Z", tone: "reached"
  });
  assert.equal(first?.headlineId, "model:Fable");
  assert.equal(first?.refused, true);
  // An Opus reply later reports only the general windows: Fable is still used up.
  const later = claudePlanUsage(mergeClaudeRateLimitEvent(byModel, rateLimitEvent({
    status: "allowed", rateLimitType: "seven_day",
    unifiedWindows: { five_hour: { utilization: 0.15, resetsAt: 1796220000, status: "allowed" }, seven_day: { utilization: 0.41, resetsAt: 1796306400, status: "allowed" } }
  }), "2026-11-27T10:10:00.000Z"));
  assert.deepEqual(later?.windows.map((w) => [w.id, w.usedPercent, w.tone]), [
    ["five_hour", 15, "normal"], ["seven_day", 41, "normal"], ["model:Fable", 100, "reached"]
  ]);
});

test("Claude: an account without plan limits, and an event that reports none", () => {
  assert.equal(claudePlanUsage({ usage: { value: { rate_limits_available: false, rate_limits: null }, at: "2026-11-27T10:00:00.000Z" } })?.hasPlanLimits, false);
  // API-key sessions' events carry no windows: nothing to show.
  assert.equal(claudePlanUsage(mergeClaudeRateLimitEvent({}, rateLimitEvent({ status: "allowed" }), "2026-11-27T10:00:00.000Z")), undefined);
});

const codexRead = {
  ordinaryUsageAllowed: true,
  rateLimits: {
    limitId: "codex", limitName: null, normalModelSlug: null,
    primary: { usedPercent: 18, windowDurationMins: 10080, resetsAt: 1796306815 },
    secondary: null,
    credits: { hasCredits: true, unlimited: false, balance: "61409.5644690000" },
    individualLimit: null, spendControlReached: false, planType: "prolite", rateLimitReachedType: null
  },
  rateLimitResetCredits: { availableCount: 2, credits: null },
  accountId: "account-id",
  rateLimitUpsell: null
};

test("A restarted machine preserves hub readings unless the imported sign-in actually changed", async () => {
  let env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: "/profile/original" };
  const usage = new PlanUsage({
    warmAgents: { entries: new Map() },
    cliRuns: { codexExecutableForRun: async () => { throw new Error("unexpected CLI read"); }, writeDebugLog: async () => {} }
  }, { manualReadinessEnvironment: async () => ({ env }) });
  await usage.rememberEnvironment();
  env = { ...env, UNRELATED_SETTING: "on" };
  await usage.environmentChanged();
  assert.deepEqual(usage.list(), [], "an untouched hub snapshot keeps its figures and original age across startup");
  env = { ...env, CLAUDE_CONFIG_DIR: "/profile/another" };
  await usage.environmentChanged();
  assert.deepEqual(usage.list().map((s) => [s.provider, s.invalidated]), [["claude-code", true]]);
});

test("A poll observing a new sign-in before the Settings notification drops the previous account", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let env = { CODEX_HOME: "/test/account-a" };
  const entry = { providerKind: "codex-cli" as const, closed: false, get ownSignIn(): boolean { return usage.codexEpoch === 0; },
    readCodexAccount: async (method: string) => method === "account/read" ? { account: { type: "chatgpt" } } : codexRead };
  const usage: PlanUsage = new PlanUsage({
    warmAgents: { entries: new Map([["member", entry]]) },
    cliRuns: { codexExecutableForRun: async () => { throw new Error("new account has no CLI"); }, writeDebugLog: async () => {} }
  }, { manualReadinessEnvironment: async () => ({ env }) });
  const off = usage.onChanged(() => {});
  await usage.refresh("codex-cli");
  assert.equal(usage.list()[0].windows[0].usedPercent, 18);
  env = { CODEX_HOME: "/test/account-b" };
  t.mock.timers.tick(1001);
  await usage.refresh("codex-cli", "check");
  await usage.environmentChanged();
  assert.equal(usage.codexEpoch, 1);
  assert.deepEqual(usage.list()[0].windows, []);
  assert.equal(usage.list()[0].failure, "read-failed");
  off();
});

test("A late full read preserves concurrent Codex updates and cannot restore a previous login", async () => {
  const events = new EventEmitter();
  let env: NodeJS.ProcessEnv = {};
  const started = once(events, "started");
  const service = new PlanUsage({
    warmAgents: { entries: new Map([["member", { providerKind: "codex-cli", closed: false, ownSignIn: true,
      readCodexAccount: async (method) => {
        if (method === "account/read") return { account: { type: "chatgpt" } };
        events.emit("started");
        return (await once(events, "response"))[0];
      }
    }]]) },
    cliRuns: { codexExecutableForRun: async () => { throw new Error("unexpected cold read"); }, writeDebugLog: async () => {} }
  }, { manualReadinessEnvironment: async () => ({ env }) });
  const off = service.onChanged(() => {});
  const update = (usedPercent: number) => ({ rateLimits: { limitId: "codex", primary: { usedPercent, windowDurationMins: 300 } } });
  service.noteCodexRateLimitsUpdated(update(21));
  assert.equal(service.list()[0]?.windows[0]?.usedPercent, 21);
  const read = service.refresh("codex-cli", "check");
  await started;
  service.noteCodexRateLimitsUpdated(update(22));
  events.emit("response", { ...codexRead, rateLimits: update(19).rateLimits });
  await read;
  assert.equal(service.list()[0]?.windows[0]?.usedPercent, 22);
  assert.equal(service.list()[0]?.needsVerification, true);
  env = { CLAUDE_CODE_SILENT_TURN_INTERVAL_MS: "60000" };
  const epoch = service.codexEpoch;
  await service.environmentChanged();
  assert.equal(service.codexEpoch, epoch);
  assert.equal(service.list().find((s) => s.provider === "codex-cli")?.windows[0]?.usedPercent, 22);
  env = { CODEX_HOME: "/test/new-codex-profile" };
  await service.environmentChanged();
  assert.notEqual(service.codexEpoch, epoch);
  service.invalidate("codex-cli");
  const second = once(events, "started");
  const stale = service.refresh("codex-cli", "check");
  await second;
  service.invalidate("codex-cli");
  events.emit("response", codexRead);
  await stale;
  assert.equal(service.list().find((s) => s.provider === "codex-cli")?.invalidated, true);
  const third = once(events, "started");
  service.noteCodexRateLimitsUpdated(update(100));
  const recovered = service.refresh("codex-cli", "check");
  await third;
  events.emit("response", { ...codexRead, rateLimits: update(0).rateLimits });
  await recovered;
  assert.equal(service.list().find((s) => s.provider === "codex-cli")?.windows[0]?.usedPercent, 0);
  off();
});

test("Codex: its windows by length, plan and credits; the warning from 75%; a refusal", () => {
  const read = codexPlanUsage(codexRead, { account: { type: "chatgpt", planType: "prolite" } }, "2026-11-27T10:00:00.000Z");
  assert.deepEqual(read?.windows.map((w) => [w.label, w.usedPercent, w.tone, w.resetsAt]), [["Weekly limit", 18, "normal", "2026-12-03T14:06:55.000Z"]]);
  assert.equal(read?.plan, "Pro Lite plan");
  assert.deepEqual(read?.facts, [{ label: "Credits", value: "61,409" }, { label: "Limit resets available", value: "2" }]);
  assert.match(read?.accountKey ?? "", /^[0-9a-f]{12}$/);

  const later = mergeCodexRateLimitsUpdate(codexRead, { rateLimits: {
    limitId: "codex", primary: { usedPercent: 76, windowDurationMins: 10080, resetsAt: 1796306815 },
    secondary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1796230000 },
    credits: null, planType: null, rateLimitReachedType: "rate_limit_reached"
  } });
  const refused = codexPlanUsage(later, undefined, "2026-11-27T10:05:00.000Z");
  const sparse = mergeCodexRateLimitsUpdate(later, { rateLimits: { secondary: null, spendControlReached: null, rateLimitReachedType: null } });
  assert.deepEqual(codexPlanUsage(sparse, undefined, "2026-11-27T10:05:00.000Z"), refused);
  assert.deepEqual(refused?.windows.map((w) => [w.label, w.tone]), [["5h limit", "reached"], ["Weekly limit", "warning"]]);
  assert.equal(refused?.refused, true);
  assert.equal(refused?.plan, "Pro Lite plan", "a sparse update keeps what it does not carry");
  assert.deepEqual(refused?.facts[0], { label: "Credits", value: "61,409" });

  assert.equal(codexPlanUsage(codexRead, { account: { type: "apiKey" } }, "2026-11-27T10:00:00.000Z")?.hasPlanLimits, false);

  // A partial notification cannot grant ordinary usage.
  const blocked = { ...codexRead, ordinaryUsageAllowed: false };
  assert.equal(codexPlanUsage(blocked, undefined, "2026-11-27T10:00:00.000Z")?.refused, true);
  const answered = mergeCodexRateLimitsUpdate(blocked, { rateLimits: { limitId: "codex", primary: { usedPercent: 19, windowDurationMins: 10080 }, rateLimitReachedType: null } });
  assert.equal(codexPlanUsage(answered, undefined, "2026-11-27T10:05:00.000Z")?.refused, true);

  // A named bucket (a model's own limit) is kept and updated by its limitId.
  const spark = { limitId: "codex_spark", limitName: "GPT-5.3-Codex-Spark", normalModelSlug: "gpt-5.3-codex-spark",
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1796230000 }, secondary: null, rateLimitReachedType: null };
  const withSpark = mergeCodexRateLimitsUpdate({ ...codexRead, rateLimitsByLimitId: { codex: codexRead.rateLimits, codex_spark: spark } },
    { rateLimits: { ...spark, primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1796230000 }, rateLimitReachedType: "rate_limit_reached" } });
  const buckets = codexPlanUsage(withSpark, undefined, "2026-11-27T10:05:00.000Z");
  assert.deepEqual(buckets?.windows.map((w) => [w.id, w.group, w.usedPercent, w.tone]), [
    ["primary", undefined, 18, "normal"], ["codex_spark:primary", "GPT-5.3-Codex-Spark", 100, "reached"]
  ]);
  assert.deepEqual(buckets?.groups, [{ name: "GPT-5.3-Codex-Spark", models: ["gpt-5.3-codex-spark"] }]);
  assert.deepEqual([300, 1440, 10080, 43200].map(codexWindowLabel), ["5h limit", "Daily limit", "Weekly limit", "Monthly limit"]);
});

const agyUsage = {
  status: "SUCCESS",
  command: { name: "usage", data: { groups: [
    { name: "Gemini Models", description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Orchestrator (Neon), Gemini 3.8 Flash",
      buckets: [
        { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.6108688712120056, reset_time: "2026-12-03T09:53:08Z" },
        { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "2026-11-27T03:57:14Z" }
      ] },
    { name: "Claude and GPT models", description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B",
      buckets: [
        { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.2, reset_time: "2026-12-01T00:00:00Z" },
        { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.004, reset_time: "2026-11-27T12:00:00Z" }
      ] }
  ] } }
};

test("Antigravity: remaining turned into used, an unused bucket, groups and their models", () => {
  const read = antigravityPlanUsage(agyUsage, "2026-11-27T10:00:00.000Z");
  assert.deepEqual(read?.windows.map((w) => [w.group, w.label, w.usedPercent, w.tone, Boolean(w.resetsAt)]), [
    ["Gemini Models", "Weekly", 39, "normal", true],
    ["Gemini Models", "5 hours", 0, "normal", true],
    ["Claude and GPT models", "Weekly", 80, "warning", true],
    ["Claude and GPT models", "5 hours", 99, "warning", true]
  ]);
  // Never used: no share, no reset (agy says 1970).
  const unused = antigravityPlanUsage({ command: { data: { groups: [{ name: "G", description: "Models within this group: A",
    buckets: [{ id: "g-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] }] } } }, "2026-11-27T10:00:00.000Z");
  assert.deepEqual(unused?.windows[0], { id: "g-5h", label: "5 hours", group: "G", tone: "normal" });
  assert.deepEqual(read?.groups?.[1].models, ["Claude Opus 5.5", "Claude Sonnet 5.5", "GPT-OSS 120B"]);
  assert.equal(antigravityPlanUsage({ status: "SUCCESS", response: "ok" }, "2026-11-27T10:00:00.000Z"), undefined);
});

const claudeService = (control: () => Promise<Record<string, unknown>>) => new PlanUsage({
  warmAgents: { entries: new Map([["member", { providerKind: "claude-code", ownSignIn: true, closed: false,
    cliCapabilities: () => new Set(["get_usage_detached_v1"]), control }]]) },
  cliRuns: { codexExecutableForRun: async () => "codex", writeDebugLog: async () => {} }
}, {});

test("The User's Refresh reads during the pause after failures; the ring's checks and members' events wait it out", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const answers: Array<Record<string, unknown> | Error> = [new Error("socket hang up"), new Error("429 Retry-After: 120"), claudeGetUsage];
  let asked = 0;
  const service = claudeService(async () => {
    asked++;
    const answer = answers.shift();
    if (!answer || answer instanceof Error) throw answer;
    return answer;
  });
  const off = service.onChanged(() => {});
  await service.refresh("claude-code", "check");
  assert.equal(service.list()[0].failure, "read-failed");
  t.mock.timers.tick(1_001);
  await service.refresh("claude-code", "check");
  await service.refresh("claude-code", "event");
  assert.equal(asked, 1, "the 5 s pause after a failure holds the ring's check and an event");
  await service.refresh("claude-code", "user");
  assert.equal(asked, 2, "the User's Refresh reads at once");
  await service.refresh("claude-code", "user");
  assert.equal(asked, 2, "a second press within a second reads nothing more");
  t.mock.timers.tick(1_001);
  await service.refresh("claude-code", "check");
  assert.equal(asked, 2, "Retry-After holds the ring's checks");
  await service.refresh("claude-code", "user");
  assert.equal(asked, 3);
  assert.equal(service.list()[0].failure, undefined);
  assert.equal(service.list()[0].windows[0].usedPercent, 89);
  off();
});

test("A member's live event with new figures ends a read failure; the same figures leave it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let failing = false;
  const service = new PlanUsage({
    warmAgents: { entries: new Map([["member", { providerKind: "codex-cli", closed: false, ownSignIn: true,
      readCodexAccount: async (method) => {
        if (method === "account/read") return { account: { type: "chatgpt", email: "a@example.com" } };
        if (failing) throw new Error("rate limits unavailable");
        return codexRead;
      }
    }]]) },
    cliRuns: { codexExecutableForRun: async () => { throw new Error("unexpected cold read"); }, writeDebugLog: async () => {} }
  }, {});
  const off = service.onChanged(() => {});
  await service.refresh("codex-cli", "check");
  failing = true;
  t.mock.timers.tick(1_001);
  await service.refresh("codex-cli", "check");
  const failed = service.list()[0];
  assert.equal(failed.failure, "read-failed");
  const update = (usedPercent: number) => ({ rateLimits: { limitId: "codex", primary: { usedPercent, windowDurationMins: 10080, resetsAt: 1796306815 } } });
  service.noteCodexRateLimitsUpdated(update(18));
  assert.equal(service.list()[0].failure, "read-failed", "the same figures prove nothing new");
  assert.equal(service.list()[0].changedAt, failed.changedAt);
  service.noteCodexRateLimitsUpdated(update(19));
  assert.equal(service.list()[0].failure, undefined, "figures the CLI just reported are not 'unavailable'");
  assert.equal(service.list()[0].windows[0].usedPercent, 19);
  assert.equal(service.list()[0].checkedAt, failed.checkedAt, "the last full read keeps its time");
  off();
});

test("Codex's account/updated drops the reading only when the sign-in really changed", async () => {
  const service = new PlanUsage({
    warmAgents: { entries: new Map([["member", { providerKind: "codex-cli", closed: false, ownSignIn: true,
      readCodexAccount: async (method) => method === "account/read" ? { account: { type: "chatgpt", email: "a@example.com" } } : codexRead }]]) },
    cliRuns: { codexExecutableForRun: async () => { throw new Error("unexpected cold read"); }, writeDebugLog: async () => {} }
  }, {});
  const off = service.onChanged(() => {});
  const asked: string[] = [];
  const answering = (account: unknown) => async (method: string) => { asked.push(method); return account; };
  assert.equal(await service.confirmCodexAccountUpdate({ reason: null }, answering({ account: null })), undefined, "nothing read yet: nothing to drop");
  assert.deepEqual(asked, []);
  await service.refresh("codex-cli", "check");
  const epoch = service.codexEpoch;
  // Every app-server says this about a second after it starts (codex 0.171).
  const routing = { authMode: "chatgpt", planType: "prolite", reason: "workspaceRoutingReady" };
  assert.equal(await service.confirmCodexAccountUpdate(routing, answering({ account: { type: "chatgpt", email: "b@example.com" } })), undefined);
  assert.deepEqual(asked, [], "the same owner by Codex's own word: not even read");
  assert.equal(await service.confirmCodexAccountUpdate({ authMode: "chatgpt", reason: null }, answering({ account: { type: "chatgpt", email: "a@example.com" } })), undefined);
  assert.deepEqual(asked, ["account/read"]);
  assert.equal(service.codexEpoch, epoch);
  assert.equal(service.list()[0].invalidated, undefined);
  assert.equal(service.list()[0].windows[0].usedPercent, 18, "the ring keeps its figures");
  const changed = await service.confirmCodexAccountUpdate({ authMode: "chatgpt" }, answering({ account: { type: "chatgpt", email: "b@example.com" } }));
  assert.equal(changed, epoch + 1);
  assert.equal(service.list()[0].invalidated, true);
  off();
});

test("A warm Codex member's account/updated: routing ready changes nothing, a new sign-in is confirmed before the reading is dropped", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  const { AppServerConnection } = await import("./cliAgents/codex/appServer/appServerConnection");
  const service = new PlanUsage({
    warmAgents: { entries: new Map([["member", { providerKind: "codex-cli", closed: false, ownSignIn: true,
      readCodexAccount: async (method) => method === "account/read" ? { account: { type: "chatgpt", email: "a@example.com" } } : codexRead }]]) },
    cliRuns: { codexExecutableForRun: async () => { throw new Error("unexpected cold read"); }, writeDebugLog: async () => {} }
  }, {});
  const off = service.onChanged(() => {});
  await service.refresh("codex-cli", "check");
  const written: Array<{ method: string; id: number }> = [];
  const child = Object.assign(new Emitter(), {
    stdout: new Emitter(), stderr: new Emitter(), exitCode: null, killed: false,
    stdin: Object.assign(new Emitter(), { write: (text: string, done?: (error?: Error) => void) => { written.push(JSON.parse(text)); done?.(); return true; } })
  });
  const noop = () => undefined;
  const connection = new AppServerConnection({
    approvals: { handleServerRequest: noop, handleServerRequestResolved: () => false, handleFileChangePatchUpdated: noop, handleItemCompletedApprovalRetirement: noop },
    guardian: { handleGuardianReviewCompleted: noop, rejectPendingGuardianApprovals: noop },
    tools: { handleNotification: noop },
    mcpSignIn: { handleNotification: noop },
    turns: { pendingCompact: undefined, pendingTurn: undefined, cleanupPendingCompact: noop, rejectPendingCompact: noop, cleanupPendingTurn: noop, rejectPendingTurn: noop }
  } as never, {
    child, participant: { id: "codex", kind: "codex-cli" }, options: { agentEnv: {} },
    cli: { planUsage: service, codexAppServerNotifications: { handleCodexAppServerNotification: noop } }
  } as never);
  connection.listen();
  const say = (record: Record<string, unknown>) => child.stdout.emit("data", `${JSON.stringify(record)}\n`);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const epoch = service.codexEpoch;
  say({ method: "account/updated", params: { authMode: "chatgpt", planType: "prolite", reason: "workspaceRoutingReady" } });
  await settle();
  assert.equal(written.length, 0, "no read for Codex's routing notice");
  assert.equal(service.codexEpoch, epoch);
  say({ method: "account/updated", params: { authMode: "chatgpt", planType: "prolite", reason: null } });
  await settle();
  assert.deepEqual(written.map((item) => item.method), ["account/read"]);
  say({ id: written[0].id, result: { account: { type: "chatgpt", email: "a@example.com" } } });
  await settle();
  assert.equal(service.codexEpoch, epoch, "the same sign-in keeps the ring and every member's own sign-in");
  assert.equal(service.list()[0].windows[0].usedPercent, 18);
  say({ method: "account/updated", params: { authMode: "chatgpt", planType: "plus", reason: null } });
  await settle();
  say({ id: written[1].id, result: { account: { type: "chatgpt", email: "b@example.com" } } });
  await settle();
  assert.equal(service.codexEpoch, epoch + 1);
  assert.equal(service.list()[0].invalidated, true);
  assert.equal(connection.accountEpoch, epoch + 1, "the connection that saw the new sign-in reads for it");
  off();
});

test("Antigravity: no plan only when agy says the key has none; its other exit-2 errors are read failures", async (t) => {
  const { mkdtemp, writeFile, chmod, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { readAntigravity } = await import("./cliAgents/usage/planUsage");
  const dir = await mkdtemp(join(tmpdir(), "fake-agy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // agy 1.5.23's own words (2026-12-03): on a Gemini API key, for an unknown
  // command (an agy without `usage`), and for an unknown flag.
  const planJson = JSON.stringify({ status: "SUCCESS", response: "", command: { name: "usage", data: { groups: [{ name: "Gemini Models",
    description: "Models within this group: Gemini 4 Neon", buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly",
      remaining_fraction: 0.8468380570411682, reset_time: "2026-12-08T13:57:17Z" }] }] } } });
  await writeFile(join(dir, "agy"), `#!/bin/sh
if [ "$1" = "usage" ]; then
  case "$FAKE_AGY" in
    key) echo "error: usage is not available with a Gemini API key; see https://aistudio.google.com/usage for the key's usage" >&2; exit 2;;
    old*) echo 'Error: unexpected argument "usage".' >&2; exit 2;;
    flag) echo "Usage: agy usage [flags]" >&2; echo "Error: flags provided but not defined: -json" >&2; exit 2;;
    *) echo '${planJson}'; exit 0;;
  esac
fi
if [ "$FAKE_AGY" = "old-key" ]; then
  echo '{"status":"ERROR","error":"/usage failed: not available with a Gemini API key; see https://aistudio.google.com/usage for the key'"'"'s usage"}'
  echo "error: /usage failed: not available with a Gemini API key; see https://aistudio.google.com/usage for the key's usage" >&2; exit 2
fi
echo '${planJson}'
`);
  await chmod(join(dir, "agy"), 0o755);
  const read = (mode: string) => readAntigravity({ ...process.env, FAKE_AGY: mode }, join(dir, "agy"));
  assert.equal((await read("key"))?.hasPlanLimits, false);
  assert.equal((await read("old-key"))?.hasPlanLimits, false, "an older agy is read by `-p /usage`");
  assert.equal((await read("old-plan"))?.windows[0]?.usedPercent, 15);
  assert.equal((await read("plan"))?.windows[0]?.usedPercent, 15);
  await assert.rejects(read("flag"), "a usage error is not 'no plan': the ring must not vanish");
});

// grok 1.0.104's `x.ai/billing` answer on SuperGrok Lite (2026-12-06).
const grokBilling = {
  config: {
    creditUsagePercent: 6,
    currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-12-06T07:09:02.176+00:00", end: "2026-12-13T07:09:02.176+00:00" },
    prepaidBalance: { val: 0 },
    isUnifiedBillingUser: true,
    billingPeriodStart: "2026-12-06T07:09:02.176+00:00",
    billingPeriodEnd: "2026-12-13T07:09:02.176+00:00"
  },
  subscription_tier: "SuperGrok Lite"
};

test("Grok: the period's share used, its reset, the tier; refused at 100% unless pay-as-you-go goes on", () => {
  const at = "2026-12-06T19:00:00.000Z";
  assert.deepEqual(grokPlanUsage(grokBilling, at), {
    provider: "grok-cli", plan: "SuperGrok Lite", hasPlanLimits: true,
    windows: [{ id: "weekly", label: "Weekly limit", usedPercent: 6, resetsAt: "2026-12-13T07:09:02.176Z", tone: "normal" }],
    facts: [], observedAt: at
  });
  const at75 = grokPlanUsage({ config: { ...grokBilling.config, creditUsagePercent: 75 } }, at);
  assert.equal(at75?.windows[0].tone, "warning");
  const full = grokPlanUsage({ config: { ...grokBilling.config, creditUsagePercent: 100 } }, at);
  assert.deepEqual([full?.windows[0].usedPercent, full?.windows[0].tone, full?.refused], [100, "reached", true]);
  const payAsYouGo = grokPlanUsage({ config: { ...grokBilling.config, creditUsagePercent: 100 }, on_demand_enabled: true }, at);
  assert.deepEqual([payAsYouGo?.windows[0].tone, payAsYouGo?.refused], ["warning", undefined]);
  const prepaid = grokPlanUsage({ config: { ...grokBilling.config, creditUsagePercent: 100, prepaidBalance: { val: 500 } } }, at);
  assert.deepEqual([prepaid?.windows[0].tone, prepaid?.refused], ["warning", undefined], "prepaid credits go on past the limit");
  const monthly = grokPlanUsage({ config: { creditUsagePercent: 99.6, currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY" } } }, at);
  assert.deepEqual([monthly?.windows[0].label, monthly?.windows[0].usedPercent, monthly?.windows[0].tone], ["Monthly limit", 99, "warning"]);
  assert.equal(grokPlanUsage({ config: {} }, at), undefined, "no share used: Grok's \"No billing data available\"");
  assert.equal(grokPlanUsage(undefined, at), undefined);
});

test("Grok: read from `grok agent stdio`, which is stopped after it answers; sign-in, key and crash cases", async (t) => {
  // Grok 1.0.104's own answers (2026-12-06, an empty GROK_HOME): signed out,
  // and on an xAI API key alone, `x.ai/billing` says "Authentication required".
  const { mkdtemp, writeFile, chmod, rm, readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { readGrok } = await import("./cliAgents/usage/planUsage");
  const dir = await mkdtemp(join(tmpdir(), "fake-grok-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A grok that answers ACP's initialize, then `_x.ai/billing` as FAKE_GROK
  // says, and keeps running until it is stopped, as `grok agent stdio` does.
  await writeFile(join(dir, "grok"), `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] !== "agent" || process.argv[3] !== "stdio") process.exit(9);
fs.writeFileSync(process.env.FAKE_GROK_PID, String(process.pid));
const mode = process.env.FAKE_GROK;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\n")) >= 0) {
    const request = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (request.method === "initialize") { send({ method: "_x.ai/mcp/servers_updated", params: { mcpServers: [] } }); send({ id: request.id, result: { protocolVersion: 1 } }); continue; }
    if (request.method !== "_x.ai/billing") { send({ id: request.id, error: { code: -32601, message: "Method not found" } }); continue; }
    if (mode === "crash") process.exit(3);
    if (mode === "signed-out") send({ id: request.id, error: { code: -32000, message: "Authentication required", data: "Authentication required to fetch billing data" } });
    else if (mode === "other-auth") send({ id: request.id, error: { code: -32603, message: "Billing data requires auth with grok.com" } });
    else send({ id: request.id, result: ${JSON.stringify(grokBilling)} });
  }
});
setInterval(() => undefined, 1000);
`);
  await chmod(join(dir, "grok"), 0o755);
  const pidFile = join(dir, "pid");
  const read = (mode: string, env: NodeJS.ProcessEnv = {}) => readGrok({ ...process.env, FAKE_GROK: mode, FAKE_GROK_PID: pidFile, XAI_API_KEY: "", ...env }, join(dir, "grok"));
  const plan = await read("plan");
  assert.deepEqual([plan?.plan, plan?.windows[0].label, plan?.windows[0].usedPercent], ["SuperGrok Lite", "Weekly limit", 6]);
  const pid = Number(await readFile(pidFile, "utf8"));
  const alive = (): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let waited = 0; alive() && waited < 5_000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(alive(), false, "the process that answered is stopped");
  await assert.rejects(read("signed-out"), (error: Error) => error.constructor.name === "SignedOut");
  assert.equal((await read("other-auth"))?.hasPlanLimits, false, "a sign-in that is not grok.com's has no plan");
  assert.equal((await read("signed-out", { XAI_API_KEY: "xai-key" }))?.hasPlanLimits, false, "on an xAI API key alone Grok bills the key");
  assert.equal((await read("plan", { XAI_API_KEY: "xai-key" }))?.windows[0].usedPercent, 6, "beside its grok.com sign-in Grok answers the plan's figures");
  await assert.rejects(read("crash"), /ended before it answered|exit/i, "a crash is a read failure: the ring keeps its last figures");
});
