import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GEMINI_APP_MCP_SERVER } from "../../geminiExec";

const GEMINI_MCP_PROXY_ARG = "--accordagents-gemini-mcp-proxy";

export class CliGeminiResumeMissError extends Error {
  constructor(status: string, response: string | undefined) {
    super(`Antigravity CLI could not resume the conversation (status ${status})${response ? `: ${response.slice(0, 200)}` : "."}`);
    this.name = "CliGeminiResumeMissError";
  }
}

export interface GeminiMcpConfigEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** Whether an entry already in the file starts a working proxy: its command
 *  and every absolute path among its arguments (an unpackaged app's folder)
 *  still exist. Every proxy is the same stdio-to-HTTP bridge, reading where
 *  to connect from the environment agy inherits, so any working one serves
 *  any instance of the app. */
async function usableEntry(entry: unknown): Promise<boolean> {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const { command, args } = entry as { command?: unknown; args?: unknown };
  if (typeof command !== "string" || !path.isAbsolute(command)) return false;
  const paths = [command, ...(Array.isArray(args) ? args.filter((arg): arg is string => typeof arg === "string" && path.isAbsolute(arg)) : [])];
  try {
    await access(command, fsConstants.X_OK);
    await Promise.all(paths.slice(1).map((item) => access(item)));
    return true;
  } catch {
    return false;
  }
}

export async function syncGeminiMcpConfig(
  configPath: string,
  desiredEntry: GeminiMcpConfigEntry,
  options: {
    /** A test or development instance (its own profile, or the app run
     *  from source) leaves a working entry as it is, so QA never rewrites
     *  the file the User's installed app keeps (2026-12-02: QA instances
     *  kept pointing it at their worktrees). */
    keepUsableEntry?: boolean;
  } = {}
): Promise<void> {
  let config: Record<string, unknown>;
  try {
    const contents = await readFile(configPath, "utf8");
    if (!contents.trim()) {
      config = {};
    } else {
      const parsed = JSON.parse(contents) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Antigravity MCP config must contain a JSON object.");
      }
      config = parsed as Record<string, unknown>;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
    config = {};
  }
  if (
    config.mcpServers !== undefined &&
    (!config.mcpServers || typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers))
  ) {
    throw new Error("Antigravity MCP config field mcpServers must contain a JSON object.");
  }
  const servers = (config.mcpServers ?? {}) as Record<string, unknown>;
  if (JSON.stringify(servers[GEMINI_APP_MCP_SERVER]) === JSON.stringify(desiredEntry)) {
    return;
  }
  if (options.keepUsableEntry && await usableEntry(servers[GEMINI_APP_MCP_SERVER])) {
    return;
  }
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify({
    ...config,
    mcpServers: { ...servers, [GEMINI_APP_MCP_SERVER]: desiredEntry }
  }, null, 2)}\n`, "utf8");
}

export function geminiMcpProxyLaunchArgs(
  defaultApp = Boolean(process.defaultApp),
  defaultAppPath = process.argv[1]
): string[] {
  const appPath = defaultApp && defaultAppPath?.trim()
    ? path.resolve(defaultAppPath.trim())
    : undefined;
  return [...(appPath ? [appPath] : []), GEMINI_MCP_PROXY_ARG];
}
