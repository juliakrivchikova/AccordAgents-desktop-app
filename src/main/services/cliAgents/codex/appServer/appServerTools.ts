import { normalizeAgentToolSurface, type AgentMcpServerReport, type AgentToolSurface } from "../../../../../shared/agentToolSurface";
import type { ParticipantRunResult } from "../../../providers";
import { asRecord, stringField } from "../../runs/records";
import type { AppServerModules } from "./modules";

/** How long one server's status may take: Codex answers it from the thread's
 *  live connection (1 to 11 ms measured on 0.170.0). */
const SERVER_STATUS_TIMEOUT_MS = 3_000;
/** How long a turn's end waits for a read already under way. */
const READ_WAIT_MS = 1_000;

/** What this app-server's thread can use, as Codex reports it: each MCP
 *  server's startup state (`mcpServer/startupStatus/updated`), then, once
 *  none is starting, how many tools each ready server has, from
 *  `mcpServerStatus/list` asked by thread and server name (asked without a
 *  server name, Codex starts every server again for the answer). Codex lists
 *  none of its own tools, so the report has only its MCP servers. Read in the
 *  background; a turn's result carries the report there is when it ends. */
export class AppServerTools {
  private threadId: string | undefined;
  private readonly statuses = new Map<string, string>();
  private surface: AgentToolSurface | undefined;
  /** The statuses the report was read for, and the read under way. */
  private readFor: string | undefined;
  private reading: Promise<void> | undefined;

  constructor(private readonly server: Pick<AppServerModules, "connection">) {}

  handleNotification(record: Record<string, unknown>): void {
    if (stringField(record, "method") !== "mcpServer/startupStatus/updated") return;
    const params = asRecord(record.params) ?? {};
    const threadId = stringField(params, "threadId");
    const name = stringField(params, "name");
    const status = stringField(params, "status");
    if (!threadId || !name || !status) return;
    if (threadId !== this.threadId) {
      this.threadId = threadId;
      this.statuses.clear();
      this.surface = undefined;
      this.readFor = undefined;
    }
    this.statuses.set(name, status);
    this.startRead();
  }

  /** The turn's result with what its thread can use, when Codex said it (a
   *  member's thread always has at least the app's own server). */
  async withSurface(result: ParticipantRunResult): Promise<ParticipantRunResult> {
    if (!result.sessionId || result.sessionId !== this.threadId) return result;
    this.startRead();
    if (this.reading) await Promise.race([this.reading, new Promise((resolve) => setTimeout(resolve, READ_WAIT_MS))]);
    return this.surface && result.sessionId === this.threadId ? { ...result, toolSurface: this.surface } : result;
  }

  private startRead(): void {
    const threadId = this.threadId;
    const key = JSON.stringify([threadId, ...[...this.statuses].sort()]);
    if (!threadId || this.readFor === key || this.reading || [...this.statuses.values()].includes("starting")) return;
    const reading = this.read(threadId, key).finally(() => {
      if (this.reading === reading) this.reading = undefined;
    });
    this.reading = reading;
  }

  private async read(threadId: string, key: string): Promise<void> {
    const servers: AgentMcpServerReport[] = [];
    let complete = true;
    for (const [name, status] of [...this.statuses].sort(([left], [right]) => left.localeCompare(right))) {
      if (status !== "ready") {
        servers.push({ name, status });
        continue;
      }
      const answer = await this.server.connection.sendRequest("mcpServerStatus/list",
        { threadId, serverName: name, detail: "toolsAndAuthOnly" }, SERVER_STATUS_TIMEOUT_MS).catch(() => undefined);
      const entry = asRecord((asRecord(answer)?.data as unknown[] | undefined)?.[0]);
      if (!entry) complete = false;
      const toolCount = entry ? Object.keys(asRecord(entry.tools) ?? {}).length : undefined;
      servers.push({ name, status: (entry && stringField(entry, "runtimeStatus")) || status, ...(toolCount ? { toolCount } : {}) });
    }
    if (this.threadId !== threadId) return;
    this.surface = normalizeAgentToolSurface({ source: "codex-cli", updatedAt: new Date().toISOString(), mcpServers: servers });
    // A server Codex did not answer for is asked again with the next turn's end.
    if (complete) this.readFor = key;
  }
}
