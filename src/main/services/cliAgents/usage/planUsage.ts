import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import type { PlanUsageProvider, PlanUsageReadReason, PlanUsageSnapshot } from "../../../../shared/types";
import { CommandError, commandEnvironment, ensureLoginShellEnvPrimed, resolveCommandPath, runCommand } from "../../command";
import {
  ANTIGRAVITY_NO_PLAN_EXIT_CODE, CLAUDE_GET_USAGE_CAPABILITY, antigravityPlanUsage, claudePlanUsage, codexAccountUpdateKeepsSignIn, codexPlanUsage,
  grokPlanUsage, mergeClaudeRateLimitEvent, mergeCodexRateLimitsUpdate, noPlanLimits, type ClaudeUsageReading
} from "../../cliPlanUsage";
import { openCodexReadConnection } from "../codex/appServerOneOff";
import { CLAUDE_CODE_COMMAND_ENV_OPTIONS } from "../claude/commandEnvironment";
import { GrokBillingError, readGrokBilling } from "../grok/grokBilling";
import { grokCommandEnv } from "../grok/grokExecutable";
import { runClaudeModelListProbe } from "../models/claudeModelList";
import { asRecord } from "../runs/records";
import type { CliModules } from "../modules";
import type { WarmAgentEntry } from "../types";
import type { CliDependencies } from "../dependencies";

const DEBOUNCE_MS = 1_000;
/** A member's event (its process started, a Gemini or Grok turn ended) reads again only this long after the last read. */
const EVENT_READ_AFTER_MS = 60_000;
const READ_TIMEOUT_MS = 30_000;
class SignedOut extends Error {}

const profileKeys: Record<PlanUsageProvider, readonly string[]> = {
  "codex-cli": ["CODEX_HOME", "OPENAI_BASE_URL", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "CHATGPT_BASE_URL"],
  "claude-code": ["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "AWS_PROFILE", "GOOGLE_APPLICATION_CREDENTIALS"],
  "gemini-cli": ["ANTIGRAVITY_HOME", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_GENAI_USE_VERTEXAI", "XDG_CONFIG_HOME"],
  "grok-cli": ["GROK_HOME", "XAI_API_KEY"]
};

function profileKey(provider: PlanUsageProvider, env: NodeJS.ProcessEnv): string {
  return createHash("sha256").update(JSON.stringify(["HOME", "USERPROFILE", ...profileKeys[provider]].map((key) => env[key] ?? null))).digest("hex");
}

export class PlanUsage {
  private readonly snapshots = new Map<PlanUsageProvider, PlanUsageSnapshot>();
  private claude: ClaudeUsageReading = {};
  private codexRead?: Record<string, unknown>;
  private codexAccount?: unknown;
  private codexAccountSource?: object;
  private codexAccountAt = 0;
  private codexProbe?: ReturnType<typeof openCodexReadConnection>;
  private probeIdle?: ReturnType<typeof setTimeout>;
  private codexEvents?: unknown[];
  private readonly profiles = new Map<PlanUsageProvider, string>();
  private environmentRevision = 0;
  private codexProfileRevision = 0;
  private readonly epochs = new Map<PlanUsageProvider, number>();
  private readonly attempts = new Map<PlanUsageProvider, { at: number; failures: number; retryAt: number }>();
  private readonly reading = new Map<PlanUsageProvider, Promise<void>>();
  private readonly listeners = new Set<(snapshots: PlanUsageSnapshot[]) => void>();

  constructor(
    private readonly cli: {
      cliRuns: Pick<CliModules["cliRuns"], "codexExecutableForRun" | "writeDebugLog">;
      warmAgents: { entries: ReadonlyMap<string, Pick<WarmAgentEntry, "closed" | "providerKind" | "ownSignIn" | "control" | "cliCapabilities" | "readCodexAccount">> };
    },
    private readonly deps: Pick<CliDependencies, "manualReadinessEnvironment">
  ) {}

  get codexEpoch(): number { return this.epoch("codex-cli"); }

  epoch(provider: PlanUsageProvider): number { return this.epochs.get(provider) ?? 0; }

  get codexProfileEpoch(): number { return this.codexProfileRevision; }

  matchesCodexAccount(read: unknown): boolean {
    const id = asRecord(read)?.accountId;
    return typeof id === "string" && id.length > 0 && id === this.codexRead?.accountId;
  }

  async rememberEnvironment(): Promise<void> {
    if (this.profiles.size < Object.keys(profileKeys).length) await this.environmentChanged();
  }

  async environmentChanged(): Promise<void> {
    const revision = ++this.environmentRevision;
    const settings = await ensureLoginShellEnvPrimed().then(() => this.deps.manualReadinessEnvironment?.()).catch(() => null);
    // Settings were already saved. An unreadable keychain cannot establish a profile change.
    if (settings === null) return;
    if (revision !== this.environmentRevision) return;
    for (const kind of Object.keys(profileKeys) as PlanUsageProvider[]) {
      const env = commandEnvironment(settings?.env ?? {}, kind === "claude-code" ? CLAUDE_CODE_COMMAND_ENV_OPTIONS : undefined);
      this.updateProfile(kind, env);
    }
  }

  private updateProfile(provider: PlanUsageProvider, env: NodeJS.ProcessEnv): boolean {
    const key = profileKey(provider, env);
    const previous = this.profiles.get(provider);
    if (previous === key) return false;
    this.profiles.set(provider, key);
    // Initializing a restarted machine must preserve the hub's last known reading.
    if (previous === undefined) return false;
    if (provider === "codex-cli") this.codexProfileRevision++;
    this.invalidate(provider);
    return true;
  }

  invalidate(provider?: PlanUsageProvider): void {
    for (const kind of provider ? [provider] : ["codex-cli", "claude-code", "gemini-cli", "grok-cli"] as const) {
      this.epochs.set(kind, this.epoch(kind) + 1);
      this.reading.delete(kind);
      this.attempts.delete(kind);
      // Send the invalidation through the hub too. Omitting the provider from a PUT preserves its old account.
      const at = new Date().toISOString();
      this.snapshots.set(kind, { provider: kind, hasPlanLimits: true, windows: [], facts: [], invalidated: true, observedAt: at, changedAt: at });
      if (kind === "claude-code") this.claude = {};
      if (kind === "codex-cli") {
        this.closeCodexProbe();
        this.codexAccountSource = this.codexAccount = this.codexRead = this.codexEvents = undefined;
      }
    }
    this.emit();
  }

  list(): PlanUsageSnapshot[] { return [...this.snapshots.values()]; }

  onChanged(listener: (snapshots: PlanUsageSnapshot[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.closeCodexProbe();
    };
  }

  closeCodexProbe(): void {
    clearTimeout(this.probeIdle);
    this.codexProbe?.close();
    this.codexProbe = undefined;
  }

  private emit(): void {
    const all = this.list();
    for (const listener of this.listeners) {
      try { listener(all); } catch { /* An observer cannot interrupt provider state updates. */ }
    }
  }

  /** A member's live event: figures that changed replace the shown ones and
   *  end a read failure (the CLI just reported them); the same figures
   *  change nothing, so a failure still stands next to them. */
  private push(snapshot?: PlanUsageSnapshot): void {
    if (!snapshot) return;
    const previous = this.snapshots.get(snapshot.provider);
    if (previous && !previous.invalidated && previous.hasPlanLimits === snapshot.hasPlanLimits &&
        previous.plan === snapshot.plan && previous.headlineId === snapshot.headlineId && previous.refused === snapshot.refused &&
        JSON.stringify([previous.windows, previous.facts, previous.groups]) === JSON.stringify([snapshot.windows, snapshot.facts, snapshot.groups])) return;
    this.snapshots.set(snapshot.provider, { ...snapshot, ...(snapshot.provider === "codex-cli" ? { needsVerification: true } : {}), changedAt: new Date().toISOString(), attemptedAt: previous?.attemptedAt, checkedAt: previous?.checkedAt,
      observedAt: previous?.checkedAt ? previous.observedAt : snapshot.observedAt });
    this.emit();
  }

  noteClaudeRateLimitEvent(event: Record<string, unknown>): void {
    const next = mergeClaudeRateLimitEvent(this.claude, event, new Date().toISOString());
    if (this.claude === next) return;
    this.claude = next;
    this.push(claudePlanUsage(next));
  }

  claudeProcessStarted(): void { void this.refresh("claude-code"); }

  noteCodexRateLimitsUpdated(params: unknown): void {
    const first = !this.codexRead;
    this.codexRead = mergeCodexRateLimitsUpdate(this.codexRead, params);
    this.codexEvents?.push(params);
    this.push(codexPlanUsage(this.codexRead, this.codexAccount, new Date().toISOString()));
    if (first) void this.refresh("codex-cli");
  }

  /** agy and Grok push no usage, and a read takes a second or more: a
   *  turn's end reads it at most once a minute. */
  turnEnded(provider: "gemini-cli" | "grok-cli"): void { void this.refresh(provider); }

  /** Codex said `account/updated`, which it also says for the same sign-in
   *  (`workspaceRoutingReady` after every start): the account is read again
   *  through the connection that said it, and the reading is dropped only
   *  when the sign-in really changed. Resolves with the epoch the change
   *  started, or undefined when nothing changed. */
  async confirmCodexAccountUpdate(params: unknown, request: (method: "account/read", params: object) => Promise<unknown>): Promise<number | undefined> {
    if (codexAccountUpdateKeepsSignIn(params) || !this.codexAccount) return undefined;
    const epoch = this.codexEpoch;
    const account = await request("account/read", {});
    const known = asRecord(asRecord(this.codexAccount)?.account);
    if (epoch !== this.codexEpoch || !known) return undefined;
    const identity = asRecord(asRecord(account)?.account);
    if (identity && identity.type === known.type && identity.email === known.email) return undefined;
    this.invalidate("codex-cli");
    return this.codexEpoch;
  }

  /** Reads one CLI's account, unless it is being read (that read is waited
   *  for) or was read too recently for `reason`: a member's event a minute
   *  apart, the ring's check a second apart and not during the pause after
   *  failures, the User's Refresh a second apart even then. */
  refresh(provider: PlanUsageProvider, reason: PlanUsageReadReason = "event"): Promise<void> {
    if (!this.listeners.size) return Promise.resolve();
    const pending = this.reading.get(provider);
    if (pending) return pending;
    const now = Date.now();
    const attempt = this.attempts.get(provider);
    if (attempt && ((reason !== "user" && now < attempt.retryAt) || now - attempt.at < (reason === "event" ? EVENT_READ_AFTER_MS : DEBOUNCE_MS))) {
      return Promise.resolve();
    }
    this.attempts.set(provider, { at: now, failures: attempt?.failures ?? 0, retryAt: 0 });
    const epoch = this.epoch(provider);
    const at = new Date(now).toISOString();
    const read = this.read(provider, at, epoch).then((snapshot) => {
      if (epoch !== this.epoch(provider)) return;
      if (!snapshot) throw new Error("Usage unavailable");
      this.attempts.set(provider, { at: now, failures: 0, retryAt: 0 });
      this.snapshots.set(provider, { ...snapshot, changedAt: new Date().toISOString(), attemptedAt: at, checkedAt: new Date().toISOString() });
    }).catch((error: unknown) => {
      if (epoch !== this.epoch(provider)) return;
      const signedOut = error instanceof SignedOut;
      const failures = (attempt?.failures ?? 0) + 1;
      const retry = /retry[- ]after\s*[:=]?\s*(\d+)/i.exec(String(error));
      const retryMs = Math.max(Math.min(300_000, 5_000 * 2 ** Math.min(failures - 1, 6)), retry ? Number(retry[1]) * 1000 : 0);
      this.attempts.set(provider, { at: now, failures, retryAt: Date.now() + retryMs });
      const previous = signedOut ? undefined : this.snapshots.get(provider);
      if (signedOut && provider === "claude-code") this.claude = {};
      if (signedOut && provider === "codex-cli") this.codexAccountSource = this.codexAccount = this.codexRead = undefined;
      this.snapshots.set(provider, { provider, windows: [], facts: [], observedAt: at,
        hasPlanLimits: true, ...previous, invalidated: undefined, changedAt: new Date().toISOString(), attemptedAt: at, failure: signedOut ? "signed-out" : "read-failed" });
      void this.cli.cliRuns.writeDebugLog("cli.plan-usage.read-failed", { provider, signedOut });
    }).finally(() => {
      if (epoch === this.epoch(provider)) {
        this.reading.delete(provider);
        this.emit();
      }
    });
    this.reading.set(provider, read);
    return read;
  }

  private async read(provider: PlanUsageProvider, at: string, epoch: number): Promise<PlanUsageSnapshot | undefined> {
    await ensureLoginShellEnvPrimed();
    const env = commandEnvironment((await this.deps.manualReadinessEnvironment?.())?.env ?? {}, provider === "claude-code" ? CLAUDE_CODE_COMMAND_ENV_OPTIONS : undefined);
    if (epoch !== this.epoch(provider)) return;
    if (this.updateProfile(provider, env)) {
      // Settings may have been saved before their change notification reached us.
      // Start in the new epoch so neither the old process nor its values can be reused.
      await this.refresh(provider, "check");
      return;
    }
    const warm = [...this.cli.warmAgents.entries.values()].find((entry) => entry.providerKind === provider && !entry.closed && entry.ownSignIn &&
      (provider === "codex-cli" ? entry.readCodexAccount : entry.control && entry.cliCapabilities?.().has(CLAUDE_GET_USAGE_CAPABILITY)));
    if (provider === "claude-code") {
      const usage = warm?.control ? await warm.control({ subtype: "get_usage", skip_behaviors: true, detached: true }, 15_000)
        : await runClaudeModelListProbe({ executable: await resolveCommandPath("claude", env), env, cwd: tmpdir(), purpose: "usage", settingsTimeoutMs: 15_000 });
      if (usage?.signedOut === true) throw new SignedOut();
      if (epoch !== this.epoch(provider) || !usage || (usage.rate_limits_available !== false && !asRecord(usage.rate_limits))) return;
      this.claude = { ...this.claude, usage: { value: usage, at } };
      return claudePlanUsage(this.claude);
    }
    if (provider === "gemini-cli") return readAntigravity(env);
    if (provider === "grok-cli") return readGrok(env);
    if (epoch !== this.codexEpoch) return;
    let request = warm?.readCodexAccount;
    let source: object | undefined = warm;
    if (!request) {
      if (!this.codexProbe || this.codexProbe.closed) {
        const executable = await this.cli.cliRuns.codexExecutableForRun();
        if (epoch !== this.codexEpoch) return;
        const probe = openCodexReadConnection({ executable, env, purpose: "plan usage", timeoutMs: READ_TIMEOUT_MS },
          (params) => { void this.confirmCodexAccountUpdate(params, probe.request).catch(() => undefined); });
        this.codexProbe = probe;
      }
      clearTimeout(this.probeIdle);
      this.probeIdle = setTimeout(() => this.closeCodexProbe(), 90_000);
      this.probeIdle.unref();
      const probe = this.codexProbe;
      await probe.ready;
      request = probe.request;
      source = probe;
    } else {
      this.closeCodexProbe();
    }
    const account = source === this.codexAccountSource && Date.now() - this.codexAccountAt < 60_000
      ? this.codexAccount : await request("account/read", {});
    if (epoch !== this.codexEpoch) return;
    const identity = asRecord(asRecord(account)?.account);
    const type = identity?.type;
    if (!identity || !type) throw new SignedOut();
    const previous = asRecord(asRecord(this.codexAccount)?.account);
    if (previous && (previous.type !== type || previous.email !== identity.email)) {
      this.snapshots.delete("codex-cli");
      this.codexRead = undefined;
      this.emit();
    }
    if (account !== this.codexAccount || source !== this.codexAccountSource) {
      this.codexAccountAt = Date.now();
      this.codexAccountSource = source;
      this.codexAccount = account;
    }
    // Only notifications arriving after this RPC was issued can outrun its answer.
    const events: unknown[] = [];
    this.codexEvents = events;
    try {
      const read = type === "chatgpt" ? await request("account/rateLimits/read", { excludeResetCreditDetails: true }) : undefined;
      if (epoch !== this.codexEpoch) return;
      const before = this.codexRead;
      this.codexRead = asRecord(read);
      const full = codexPlanUsage(this.codexRead, account, at);
      if (!full || !full.hasPlanLimits || !events.length ||
          (before?.accountId && this.codexRead?.accountId && before.accountId !== this.codexRead.accountId)) return full;
      for (const update of events) this.codexRead = mergeCodexRateLimitsUpdate(this.codexRead, update);
      const merged = codexPlanUsage(this.codexRead, account, at);
      return merged && JSON.stringify(merged) !== JSON.stringify(full) ? { ...merged, needsVerification: true } : full;
    } finally {
      if (events === this.codexEvents) this.codexEvents = undefined;
    }
  }
}

/** agy's `usage` (`-p /usage` before agy had the command). Exit code 2 is
 *  also agy's code for a usage error, so "no plan" needs its words too (agy
 *  1.5.23 on a key: "usage is not available with a Gemini API key"). */
export async function readAntigravity(env: NodeJS.ProcessEnv, agy?: string): Promise<PlanUsageSnapshot | undefined> {
  const executable = agy ?? await resolveCommandPath("agy", env);
  const run = (args: string[]) => runCommand(executable, args, { cwd: tmpdir(), env, timeoutMs: READ_TIMEOUT_MS, killProcessGroup: true });
  try {
    let output;
    try {
      output = await run(["usage", "--json"]);
    } catch (error) {
      if (!(error instanceof CommandError) || !/(?:unknown command|unexpected argument) ["'`]?usage\b/i.test(error.result.stderr + error.result.stdout)) throw error;
      output = await run(["-p", "/usage", "--output-format", "json"]);
    }
    return antigravityPlanUsage(JSON.parse(output.stdout.trim()), new Date().toISOString());
  } catch (error) {
    if (error instanceof CommandError) {
      const message = error.result.stderr + error.result.stdout;
      if (error.result.exitCode === ANTIGRAVITY_NO_PLAN_EXIT_CODE && /api[ _-]?key/i.test(message)) return noPlanLimits("gemini-cli", new Date().toISOString());
      if (error.result.exitCode === 1 && /sign[ -]?in|not authenticated|not logged in|authentication required/i.test(message)) throw new SignedOut();
    }
    throw error;
  }
}

/** Grok's `x.ai/billing` (its `/usage` "Usage limit" tab). Grok answers it
 *  from its grok.com sign-in, an xAI API key beside it or not (checked on
 *  grok 1.0.104: the plan's figures with both). Without that sign-in it says
 *  "Authentication required" ("… to fetch billing data"): no plan when Grok
 *  runs on an xAI API key, signed out otherwise; "Billing data requires auth
 *  with grok.com" (another sign-in) has no plan either. */
export async function readGrok(env: NodeJS.ProcessEnv, grok?: string): Promise<PlanUsageSnapshot | undefined> {
  const runEnv = grokCommandEnv({ ...env, GROK_DISABLE_AUTOUPDATER: "1" });
  const executable = grok ?? await resolveCommandPath("grok", runEnv);
  try {
    return grokPlanUsage(await readGrokBilling(executable, runEnv, READ_TIMEOUT_MS), new Date().toISOString());
  } catch (error) {
    if (error instanceof GrokBillingError) {
      const keyed = Boolean(env.XAI_API_KEY?.trim());
      if (/requires auth with grok\.com/i.test(error.message) || (keyed && /authentication required/i.test(error.message))) {
        return noPlanLimits("grok-cli", new Date().toISOString());
      }
      if (/authentication required/i.test(error.message)) throw new SignedOut();
    }
    throw error;
  }
}
