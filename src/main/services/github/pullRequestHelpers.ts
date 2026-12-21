import type {
  ChatPullRequestItem,
  PullRequestChecksState,
  PullRequestRef,
  PullRequestReviewState,
  PullRequestSource,
  PullRequestState
} from "../../../shared/types/pullRequests";

const PR_URL_PATTERN = /https?:\/\/([A-Za-z0-9.-]+)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\/([A-Za-z0-9_.][A-Za-z0-9_.-]*)\/pull\/([1-9]\d*)(?=$|[^0-9A-Za-z_-])/g;
const OWNER_SEGMENT_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const GHE_SUBDOMAIN_PATTERN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ghe\.com$/;
const ENTERPRISE_GITHUB_HOST_PATTERN = /^github\.[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const SPOOFED_GITHUB_PREFIXES = ["github.com.", "github.io."];

const SOURCE_ORDER: readonly PullRequestSource[] = ["branch", "chat", "task"];

export function canonicalRepoKey(host: string, owner: string, repo: string): string {
  return `${host.trim().toLowerCase()}/${owner.trim().toLowerCase()}/${repo.trim().toLowerCase()}`;
}

export function canonicalPullRequestKey(host: string, owner: string, repo: string, number: number): string {
  return `${canonicalRepoKey(host, owner, repo)}#${number}`;
}

/** Always qualifies `--repo` with host (including `github.com`) so an Enterprise `GH_HOST` cannot hijack public repos. */
export function formatGhRepoArg(host: string, owner: string, repo: string): string {
  return `${host.trim().toLowerCase()}/${owner.trim()}/${repo.trim()}`;
}

function isValidHost(host: string): boolean {
  if (!host || host.length > 253 || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  return host.includes(".") && /^[a-z0-9.-]+$/i.test(host);
}

function isValidOwnerSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && OWNER_SEGMENT_PATTERN.test(segment);
}

function isValidRepoSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && REPO_SEGMENT_PATTERN.test(segment);
}

export function isGitHubRemoteHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  if (!isValidHost(lower)) {
    return false;
  }
  if (lower === "github.com" || GHE_SUBDOMAIN_PATTERN.test(lower)) {
    return true;
  }
  if (SPOOFED_GITHUB_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  return ENTERPRISE_GITHUB_HOST_PATTERN.test(lower);
}

/** Hosts safe for authenticated `gh` API requests: GitHub-owned domains plus explicitly configured Enterprise hosts. */
export function isTrustedGitHubLookupHost(host: string, trustedEnterpriseHosts: ReadonlySet<string>): boolean {
  const lower = host.trim().toLowerCase();
  if (!isValidHost(lower)) return false;
  if (lower === "github.com" || GHE_SUBDOMAIN_PATTERN.test(lower)) return true;
  return trustedEnterpriseHosts.has(lower);
}

export function validateHttpUrl(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && isValidHost(parsed.hostname)) {
      return parsed.toString();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export function extractPullRequestRefsFromText(
  text: string,
  extraHosts?: ReadonlySet<string>
): PullRequestRef[] {
  if (!text || !text.includes("/pull/")) {
    return [];
  }
  const seen = new Map<string, PullRequestRef>();
  for (const match of text.matchAll(PR_URL_PATTERN)) {
    const rawHost = match[1] ?? "";
    const owner = match[2] ?? "";
    const repo = match[3] ?? "";
    const number = Number(match[4]);
    const host = rawHost.toLowerCase();
    const recognizedHost = isGitHubRemoteHost(host) || Boolean(extraHosts?.has(host));
    if (!recognizedHost || !isValidOwnerSegment(owner) || !isValidRepoSegment(repo) || !Number.isSafeInteger(number) || number <= 0) {
      continue;
    }
    const key = canonicalPullRequestKey(host, owner, repo, number);
    if (!seen.has(key)) {
      seen.set(key, {
        key,
        host,
        owner,
        repo,
        number,
        url: `https://${host}/${owner}/${repo}/pull/${number}`
      });
    }
  }
  return [...seen.values()];
}

export interface GitHubRemoteRepo {
  host: string;
  owner: string;
  repo: string;
  webUrl: string;
}

export interface ParsedGitRemote {
  host: string;
  owner: string;
  repo: string;
  isSsh: boolean;
}

export function parseGitRemoteParts(remoteUrl: string): ParsedGitRemote | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  let host = "";
  let pathPart = "";
  let isSsh = false;
  const scpMatch = /^(?:[^@\s]+@)?([A-Za-z0-9._-]+):(\/?[^\s]+)$/.exec(trimmed);
  if (scpMatch && !trimmed.includes("://")) {
    host = scpMatch[1] ?? "";
    pathPart = (scpMatch[2] ?? "").replace(/^\/+/, "");
    isSsh = true;
  } else {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:" && parsed.protocol !== "ssh:" && parsed.protocol !== "git:") {
        return undefined;
      }
      host = parsed.hostname;
      pathPart = parsed.pathname.replace(/^\/+/, "");
      isSsh = parsed.protocol === "ssh:";
    } catch {
      return undefined;
    }
  }
  const segments = pathPart.replace(/\/+$/, "").replace(/\.git$/i, "").split("/").filter(Boolean);
  if (segments.length !== 2) {
    return undefined;
  }
  const [owner, repo] = segments as [string, string];
  if (!isValidOwnerSegment(owner) || !isValidRepoSegment(repo)) {
    return undefined;
  }
  return { host: host.trim().toLowerCase(), owner, repo, isSsh };
}

export function parseGitHubRemoteUrl(
  remoteUrl: string,
  resolvedSshHost?: string,
  extraHosts?: ReadonlySet<string>
): GitHubRemoteRepo | undefined {
  const parts = parseGitRemoteParts(remoteUrl);
  if (!parts) return undefined;
  const recognizedRaw = isGitHubRemoteHost(parts.host) || Boolean(extraHosts?.has(parts.host));
  const host = (parts.isSsh && !recognizedRaw && resolvedSshHost)
    ? resolvedSshHost.trim().toLowerCase()
    : parts.host;
  if (!isGitHubRemoteHost(host) && !extraHosts?.has(host)) {
    return undefined;
  }
  return { host, owner: parts.owner, repo: parts.repo, webUrl: `https://${host}/${parts.owner}/${parts.repo}` };
}

const BODY_PREVIEW_LIMIT = 240;

export function pullRequestBodyPreview(body: unknown): string | undefined {
  if (typeof body !== "string") return undefined;
  const text = body
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>\n]*)?\/?>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:>\s?)+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...text];
  if (chars.length <= BODY_PREVIEW_LIMIT) return text || undefined;
  return chars.slice(0, BODY_PREVIEW_LIMIT - 1).join("").trimEnd() + "…";
}

export function normalizePullRequestState(state: unknown, isDraft: unknown): PullRequestState {
  if (isDraft === true && String(state ?? "").toUpperCase() === "OPEN") {
    return "draft";
  }
  switch (String(state ?? "").toUpperCase()) {
    case "OPEN":
      return "open";
    case "MERGED":
      return "merged";
    case "CLOSED":
      return "closed";
    default:
      return "unavailable";
  }
}

export function normalizePullRequestReview(decision: unknown): PullRequestReviewState {
  switch (String(decision ?? "").toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changes_requested";
    case "REVIEW_REQUIRED":
      return "review_required";
    default:
      return "none";
  }
}

const FAILING_CHECK_VALUES = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);
const PENDING_CHECK_VALUES = new Set(["PENDING", "QUEUED", "IN_PROGRESS", "EXPECTED", "WAITING", "REQUESTED"]);
const PASSING_CHECK_VALUES = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

export function classifyPullRequestChecks(rollup: unknown): { state: PullRequestChecksState; summary?: string } {
  if (!Array.isArray(rollup) || rollup.length === 0) {
    return { state: "none" };
  }
  let passing = 0;
  let failing = 0;
  let pending = 0;
  for (const item of rollup) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const conclusion = typeof record.conclusion === "string" && record.conclusion.trim() ? record.conclusion.trim().toUpperCase() : "";
    const status = typeof record.status === "string" && record.status.trim() ? record.status.trim().toUpperCase() : "";
    const state = typeof record.state === "string" && record.state.trim() ? record.state.trim().toUpperCase() : "";
    const verdict = conclusion || state || status;
    if (!verdict) continue;
    if (FAILING_CHECK_VALUES.has(verdict)) failing += 1;
    else if (PENDING_CHECK_VALUES.has(verdict)) pending += 1;
    else if (PASSING_CHECK_VALUES.has(verdict)) passing += 1;
  }
  const total = passing + failing + pending;
  if (total === 0) return { state: "none" };
  if (failing > 0) return { state: "failing", summary: `${failing} of ${total} failed` };
  if (pending > 0) return { state: "pending", summary: `${pending} of ${total} running` };
  return { state: "passing", summary: `${passing} passed` };
}

export function mergePullRequestSources(
  existing: readonly PullRequestSource[],
  incoming: readonly PullRequestSource[]
): PullRequestSource[] {
  const combined = new Set<PullRequestSource>([...existing, ...incoming]);
  return SOURCE_ORDER.filter((source) => combined.has(source));
}

function stateRank(state: PullRequestState): number {
  switch (state) {
    case "open":
      return 0;
    case "draft":
      return 1;
    case "unavailable":
      return 2;
    case "merged":
      return 3;
    case "closed":
      return 4;
  }
}

function sourceRank(sources: readonly PullRequestSource[]): number {
  if (sources.includes("branch")) return 0;
  if (sources.includes("chat")) return 1;
  if (sources.includes("task")) return 2;
  return 3;
}

function parsedTimestamp(iso: string | undefined): number {
  if (!iso) return -Infinity;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

export function sortChatPullRequests(items: readonly ChatPullRequestItem[]): ChatPullRequestItem[] {
  return [...items].sort((left, right) =>
    stateRank(left.state) - stateRank(right.state)
    || sourceRank(left.sources) - sourceRank(right.sources)
    || (parsedTimestamp(right.updatedAt) - parsedTimestamp(left.updatedAt))
    || left.key.localeCompare(right.key)
  );
}
