import { parseMcpServerStatuses, sameMcpServerAddress, type McpServerStatus } from "../../../../shared/connectorSignIn";
import { CommandError, type CommandResult } from "../../command";
import type { MemberMcpServers, SavedMcpServer, WarmAgentEntry } from "../types";

/** Where a server the User connects from a chat is kept: `user` is every
 *  project of hers, on the device the member runs on. */
const NEW_SERVER_SCOPE = "user";
/** `claude mcp get` asks the server how it is before it answers. */
const CLAUDE_MCP_COMMAND_TIMEOUT_MS = 45_000;
/** Claude Code gives a server 30 s to connect before it says it failed. */
const CLAUDE_CONNECT_TIMEOUT_MS = 45_000;

/**
 * The MCP servers of a member's live Claude Code process, for adding one by
 * its address. The process reads its settings only as it starts, so a server
 * goes two ways: `mcp_set_servers` connects it in the live process (its tools
 * are there for the reply in progress), and `claude mcp add` keeps it for
 * every session after. Checked on Claude Code 2.1.355.
 */
export class ClaudeMcpServers implements MemberMcpServers {
  /** What the app gave this process: `mcp_set_servers` replaces everything it
   *  set before, so each call names them all. The servers of the settings and
   *  of the launch stay as they are. */
  private readonly added = new Map<string, { type: "http"; url: string }>();

  constructor(
    private readonly entry: Pick<WarmAgentEntry, "control" | "cwd">,
    private readonly runClaude: (args: string[], cwd: string | undefined, timeoutMs: number) => Promise<CommandResult>
  ) {}

  async saved(name: string): Promise<SavedMcpServer | undefined> {
    try {
      const { stdout } = await this.runClaude(["mcp", "get", name], this.entry.cwd, CLAUDE_MCP_COMMAND_TIMEOUT_MS);
      const url = /^\s*URL:\s*(\S+)\s*$/m.exec(stdout)?.[1];
      return { ...(url ? { url } : {}), ...(/^\s*(?:Headers:|Type:\s*sse\b)/m.test(stdout) ? { onlyAtStart: true } : {}) };
    } catch (error) {
      if (/no mcp server/i.test(commandWords(error))) return undefined;
      throw new Error(commandWords(error));
    }
  }

  async connect(name: string, url: string, signal?: AbortSignal): Promise<McpServerStatus> {
    this.added.set(name, { type: "http", url });
    await this.setServers(signal);
    const status = await this.entry.control?.({ subtype: "mcp_status" }, CLAUDE_CONNECT_TIMEOUT_MS, signal);
    return parseMcpServerStatuses(status).find((server) => server.name === name) ?? { name, status: "failed" };
  }

  async disconnect(name: string): Promise<void> {
    // Only the live process has it, so nothing of it outlives a process that ended.
    if (this.added.delete(name)) await this.setServers().catch(() => undefined);
  }

  async save(name: string, url: string): Promise<void> {
    try {
      await this.runClaude(["mcp", "add", "--transport", "http", "--scope", NEW_SERVER_SCOPE, name, url], this.entry.cwd, CLAUDE_MCP_COMMAND_TIMEOUT_MS);
    } catch (error) {
      // Kept all the same: by this command before it failed, or by another
      // member's meanwhile.
      const saved = await this.saved(name).catch(() => undefined);
      if (!sameMcpServerAddress(saved?.url, url)) throw new Error(commandWords(error));
    }
  }

  private async setServers(signal?: AbortSignal): Promise<void> {
    if (!this.entry.control) throw new Error("this member's Claude Code process ended.");
    await this.entry.control({ subtype: "mcp_set_servers", servers: Object.fromEntries(this.added) }, CLAUDE_CONNECT_TIMEOUT_MS, signal);
  }
}

/** What the CLI said as its command failed, in one line. */
function commandWords(error: unknown): string {
  const result = error instanceof CommandError ? error.result : undefined;
  return (result?.stderr.trim() || result?.stdout.trim() || (error instanceof Error ? error.message : String(error))).replace(/\s+/g, " ");
}
