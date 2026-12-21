import { normalizeAgentToolSurface, type AgentMcpServerReport, type AgentToolSurface } from "../../../../../shared/agentToolSurface";
import type { AgentMcpAppReport } from "../../../../../shared/types";
import type { ParticipantRunResult } from "../../../providers";
import { asRecord, stringField } from "../../runs/records";
import type { AppServerModules } from "./modules";

/** How long one server's status may take: Codex answers it from the thread's
 *  live connection (1 to 11 ms measured on 0.170.0). */
const SERVER_STATUS_TIMEOUT_MS = 3_000;
/** How long a turn's end waits for a read already under way. */
const READ_WAIT_MS = 1_000;

interface ThreadToolsState {
  statuses: Map<string, string>;
  surface?: AgentToolSurface;
  /** The status snapshot `surface` was built for. */
  surfaceFor?: string;
  /** The status snapshot whose detail read succeeded for every ready server. */
  readFor?: string;
  reading?: Promise<void>;
}

/** Codex's one server for every app connected in ChatGPT; each tool names its app. */
const CODEX_APPS_SERVER = "codex_apps";

function codexApps(tools: readonly unknown[]): AgentMcpAppReport[] {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const name = stringField(asRecord(asRecord(tool)?._meta) ?? {}, "connector_name");
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort(([left], [right]) => left.localeCompare(right)).map(([name, toolCount]) => ({ name, toolCount }));
}

function statusKey(statuses: ReadonlyMap<string, string>): string {
  return JSON.stringify([...statuses].sort(([left], [right]) => left.localeCompare(right)));
}

function startupSurface(statuses: ReadonlyMap<string, string>): AgentToolSurface | undefined {
  if (statuses.size === 0) return undefined;
  const mcpServers: AgentMcpServerReport[] = [...statuses]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, status]) => ({ name, status }));
  return normalizeAgentToolSurface({ source: "codex-cli", updatedAt: new Date().toISOString(), mcpServers });
}

/** What this app-server's thread can use, as Codex reports it: each MCP
 *  server's startup state (`mcpServer/startupStatus/updated`), then, once
 *  none is starting, how many tools each ready server has, from
 *  `mcpServerStatus/list` asked by thread and server name (asked without a
 *  server name, Codex starts every server again for the answer). Codex lists
 *  none of its own tools, so the report has only its MCP servers. Read in the
 *  background; a turn's result carries the report there is when it ends.
 *  State is keyed by thread so child subagent threads on the same process
 *  never clobber the main thread's report. */
export class AppServerTools {
  private readonly threads = new Map<string, ThreadToolsState>();

  constructor(private readonly server: Pick<AppServerModules, "connection"> & Partial<Pick<AppServerModules, "thread">>) {}

  handleNotification(record: Record<string, unknown>): void {
    if (stringField(record, "method") !== "mcpServer/startupStatus/updated") return;
    const params = asRecord(record.params) ?? {};
    const threadId = stringField(params, "threadId");
    const name = stringField(params, "name");
    // "failed" alone would hide that a sign-in, not the server, ran out.
    const status = stringField(params, "failureReason") === "reauthenticationRequired" ? "authenticationRequired" : stringField(params, "status");
    if (!threadId || !name || !status) return;
    let state = this.threads.get(threadId);
    if (!state) {
      state = { statuses: new Map() };
      this.threads.set(threadId, state);
    }
    state.statuses.set(name, status);
    const mainThread = this.server.thread?.threadId;
    if (!mainThread || mainThread === threadId) this.startRead(threadId, state);
  }

  /** The MCP servers Codex started for the thread, each with its startup
   *  state (`mcpServer/startupStatus/updated`). */
  startupStatuses(threadId: string): ReadonlyMap<string, string> {
    return this.threads.get(threadId)?.statuses ?? new Map();
  }

  /** The turn's result with what its thread can use, when Codex said it (a
   *  member's thread always has at least the app's own server). */
  async withSurface(result: ParticipantRunResult): Promise<ParticipantRunResult> {
    const threadId = result.sessionId;
    const state = threadId ? this.threads.get(threadId) : undefined;
    if (!threadId || !state) return result;
    this.startRead(threadId, state);
    const deadline = Date.now() + READ_WAIT_MS;
    while (state.reading) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        state.reading,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, remaining);
          timer.unref?.();
        })
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    }
    const surface = state.surface && state.surfaceFor === statusKey(state.statuses)
      ? state.surface
      : startupSurface(state.statuses);
    return surface ? { ...result, toolSurface: surface } : result;
  }

  private startRead(threadId: string, state: ThreadToolsState): void {
    if (state.statuses.size === 0 || state.reading) return;
    const key = statusKey(state.statuses);
    if (state.readFor === key || [...state.statuses.values()].includes("starting")) return;
    const reading = this.read(threadId, state, key).finally(() => {
      if (state.reading === reading) state.reading = undefined;
      if (statusKey(state.statuses) !== key) this.startRead(threadId, state);
    });
    state.reading = reading;
  }

  private async read(threadId: string, state: ThreadToolsState, key: string): Promise<void> {
    const snapshot = [...state.statuses].sort(([left], [right]) => left.localeCompare(right));
    const servers: AgentMcpServerReport[] = [];
    let complete = true;
    for (const [name, status] of snapshot) {
      if (status !== "ready") {
        servers.push({ name, status });
        continue;
      }
      const answer = await this.server.connection.sendRequest("mcpServerStatus/list",
        { threadId, serverName: name, detail: "toolsAndAuthOnly" }, SERVER_STATUS_TIMEOUT_MS).catch(() => undefined);
      const entry = asRecord((asRecord(answer)?.data as unknown[] | undefined)?.[0]);
      if (!entry) complete = false;
      const tools = entry ? Object.values(asRecord(entry.tools) ?? {}) : [];
      const plugin = entry ? stringField(entry, "pluginId") : undefined;
      const apps = name === CODEX_APPS_SERVER ? codexApps(tools) : [];
      servers.push({
        name,
        status: (entry && stringField(entry, "runtimeStatus")) || status,
        ...(tools.length ? { toolCount: tools.length } : {}),
        ...(plugin ? { plugin } : {}),
        ...(apps.length ? { apps } : {})
      });
    }
    if (statusKey(state.statuses) !== key) return;
    state.surface = normalizeAgentToolSurface({ source: "codex-cli", updatedAt: new Date().toISOString(), mcpServers: servers });
    state.surfaceFor = key;
    // A server Codex did not answer for is asked again with the next turn's end.
    if (complete) state.readFor = key;
  }
}
