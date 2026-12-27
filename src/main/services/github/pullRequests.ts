import { CommandError, commandEnvironment, ensureLoginShellEnvPrimed, runCommand, type CommandOptions, type CommandResult } from "../command";
import {
  canonicalPullRequestKey,
  canonicalRepoKey,
  classifyPullRequestChecks,
  extractPullRequestRefsFromText,
  formatGhRepoArg,
  isGitHubRemoteHost,
  isTrustedGitHubLookupHost,
  mergePullRequestSources,
  normalizePullRequestReview,
  normalizePullRequestState,
  parseGitHubRemoteUrl,
  parseGitRemoteParts,
  pullRequestBodyPreview,
  sortChatPullRequests,
  validateHttpUrl,
  type GitHubRemoteRepo
} from "./pullRequestHelpers";
import { TASK_LIST_MAX, type HubTasksRequest, type TaskListValue, type TaskResult } from "../../../shared/tasks";
import type {
  ChatPullRequestItem,
  ChatPullRequestsAuthState,
  ListChatPullRequestsRequest,
  ListChatPullRequestsResult,
  PullRequestRef,
  PullRequestSource
} from "../../../shared/types";

const PR_CACHE_TTL_MS = 60_000;
const PR_ERROR_CACHE_TTL_MS = 15_000;
const PR_CACHE_MAX_ENTRIES = 200;
const PR_COMMAND_TIMEOUT_MS = 12_000;
const SSH_CONFIG_TIMEOUT_MS = 2_000;
const PR_HYDRATE_CONCURRENCY = 4;
const GH_LIST_CHECK_ROLLUP_PAGE_BOUND = 100;
const GH_PR_LIST_LIMIT = 100;
const GH_PR_FIELDS = "number,title,body,state,isDraft,isCrossRepository,headRefName,baseRefName,url,author,updatedAt,statusCheckRollup,reviewDecision";

interface GhPrResponse {
  number?: unknown;
  title?: unknown;
  body?: unknown;
  state?: unknown;
  isDraft?: unknown;
  isCrossRepository?: unknown;
  headRefName?: unknown;
  baseRefName?: unknown;
  url?: unknown;
  author?: { login?: unknown } | null;
  updatedAt?: unknown;
  statusCheckRollup?: unknown;
  reviewDecision?: unknown;
}

type GhPrPayload = Omit<GhPrResponse, "body"> & Pick<ChatPullRequestItem, "bodyPreview">;

interface GhErrorDetail {
  authState: Exclude<ChatPullRequestsAuthState, "ok">;
  message: string;
  notFound?: boolean;
}

type GhLoadResult<T> =
  | { ok: true; value: T; partialError?: GhErrorDetail }
  | ({ ok: false } & GhErrorDetail);

interface CacheEntry<T> {
  at: number;
  ttlMs: number;
  epoch: number;
  result: GhLoadResult<T>;
}

interface InFlightEntry<T> {
  refresh: boolean;
  promise: Promise<{ result: GhLoadResult<T>; epoch: number; fromCache: boolean }>;
}

interface LocalGitHubContext {
  originRemote?: GitHubRemoteRepo;
  branchLookup?: {
    remote: GitHubRemoteRepo;
    branch: string;
    localDefaultBranch?: string;
  };
}

export interface ConversationAccessRecord {
  kind: string;
  repoPath?: string;
  participants: unknown[];
  mainSessionParticipantId?: string;
}

export interface PullRequestsServiceDeps {
  getConversationAccess: (conversationId: string) => Promise<ConversationAccessRecord | undefined>;
  listConversationPullRequestTexts: (conversationId: string) => Promise<string[]>;
  runGit: (cwd: string, args: string[]) => Promise<{ stdout: string; exitCode: number | null }>;
  listChatTasks: (request: HubTasksRequest) => Promise<TaskResult<TaskListValue>>;
  getAgentEnv: () => Promise<NodeJS.ProcessEnv>;
  runGh?: (args: string[], env: NodeJS.ProcessEnv) => Promise<CommandResult>;
  resolveSshHost?: (alias: string) => Promise<string | undefined>;
  now?: () => number;
}

function setBoundedCache<T>(cache: Map<string, T>, key: string, entry: T): void {
  if (cache.size >= PR_CACHE_MAX_ENTRIES && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, entry);
}

function isSinglePrNotFound(message: string): boolean {
  return /could not resolve to a pullrequest|could not resolve to a repository|no pull requests found|HTTP 404/i.test(message);
}

function isTaskServerUnconfigured(error: { code: string; message: string }): boolean {
  return error.code === "server_unavailable" && /not linked to your server/i.test(error.message);
}

function isTaintedGhOutput(text: string): boolean {
  return /^\s*[\[{]/.test(text) || /(?:^|\n)(?:\*\s+Request at\b|[<>]\s*HTTP\/)|"\s*body\s*"\s*:/i.test(text);
}

function classifyGhError(error: unknown): GhErrorDetail {
  // Partial JSON on stdout or GH_DEBUG=api traces on stderr can include full PR bodies.
  const stderr = error instanceof CommandError && !isTaintedGhOutput(error.result.stderr) ? error.result.stderr : "";
  const stdout = error instanceof CommandError && !isTaintedGhOutput(error.result.stdout) ? error.result.stdout : "";
  const errObj = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = errObj?.code ?? errObj?.cause?.code;
  const raw = error instanceof CommandError
    ? (stderr || stdout || error.message).trim()
    : error instanceof Error ? error.message : String(error);
  if (code === "ENOENT" || /\bENOENT\b|command not found|not recognized as an internal/i.test(raw)) {
    return { authState: "gh_missing", message: "GitHub CLI (gh) is not installed." };
  }
  if (/not logged into|gh auth login|authentication|HTTP 401|bad credentials|token.*expired|missing required token/i.test(raw)) {
    return { authState: "auth_required", message: "Connect GitHub to load pull requests." };
  }
  return {
    authState: "error",
    message: raw || "Could not load pull requests.",
    ...(isSinglePrNotFound(raw) ? { notFound: true } : {})
  };
}

export function defaultRunGh(args: string[], env: NodeJS.ProcessEnv): Promise<CommandResult> {
  const cleanEnv = { ...env };
  delete cleanEnv.GH_DEBUG;
  const options: CommandOptions = {
    env: cleanEnv,
    exactEnv: true,
    timeoutMs: PR_COMMAND_TIMEOUT_MS,
    killProcessGroup: true,
    primeLoginShellEnv: false
  };
  return runCommand("gh", args, options);
}

async function defaultResolveSshHost(alias: string): Promise<string | undefined> {
  if (!alias || !/^[A-Za-z0-9._-]+$/.test(alias) || alias.startsWith("-")) return undefined;
  try {
    const result = await runCommand("ssh", ["-G", alias], { timeoutMs: SSH_CONFIG_TIMEOUT_MS, primeLoginShellEnv: false });
    const match = /^hostname\s+(\S+)/mi.exec(result.stdout);
    return match?.[1]?.trim().toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

function compactGhPr({ body, ...fields }: GhPrResponse): GhPrPayload {
  return { ...fields, bodyPreview: pullRequestBodyPreview(body) };
}

function payloadToItem(
  ref: PullRequestRef,
  payload: GhPrPayload,
  sources: readonly PullRequestSource[]
): ChatPullRequestItem {
  const checks = classifyPullRequestChecks(payload.statusCheckRollup);
  const title = typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : `Pull request #${ref.number}`;
  const author = typeof payload.author?.login === "string" && payload.author.login.trim() ? payload.author.login.trim() : undefined;
  const headBranch = typeof payload.headRefName === "string" && payload.headRefName.trim() ? payload.headRefName.trim() : undefined;
  const baseBranch = typeof payload.baseRefName === "string" && payload.baseRefName.trim() ? payload.baseRefName.trim() : undefined;
  const updatedAt = typeof payload.updatedAt === "string" && payload.updatedAt.trim() ? payload.updatedAt.trim() : undefined;
  const url = validateHttpUrl(payload.url, ref.url);
  const review = normalizePullRequestReview(payload.reviewDecision);
  return {
    ...ref,
    url,
    title,
    ...(payload.bodyPreview ? { bodyPreview: payload.bodyPreview } : {}),
    state: normalizePullRequestState(payload.state, payload.isDraft),
    ...(checks.state !== "none" ? { checks: checks.state, ...(checks.summary ? { checksSummary: checks.summary } : {}) } : {}),
    ...(review !== "none" ? { review } : {}),
    ...(author ? { author } : {}),
    ...(headBranch ? { headBranch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    sources: [...sources]
  };
}

function unavailableItem(ref: PullRequestRef, sources: readonly PullRequestSource[]): ChatPullRequestItem {
  return {
    ...ref,
    title: `Pull request #${ref.number}`,
    state: "unavailable",
    sources: [...sources]
  };
}

function narrowParticipants(raw: readonly unknown[]): Array<{ id: string; homeMachineId?: string; cloudRun?: unknown }> {
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) return [];
    return [{
      id: record.id,
      ...(typeof record.homeMachineId === "string" ? { homeMachineId: record.homeMachineId } : {}),
      ...(record.cloudRun !== undefined ? { cloudRun: record.cloudRun } : {})
    }];
  });
}

function mainSessionRunsLocally(access: ConversationAccessRecord): boolean {
  const participants = narrowParticipants(access.participants);
  const mainId = access.mainSessionParticipantId;
  if (!mainId) {
    return participants.length === 0 || participants.every((candidate) => !candidate.homeMachineId && !candidate.cloudRun);
  }
  const main = participants.find((candidate) => candidate.id === mainId);
  return Boolean(main) && !main?.homeMachineId && !main?.cloudRun;
}

class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export function createDesktopPullRequestsService(app: {
  storageService: {
    conversationAccess: PullRequestsServiceDeps["getConversationAccess"];
    listConversationPullRequestTexts: PullRequestsServiceDeps["listConversationPullRequestTexts"];
  };
  chatService: { settleForConversationRead: (conversationId: string) => Promise<void> };
  gitService: { runGit: PullRequestsServiceDeps["runGit"] };
  desktopTasks: { request: PullRequestsServiceDeps["listChatTasks"] };
  settingsService: { getManualAgentEnvironment: () => Promise<{ env: NodeJS.ProcessEnv }> };
}): PullRequestsService {
  return new PullRequestsService({
    getConversationAccess: async (id) => {
      await app.chatService.settleForConversationRead(id);
      return app.storageService.conversationAccess(id);
    },
    listConversationPullRequestTexts: (id) => app.storageService.listConversationPullRequestTexts(id),
    runGit: (cwd, args) => app.gitService.runGit(cwd, args),
    listChatTasks: (req) => app.desktopTasks.request(req),
    getAgentEnv: async () => (await app.settingsService.getManualAgentEnvironment().catch(() => ({ env: {} }))).env
  });
}

export class PullRequestsService {
  private readonly viewCache = new Map<string, CacheEntry<GhPrPayload>>();
  private readonly branchCache = new Map<string, CacheEntry<GhPrPayload[]>>();
  private readonly defaultBranchCache = new Map<string, string>();
  private readonly sshAliasCache = new Map<string, { at: number; value: string | null }>();
  private readonly inFlightView = new Map<string, InFlightEntry<GhPrPayload>>();
  private readonly inFlightBranch = new Map<string, InFlightEntry<GhPrPayload[]>>();
  private readonly latestEpoch = new Map<string, number>();
  private readonly ghLimiter = new ConcurrencyLimiter(PR_HYDRATE_CONCURRENCY);
  private epochCounter = 0;

  constructor(private readonly deps: PullRequestsServiceDeps) {}

  async listChatPullRequests(request: ListChatPullRequestsRequest): Promise<ListChatPullRequestsResult> {
    const conversationId = typeof request?.conversationId === "string" ? request.conversationId.trim() : "";
    if (!conversationId) {
      return { items: [], authState: "ok", multiRepo: false };
    }
    const refresh = request.refresh === true;
    const access = await this.deps.getConversationAccess(conversationId);
    if (!access || access.kind !== "chat") {
      return { items: [], authState: "ok", multiRepo: false };
    }

    const now = this.deps.now ?? Date.now;
    await ensureLoginShellEnvPrimed();
    const env = commandEnvironment(await this.deps.getAgentEnv());
    delete env.GH_DEBUG;
    const configuredGhHost = typeof env.GH_HOST === "string" ? env.GH_HOST.trim().toLowerCase() : "";
    const configuredExtraHosts = new Set<string>(configuredGhHost && configuredGhHost !== "github.com" ? [configuredGhHost] : []);

    const refsByKey = new Map<string, { ref: PullRequestRef; sources: PullRequestSource[] }>();
    const addRef = (ref: PullRequestRef, source: PullRequestSource): void => {
      const existing = refsByKey.get(ref.key);
      if (existing) {
        existing.sources = mergePullRequestSources(existing.sources, [source]);
      } else {
        refsByKey.set(ref.key, { ref, sources: [source] });
      }
    };

    const project = access.repoPath?.trim() ?? "";
    let sourceError: string | undefined;

    const [textsOutcome, tasksOutcome, localContext] = await Promise.all([
      this.deps.listConversationPullRequestTexts(conversationId)
        .then((texts) => ({ ok: true as const, texts }))
        .catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) })),
      this.deps.listChatTasks({ action: "list", project, chat: conversationId, doneLimit: TASK_LIST_MAX })
        .catch((error: unknown): TaskResult<TaskListValue> => ({
          ok: false,
          error: { code: "server_unavailable", message: error instanceof Error ? error.message : String(error) }
        })),
      this.resolveLocalGitHubContext(access, configuredExtraHosts, now, refresh)
    ]);

    // Trust policy is anchored strictly to origin and explicit GH_HOST (never to a branch's third-party tracking remote).
    const trustedEnterpriseHosts = new Set<string>(configuredExtraHosts);
    if (localContext.originRemote?.host && localContext.originRemote.host !== "github.com") {
      trustedEnterpriseHosts.add(localContext.originRemote.host);
    }

    if (textsOutcome.ok) {
      for (const text of textsOutcome.texts) {
        for (const ref of extractPullRequestRefsFromText(text, trustedEnterpriseHosts)) {
          addRef(ref, "chat");
        }
      }
    } else {
      sourceError = "Could not read pull request links from chat history.";
    }

    if (tasksOutcome.ok) {
      for (const task of tasksOutcome.value.tasks) {
        for (const link of task.links ?? []) {
          for (const ref of extractPullRequestRefsFromText(link.url, trustedEnterpriseHosts)) {
            addRef(ref, "task");
          }
        }
      }
    } else if (!isTaskServerUnconfigured(tasksOutcome.error)) {
      sourceError ??= "Could not load task pull request links.";
    }

    const primaryRemote = localContext.originRemote ?? localContext.branchLookup?.remote;
    const repoUrl = primaryRemote ? `${primaryRemote.webUrl}/pulls` : undefined;
    const branchLookup = localContext.branchLookup;
    const checkoutKey = branchLookup
      ? `${canonicalRepoKey(branchLookup.remote.host, branchLookup.remote.owner, branchLookup.remote.repo)}#${branchLookup.branch}`
      : primaryRemote
        ? canonicalRepoKey(primaryRemote.host, primaryRemote.owner, primaryRemote.repo)
        : undefined;
    if (refsByKey.size === 0 && !branchLookup) {
      return {
        items: [],
        ...(repoUrl ? { repoUrl } : {}),
        ...(checkoutKey ? { checkoutKey } : {}),
        authState: sourceError ? "error" : "ok",
        ...(sourceError ? { error: sourceError } : {}),
        multiRepo: false
      };
    }

    const runGh = this.deps.runGh ?? defaultRunGh;
    let authState: ChatPullRequestsAuthState = sourceError ? "error" : "ok";
    let errorMessage: string | undefined = sourceError;
    let ghMissingMessage: string | undefined;
    const authErrorByHost = new Map<string, string>();
    const hydratedByKey = new Map<string, ChatPullRequestItem>();

    const recordError = (host: string, detail: GhErrorDetail, allowNotFound = false): void => {
      if (detail.authState === "gh_missing") {
        ghMissingMessage ??= detail.message;
        authState = "gh_missing";
        errorMessage = detail.message;
      } else if (detail.authState === "auth_required") {
        authErrorByHost.set(host, detail.message);
        if (authState !== "gh_missing") {
          authState = "auth_required";
          errorMessage = detail.message;
        }
      } else if (authState === "ok" && !(allowNotFound && detail.notFound)) {
        authState = "error";
        errorMessage = detail.message;
      }
    };

    // Branch lookup runs only for local checkouts whose target remote host passes the Enterprise trust policy.
    if (branchLookup && isTrustedGitHubLookupHost(branchLookup.remote.host, trustedEnterpriseHosts)) {
      const defaultCheck = await this.checkRemoteDefaultBranch(branchLookup, env, runGh);
      if (!defaultCheck.ok) {
        recordError(branchLookup.remote.host, defaultCheck, false);
      } else if (defaultCheck.status === "non_default") {
        const branchLoad = await this.loadBranchPullRequests(branchLookup.remote, branchLookup.branch, env, runGh, now, refresh);
        const branchResult = branchLoad.result;
        if (branchResult.ok) {
          const currentNow = now();
          for (const payload of branchResult.value) {
            if (payload.isCrossRepository === true) continue;
            const number = Number(payload.number);
            if (!Number.isSafeInteger(number) || number <= 0) continue;
            const key = canonicalPullRequestKey(branchLookup.remote.host, branchLookup.remote.owner, branchLookup.remote.repo, number);
            const fallbackUrl = `${branchLookup.remote.webUrl}/pull/${number}`;
            const ref: PullRequestRef = {
              key,
              host: branchLookup.remote.host,
              owner: branchLookup.remote.owner,
              repo: branchLookup.remote.repo,
              number,
              url: validateHttpUrl(payload.url, fallbackUrl)
            };
            addRef(ref, "branch");
            // Prefer a newer valid viewCache entry over an older branch snapshot so states never regress across chats.
            const newerView = this.viewCache.get(key);
            if (newerView && newerView.result.ok && newerView.epoch > branchLoad.epoch && currentNow - newerView.at < newerView.ttlMs) {
              hydratedByKey.set(key, payloadToItem(ref, newerView.result.value, refsByKey.get(key)!.sources));
              continue;
            }
            // Defer >=100 check rollups to gh pr view so full checks load; only fresh branch fetches seed viewCache.
            const checksPotentiallyTruncated = Array.isArray(payload.statusCheckRollup)
              && payload.statusCheckRollup.length >= GH_LIST_CHECK_ROLLUP_PAGE_BOUND;
            if (!checksPotentiallyTruncated) {
              hydratedByKey.set(key, payloadToItem(ref, payload, refsByKey.get(key)!.sources));
              if (!branchLoad.fromCache) {
                this.seedViewCache(key, payload, currentNow, branchLoad.epoch);
              }
            }
          }
          if (branchResult.partialError) {
            recordError(branchLookup.remote.host, branchResult.partialError, false);
          }
        } else {
          recordError(branchLookup.remote.host, branchResult, false);
        }
      }
    }

    const toHydrate = [...refsByKey.values()].filter((entry) => !hydratedByKey.has(entry.ref.key));
    if (toHydrate.length > 0) {
      const results = await Promise.all(toHydrate.map(async (entry) => {
        if (!isTrustedGitHubLookupHost(entry.ref.host, trustedEnterpriseHosts)) {
          return { entry, result: undefined as GhLoadResult<GhPrPayload> | undefined };
        }
        const checkAborted = (): { authState: "gh_missing" | "auth_required"; message: string } | undefined => {
          if (ghMissingMessage) return { authState: "gh_missing", message: ghMissingMessage };
          const existingHostError = authErrorByHost.get(entry.ref.host);
          return existingHostError ? { authState: "auth_required", message: existingHostError } : undefined;
        };
        const abortedBefore = checkAborted();
        if (abortedBefore) {
          return { entry, result: { ok: false as const, ...abortedBefore } };
        }
        const loaded = await this.loadPullRequestView(entry.ref, env, runGh, now, refresh, checkAborted, (failed) => {
          if (failed.authState === "gh_missing") {
            ghMissingMessage ??= failed.message;
          } else if (failed.authState === "auth_required") {
            authErrorByHost.set(entry.ref.host, failed.message);
          }
        });
        const result = loaded.result;
        if (!result.ok) {
          if (result.authState === "gh_missing") {
            ghMissingMessage ??= result.message;
          } else if (result.authState === "auth_required") {
            authErrorByHost.set(entry.ref.host, result.message);
          }
        }
        return { entry, result };
      }));

      for (const { entry, result } of results) {
        if (!result) {
          hydratedByKey.set(entry.ref.key, unavailableItem(entry.ref, entry.sources));
        } else if (result.ok) {
          hydratedByKey.set(entry.ref.key, payloadToItem(entry.ref, result.value, entry.sources));
        } else {
          hydratedByKey.set(entry.ref.key, unavailableItem(entry.ref, entry.sources));
          recordError(entry.ref.host, result, true);
        }
      }
    }

    const items = sortChatPullRequests([...hydratedByKey.values()]);
    const uniqueRepos = new Set(items.map((item) => canonicalRepoKey(item.host, item.owner, item.repo)));
    const localRepoKey = primaryRemote
      ? canonicalRepoKey(primaryRemote.host, primaryRemote.owner, primaryRemote.repo)
      : undefined;
    const multiRepo = uniqueRepos.size > 1
      || (Boolean(localRepoKey) && items.some((item) => canonicalRepoKey(item.host, item.owner, item.repo) !== localRepoKey));
    return {
      items,
      ...(repoUrl ? { repoUrl } : {}),
      ...(checkoutKey ? { checkoutKey } : {}),
      authState,
      ...(errorMessage ? { error: errorMessage } : {}),
      multiRepo
    };
  }

  private async resolveRemoteByName(
    repoPath: string,
    remoteName: string,
    extraHosts: ReadonlySet<string>,
    now: () => number,
    refresh: boolean
  ): Promise<GitHubRemoteRepo | undefined> {
    const remoteResult = await this.deps.runGit(repoPath, ["remote", "get-url", remoteName]).catch(() => undefined);
    if (!remoteResult || remoteResult.exitCode !== 0) return undefined;
    const rawRemote = remoteResult.stdout.trim();
    const parts = parseGitRemoteParts(rawRemote);
    let resolvedSshHost: string | undefined;
    if (parts?.isSsh && !isGitHubRemoteHost(parts.host) && !extraHosts.has(parts.host)) {
      resolvedSshHost = await this.resolveSshAlias(parts.host, extraHosts, now, refresh);
    }
    return parseGitHubRemoteUrl(rawRemote, resolvedSshHost, extraHosts);
  }

  private async resolveLocalGitHubContext(
    access: ConversationAccessRecord,
    extraHosts: ReadonlySet<string>,
    now: () => number,
    refresh: boolean
  ): Promise<LocalGitHubContext> {
    const repoPath = access.repoPath?.trim();
    if (!repoPath) return {};

    // Always inspect origin independently for Enterprise trust and repoUrl (identical for local and cloud chats).
    const originRemote = await this.resolveRemoteByName(repoPath, "origin", extraHosts, now, refresh);
    if (!mainSessionRunsLocally(access)) {
      return originRemote ? { originRemote } : {};
    }

    const branchRes = await this.deps.runGit(repoPath, ["branch", "--show-current"]).catch(() => undefined);
    const localBranch = branchRes && branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";
    if (!localBranch) {
      return originRemote ? { originRemote } : {};
    }

    const [pushRemoteRes, trackingRemoteRes, trackingMergeRes, pushDefaultRes] = await Promise.all([
      this.deps.runGit(repoPath, ["config", "--get", `branch.${localBranch}.pushRemote`]).catch(() => undefined),
      this.deps.runGit(repoPath, ["config", "--get", `branch.${localBranch}.remote`]).catch(() => undefined),
      this.deps.runGit(repoPath, ["config", "--get", `branch.${localBranch}.merge`]).catch(() => undefined),
      this.deps.runGit(repoPath, ["config", "--get", "push.default"]).catch(() => undefined)
    ]);
    const pushRemote = pushRemoteRes && pushRemoteRes.exitCode === 0 ? pushRemoteRes.stdout.trim() : "";
    const trackingRemote = trackingRemoteRes && trackingRemoteRes.exitCode === 0 ? trackingRemoteRes.stdout.trim() : "";
    const trackingMerge = trackingMergeRes && trackingMergeRes.exitCode === 0 ? trackingMergeRes.stdout.trim() : "";
    const pushDefault = pushDefaultRes && pushDefaultRes.exitCode === 0 ? pushDefaultRes.stdout.trim().toLowerCase() : "";

    // Match gh's own branch rule: skip special non-branch refs (e.g. `gh pr checkout` `refs/pull/42/head`);
    // use the local branch name by default (so `git checkout -b feat origin/beta` queries `feat` and
    // local-only `remote = "."` never substitutes a local branch onto origin); only substitute `merge`
    // when push.default is `upstream` or `tracking` and pushRemote doesn't point at another remote.
    if (trackingRemote && trackingRemote !== "." && trackingMerge && !trackingMerge.startsWith("refs/heads/")) {
      return originRemote ? { originRemote } : {};
    }
    const remoteName = (pushRemote && pushRemote !== ".")
      ? pushRemote
      : (trackingRemote && trackingRemote !== ".")
        ? trackingRemote
        : "origin";
    let headBranch = localBranch;
    if (
      (!pushRemote || pushRemote === trackingRemote)
      && trackingRemote && trackingRemote !== "."
      && trackingMerge.startsWith("refs/heads/")
      && (pushDefault === "upstream" || pushDefault === "tracking")
    ) {
      headBranch = trackingMerge.slice("refs/heads/".length);
    }

    const branchRemote = remoteName === "origin"
      ? originRemote
      : await this.resolveRemoteByName(repoPath, remoteName, extraHosts, now, refresh);
    if (!branchRemote) {
      return originRemote ? { originRemote } : {};
    }

    let localDefaultBranch: string | undefined;
    const headRef = await this.deps.runGit(repoPath, ["symbolic-ref", "--short", `refs/remotes/${remoteName}/HEAD`]).catch(() => undefined);
    if (headRef && headRef.exitCode === 0) {
      const refText = headRef.stdout.trim();
      const prefix = `${remoteName}/`;
      if (refText.startsWith(prefix)) {
        localDefaultBranch = refText.slice(prefix.length);
      }
    }

    return {
      ...(originRemote ? { originRemote } : {}),
      branchLookup: {
        remote: branchRemote,
        branch: headBranch,
        ...(localDefaultBranch ? { localDefaultBranch } : {})
      }
    };
  }

  private async resolveSshAlias(
    alias: string,
    extraHosts: ReadonlySet<string>,
    now: () => number,
    refresh: boolean
  ): Promise<string | undefined> {
    const key = alias.trim().toLowerCase();
    if (!key) return undefined;
    const cached = this.sshAliasCache.get(key);
    if (cached) {
      if (cached.value !== null) {
        return cached.value;
      }
      if (!refresh && now() - cached.at < PR_ERROR_CACHE_TTL_MS) {
        return undefined;
      }
    }
    const resolver = this.deps.resolveSshHost ?? defaultResolveSshHost;
    const raw = await resolver(alias).catch(() => undefined);
    const normalized = raw?.trim().toLowerCase();
    // `ssh -G` echoes an unconfigured alias back as hostname; treat unrecognized unchanged hosts as unresolved so refresh retries.
    const resolved = normalized && (isGitHubRemoteHost(normalized) || extraHosts.has(normalized))
      ? normalized
      : undefined;
    setBoundedCache(this.sshAliasCache, key, { at: now(), value: resolved ?? null });
    return resolved;
  }

  private async checkRemoteDefaultBranch(
    branchLookup: { remote: GitHubRemoteRepo; branch: string; localDefaultBranch?: string },
    env: NodeJS.ProcessEnv,
    runGh: (args: string[], env: NodeJS.ProcessEnv) => Promise<CommandResult>
  ): Promise<{ ok: true; status: "default" | "non_default" | "unknown" } | ({ ok: false } & GhErrorDetail)> {
    if (branchLookup.localDefaultBranch) {
      return { ok: true, status: branchLookup.branch === branchLookup.localDefaultBranch ? "default" : "non_default" };
    }
    const repoKey = canonicalRepoKey(branchLookup.remote.host, branchLookup.remote.owner, branchLookup.remote.repo);
    const cachedName = this.defaultBranchCache.get(repoKey);
    if (cachedName) {
      return { ok: true, status: branchLookup.branch === cachedName ? "default" : "non_default" };
    }
    try {
      const repoArg = formatGhRepoArg(branchLookup.remote.host, branchLookup.remote.owner, branchLookup.remote.repo);
      const res = await this.ghLimiter.run(() => runGh(["repo", "view", repoArg, "--json", "defaultBranchRef"], env));
      const parsed = JSON.parse(res.stdout || "{}") as { defaultBranchRef?: { name?: unknown } };
      const name = typeof parsed.defaultBranchRef?.name === "string" && parsed.defaultBranchRef.name.trim()
        ? parsed.defaultBranchRef.name.trim()
        : undefined;
      if (!name) {
        return { ok: true, status: "unknown" };
      }
      setBoundedCache(this.defaultBranchCache, repoKey, name);
      return { ok: true, status: branchLookup.branch === name ? "default" : "non_default" };
    } catch (error) {
      return { ok: false, ...classifyGhError(error) };
    }
  }

  private seedViewCache(key: string, payload: GhPrPayload, at: number, sourceEpoch: number): void {
    const epochKey = `view:${key}`;
    if ((this.latestEpoch.get(epochKey) ?? 0) >= sourceEpoch) {
      return;
    }
    this.latestEpoch.set(epochKey, sourceEpoch);
    setBoundedCache(this.viewCache, key, { at, ttlMs: PR_CACHE_TTL_MS, epoch: sourceEpoch, result: { ok: true, value: payload } });
  }

  private loadCached<T>(
    namespace: string,
    cache: Map<string, CacheEntry<T>>,
    inFlight: Map<string, InFlightEntry<T>>,
    cacheKey: string,
    now: () => number,
    refresh: boolean,
    fetcher: () => Promise<GhLoadResult<T>>
  ): Promise<{ result: GhLoadResult<T>; epoch: number; fromCache: boolean }> {
    const existing = inFlight.get(cacheKey);
    if (existing && (!refresh || existing.refresh)) {
      return existing.promise;
    }
    if (!refresh) {
      const cached = cache.get(cacheKey);
      if (cached && now() - cached.at < cached.ttlMs) {
        return Promise.resolve({ result: cached.result, epoch: cached.epoch, fromCache: true });
      }
    }
    const epochKey = `${namespace}:${cacheKey}`;
    const epoch = ++this.epochCounter;
    this.latestEpoch.set(epochKey, epoch);
    const promise = this.ghLimiter.run(fetcher).then((result) => {
      const incomplete = result.ok && Boolean(result.partialError);
      if (this.latestEpoch.get(epochKey) === epoch) {
        if (incomplete) {
          cache.delete(cacheKey);
        } else {
          const ttlMs = result.ok || result.notFound ? PR_CACHE_TTL_MS : PR_ERROR_CACHE_TTL_MS;
          setBoundedCache(cache, cacheKey, { at: now(), ttlMs, epoch, result });
        }
      }
      return { result, epoch, fromCache: false };
    }).finally(() => {
      if (inFlight.get(cacheKey)?.promise === promise) {
        inFlight.delete(cacheKey);
      }
    });
    inFlight.set(cacheKey, { refresh, promise });
    return promise;
  }

  private loadBranchPullRequests(
    remote: GitHubRemoteRepo,
    branch: string,
    env: NodeJS.ProcessEnv,
    runGh: (args: string[], env: NodeJS.ProcessEnv) => Promise<CommandResult>,
    now: () => number,
    refresh: boolean
  ): Promise<{ result: GhLoadResult<GhPrPayload[]>; epoch: number; fromCache: boolean }> {
    const cacheKey = `${canonicalRepoKey(remote.host, remote.owner, remote.repo)}#${branch}`;
    return this.loadCached("branch", this.branchCache, this.inFlightBranch, cacheKey, now, refresh, async () => {
      try {
        const repoArg = formatGhRepoArg(remote.host, remote.owner, remote.repo);
        const result = await runGh(
          ["pr", "list", "--repo", repoArg, "--head", branch, "--state", "all", "--limit", String(GH_PR_LIST_LIMIT), "--json", GH_PR_FIELDS],
          env
        );
        const parsed = JSON.parse(result.stdout || "[]") as unknown;
        const allPayloads = Array.isArray(parsed) ? parsed.map(compactGhPr) : [];
        if (allPayloads.length >= GH_PR_LIST_LIMIT) {
          try {
            const openRes = await runGh(
              ["pr", "list", "--repo", repoArg, "--head", branch, "--state", "open", "--limit", String(GH_PR_LIST_LIMIT), "--json", GH_PR_FIELDS],
              env
            );
            const openParsed = JSON.parse(openRes.stdout || "[]") as unknown;
            if (Array.isArray(openParsed)) {
              const seen = new Set(allPayloads.map((item) => Number(item.number)));
              for (const item of openParsed as GhPrResponse[]) {
                const num = Number(item.number);
                if (!seen.has(num)) {
                  seen.add(num);
                  allPayloads.push(compactGhPr(item));
                }
              }
            }
          } catch (openError) {
            return { ok: true, value: allPayloads, partialError: classifyGhError(openError) };
          }
        }
        return { ok: true, value: allPayloads };
      } catch (error) {
        return { ok: false, ...classifyGhError(error) };
      }
    });
  }

  private loadPullRequestView(
    ref: PullRequestRef,
    env: NodeJS.ProcessEnv,
    runGh: (args: string[], env: NodeJS.ProcessEnv) => Promise<CommandResult>,
    now: () => number,
    refresh: boolean,
    checkAborted?: () => { authState: "gh_missing" | "auth_required"; message: string } | undefined,
    onFailure?: (failed: GhErrorDetail) => void
  ): Promise<{ result: GhLoadResult<GhPrPayload>; epoch: number; fromCache: boolean }> {
    return this.loadCached("view", this.viewCache, this.inFlightView, ref.key, now, refresh, async () => {
      const aborted = checkAborted?.();
      if (aborted) {
        return { ok: false, ...aborted };
      }
      try {
        const repoArg = formatGhRepoArg(ref.host, ref.owner, ref.repo);
        const result = await runGh(["pr", "view", String(ref.number), "--repo", repoArg, "--json", GH_PR_FIELDS], env);
        const parsed = JSON.parse(result.stdout || "{}") as GhPrResponse;
        return { ok: true, value: compactGhPr(parsed) };
      } catch (error) {
        const failed = classifyGhError(error);
        onFailure?.(failed);
        return { ok: false, ...failed };
      }
    });
  }
}
