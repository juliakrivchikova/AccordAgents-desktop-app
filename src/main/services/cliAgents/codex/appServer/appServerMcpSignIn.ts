import type { McpServerStatus } from "../../../../../shared/connectorSignIn";
import { asRecord, stringField } from "../../runs/records";
import type { CodexMcpSignIn, SavedMcpServer } from "../../types";
import type { AppServerLaunch } from "./launch";
import type { AppServerModules } from "./modules";

/** How long one server's status may take (1 to 11 ms measured; a busy
 *  process gets far longer, since a missed answer reads as failed). */
const SERVER_STATUS_TIMEOUT_MS = 10_000;
/** How long Codex may take to hand out a sign-in address (it reads the
 *  server's OAuth metadata and registers the client first). */
const LOGIN_START_TIMEOUT_MS = 30_000;
/** Codex gives a server 30 s to start before it says it failed. */
const SERVER_START_TIMEOUT_MS = 45_000;
const CONFIG_TIMEOUT_MS = 15_000;
/** Codex may list a server as failed a moment before it says why. */
const START_ERROR_GRACE_MS = 2_000;
/** Completions kept per process: one per sign-in, so a handful at most. */
const MAX_COMPLETIONS = 50;

interface LoginCompletion {
  name: string;
  loginId?: string;
  success: boolean;
  error?: string;
  at: number;
}

/**
 * The state Codex gives one MCP server of a thread (`mcpServerStatus/list`,
 * codex-cli 0.174), in the words the sign-in card uses: `connected`,
 * `needs-auth` (not logged in, or its sign-in ran out), `pending`, `disabled`
 * or `failed`. `startup` is what `mcpServer/startupStatus/updated` said last.
 */
export function codexMcpServerStatus(name: string, entry: Record<string, unknown> | undefined, startup: string | undefined): McpServerStatus {
  const runtime = entry ? stringField(entry, "runtimeStatus") : undefined;
  const auth = entry ? stringField(entry, "authStatus") : undefined;
  if (runtime === "connected" || (!runtime && startup === "ready")) return { name, status: "connected" };
  if (runtime === "disabled") return { name, status: "disabled" };
  if (runtime === "authenticationRequired" || auth === "notLoggedIn" || (!runtime && startup === "authenticationRequired")) return { name, status: "needs-auth" };
  if (runtime === "starting" || runtime === "notStarted" || (!runtime && startup === "starting")) return { name, status: "pending" };
  return { name, status: "failed" };
}

/** Codex's reason for a server that did not start, without the names of its
 *  own types around it (twice in each such error, codex-cli 0.177). */
function startFailureWords(error: string): string {
  return /error: (?:Client error: )?(.+?), when send initialize request/s.exec(error)?.[1] ?? error;
}

/**
 * Signing the member's thread in to one of its MCP servers, as the Codex app
 * does: `mcpServer/oauth/login` hands out the address and listens for the
 * browser's return on this computer; `mcpServer/oauthLogin/completed` says
 * how it went, and Codex then starts the server again in the thread by
 * itself (`mcpServer/startupStatus/updated` ready), with no restart.
 */
export class AppServerMcpSignIn implements CodexMcpSignIn {
  private completions: LoginCompletion[] = [];
  private readonly waiters = new Set<() => void>();
  /** Why each server last failed to start, in Codex's words. */
  private readonly startErrors = new Map<string, string>();
  /** Servers written to Codex's settings here, for taking them back. */
  private readonly written = new Set<string>();
  /** The threads did not take the last change of the settings yet. */
  private reloadDue = false;

  constructor(
    private readonly codex: Pick<AppServerModules, "connection" | "thread" | "tools">,
    private readonly launch: Pick<AppServerLaunch, "repoPath" | "runCodex">
  ) {}

  handleNotification(record: Record<string, unknown>): void {
    const method = stringField(record, "method");
    if (method !== "mcpServer/oauthLogin/completed" && method !== "mcpServer/startupStatus/updated") return;
    const params = asRecord(record.params) ?? {};
    const name = stringField(params, "name");
    if (!name) return;
    if (method === "mcpServer/startupStatus/updated") {
      const failure = stringField(params, "error");
      if (failure) this.startErrors.set(name, startFailureWords(failure));
      else this.startErrors.delete(name);
      return;
    }
    const loginId = stringField(params, "loginId");
    const error = stringField(params, "error");
    this.completions.push({ name, ...(loginId ? { loginId } : {}), success: params.success === true, ...(error ? { error } : {}), at: Date.now() });
    if (this.completions.length > MAX_COMPLETIONS) this.completions = this.completions.slice(-MAX_COMPLETIONS);
    for (const wake of [...this.waiters]) wake();
  }

  async servers(): Promise<McpServerStatus[] | undefined> {
    const threadId = this.codex.thread.threadId;
    if (!threadId || !this.codex.thread.initialized) return undefined;
    const servers: McpServerStatus[] = [];
    // Asked by server name: asked without one, Codex starts every server again.
    for (const name of [...this.codex.tools.startupStatuses(threadId).keys()]) {
      const server = await this.server(name);
      if (server) servers.push(server);
    }
    return servers;
  }

  async server(name: string): Promise<McpServerStatus | undefined> {
    const threadId = this.codex.thread.threadId;
    if (!threadId || !this.codex.thread.initialized) return undefined;
    if (this.reloadDue) await this.reloadServers().catch(() => undefined);
    const answer = asRecord(await this.codex.connection.sendRequest("mcpServerStatus/list",
      { threadId, serverName: name, detail: "toolsAndAuthOnly" }, SERVER_STATUS_TIMEOUT_MS).catch(() => undefined));
    const entry = (Array.isArray(answer?.data) ? answer.data : []).map(asRecord).find((item) => item && stringField(item, "name") === name);
    const startup = this.codex.tools.startupStatuses(threadId).get(name);
    // An empty list is Codex's answer for a name it does not have (any more);
    // no answer in time leaves what it said as the server started.
    if (!entry && (answer || startup === undefined)) return undefined;
    const url = entry ? stringField(entry, "httpUrl") : undefined;
    return { ...codexMcpServerStatus(name, entry, startup), ...(url ? { url } : {}) };
  }

  async login(name: string, timeoutSecs: number): Promise<{ authUrl: string; loginId?: string }> {
    // With the thread: a server from the project's own .codex/config.toml (or
    // the thread's config) is unknown to Codex without it.
    const threadId = this.codex.thread.threadId;
    const answer = asRecord(await this.codex.connection.sendRequest("mcpServer/oauth/login",
      { name, timeoutSecs, ...(threadId ? { threadId } : {}) }, LOGIN_START_TIMEOUT_MS));
    const authUrl = answer ? stringField(answer, "authorizationUrl") : undefined;
    if (!authUrl) throw new Error("Codex gave no sign-in address.");
    const loginId = answer ? stringField(answer, "loginId") : undefined;
    return { authUrl, ...(loginId ? { loginId } : {}) };
  }

  /** How the sign-in to `name` started at or after `since` went: a success
   *  if any came back, else the newest failure; waits up to `waitMs` for one. */
  async loginResult(name: string, since: number, waitMs: number, signal?: AbortSignal): Promise<{ success: boolean; error?: string } | undefined> {
    const found = (): LoginCompletion | undefined => {
      const mine = this.completions.filter((item) => item.name === name && item.at >= since);
      return mine.find((item) => item.success) ?? mine.at(-1);
    };
    const deadline = Date.now() + waitMs;
    let result = found();
    while (!result && Date.now() < deadline && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          signal?.removeEventListener("abort", wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.max(0, deadline - Date.now()));
        timer.unref?.();
        this.waiters.add(wake);
        signal?.addEventListener("abort", wake, { once: true });
      });
      result = found();
    }
    return result ? { success: result.success, ...(result.error ? { error: result.error } : {}) } : undefined;
  }

  // Adding a server (codex-cli 0.177): Codex keeps its servers in its own
  // config.toml, for every project (it writes no other), and its running
  // threads take a change of them on `config/mcpServer/reload`. So one write
  // both connects a server and keeps it.

  async saved(name: string): Promise<SavedMcpServer | undefined> {
    // Read as it is now (a terminal may have changed it since the thread
    // started), the project's own config.toml with it; a plugin's server only
    // the thread knows.
    const answer = asRecord(await this.codex.connection.sendRequest("config/read",
      { includeLayers: false, cwd: this.launch.repoPath }, CONFIG_TIMEOUT_MS));
    const entry = asRecord(asRecord(asRecord(answer?.config)?.mcp_servers)?.[name]);
    const server = entry ? undefined : await this.server(name);
    const url = entry ? stringField(entry, "url") : server?.url;
    return entry || server ? { ...(url ? { url } : {}) } : undefined;
  }

  async connect(name: string, url: string, signal?: AbortSignal): Promise<McpServerStatus> {
    if (!await this.saved(name)) {
      this.written.add(name);
      await this.writeServer(name, { url });
    }
    this.startErrors.delete(name);
    await this.reloadServers();
    const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
    let failedAt: number | undefined;
    for (;;) {
      const status = (await this.server(name))?.status ?? "pending";
      const error = this.startErrors.get(name);
      if (status === "failed") failedAt ??= Date.now();
      const settled = status === "failed" ? error !== undefined || Date.now() - failedAt! >= START_ERROR_GRACE_MS : status !== "pending";
      if (settled || Date.now() >= deadline || signal?.aborted) return { name, status, ...(error ? { error } : {}) };
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async disconnect(name: string): Promise<void> {
    if (!this.written.has(name)) return;
    try {
      await this.writeServer(name, null);
      // Not taken by the threads now: before Codex is next asked about them.
      await this.reloadServers().catch(() => undefined);
    } catch {
      // This process ended meanwhile, as Stop ends it: `codex mcp remove`.
      await this.launch.runCodex(["mcp", "remove", name], CONFIG_TIMEOUT_MS);
    }
    this.written.delete(name);
    this.codex.tools.forget(name);
  }

  /** `connect` wrote it. */
  async save(name: string): Promise<void> {
    this.written.delete(name);
  }

  private async writeServer(name: string, value: { url: string } | null): Promise<void> {
    await this.codex.connection.sendRequest("config/value/write",
      { keyPath: `mcp_servers.${name}`, value, mergeStrategy: "replace" }, CONFIG_TIMEOUT_MS);
  }

  private async reloadServers(): Promise<void> {
    this.reloadDue = true;
    await this.codex.connection.sendRequest("config/mcpServer/reload", {}, CONFIG_TIMEOUT_MS);
    this.reloadDue = false;
  }
}
