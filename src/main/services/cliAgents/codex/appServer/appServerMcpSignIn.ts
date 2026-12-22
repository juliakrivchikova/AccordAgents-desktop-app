import type { McpServerStatus } from "../../../../../shared/connectorSignIn";
import { asRecord, stringField } from "../../runs/records";
import type { CodexMcpSignIn } from "../../types";
import type { AppServerModules } from "./modules";

/** How long one server's status may take (1 to 11 ms measured; a busy
 *  process gets far longer, since a missed answer reads as failed). */
const SERVER_STATUS_TIMEOUT_MS = 10_000;
/** How long Codex may take to hand out a sign-in address (it reads the
 *  server's OAuth metadata and registers the client first). */
const LOGIN_START_TIMEOUT_MS = 30_000;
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

  constructor(private readonly codex: Pick<AppServerModules, "connection" | "thread" | "tools">) {}

  handleNotification(record: Record<string, unknown>): void {
    if (stringField(record, "method") !== "mcpServer/oauthLogin/completed") return;
    const params = asRecord(record.params) ?? {};
    const name = stringField(params, "name");
    if (!name) return;
    const loginId = stringField(params, "loginId");
    const error = stringField(params, "error");
    this.completions.push({ name, ...(loginId ? { loginId } : {}), success: params.success === true, ...(error ? { error } : {}), at: Date.now() });
    if (this.completions.length > MAX_COMPLETIONS) this.completions = this.completions.slice(-MAX_COMPLETIONS);
    for (const wake of [...this.waiters]) wake();
  }

  async servers(): Promise<McpServerStatus[] | undefined> {
    const threadId = this.codex.thread.threadId;
    if (!threadId || !this.codex.thread.initialized) return undefined;
    const statuses: McpServerStatus[] = [];
    // Asked by server name: asked without one, Codex starts every server again.
    for (const [name, status] of this.codex.tools.startupStatuses(threadId)) {
      statuses.push(codexMcpServerStatus(name, await this.statusEntry(threadId, name), status));
    }
    return statuses;
  }

  async server(name: string): Promise<McpServerStatus | undefined> {
    const threadId = this.codex.thread.threadId;
    if (!threadId || !this.codex.thread.initialized) return undefined;
    const entry = await this.statusEntry(threadId, name);
    // Codex answers an unknown name with an empty list.
    return entry || this.codex.tools.startupStatuses(threadId).has(name)
      ? codexMcpServerStatus(name, entry, this.codex.tools.startupStatuses(threadId).get(name))
      : undefined;
  }

  private async statusEntry(threadId: string, name: string): Promise<Record<string, unknown> | undefined> {
    const answer = await this.codex.connection.sendRequest("mcpServerStatus/list",
      { threadId, serverName: name, detail: "toolsAndAuthOnly" }, SERVER_STATUS_TIMEOUT_MS).catch(() => undefined);
    const entry = asRecord((asRecord(answer)?.data as unknown[] | undefined)?.[0]);
    return entry && stringField(entry, "name") === name ? entry : undefined;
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
}
