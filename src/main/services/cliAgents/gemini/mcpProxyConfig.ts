import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { GEMINI_APP_MCP_SERVER } from "../../geminiExec";

const GEMINI_MCP_PROXY_ARG = "--accordagents-gemini-mcp-proxy";
const GEMINI_MCP_PROXY_DIR = "gemini-mcp-proxy";
const GEMINI_MCP_PROXY_BINARY = "accordagents-gemini-mcp-proxy";
const GEMINI_MCP_PROXY_SELF_CHECK_ARG = "--self-check";
/** What native/gemini-mcp-proxy/main.rs answers to its self-check. */
const GEMINI_MCP_PROXY_SELF_CHECK_TOKEN = "accordagents-gemini-mcp-proxy ok";
const GEMINI_MCP_PROXY_SELF_CHECK_TIMEOUT_MS = 5_000;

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
    /** This app's own native proxy when it failed its self-check: an entry
     *  starting it is never kept, though the file still runs. */
    unusableCommand?: string;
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
  const existing = servers[GEMINI_APP_MCP_SERVER] as { command?: unknown } | undefined;
  const startsUnusableCommand = Boolean(options.unusableCommand) && existing?.command === options.unusableCommand;
  if (options.keepUsableEntry && !startsUnusableCommand && await usableEntry(existing)) {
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

export interface GeminiMcpProxyEntryOptions {
  isPackaged: boolean;
  /** The packaged app's resources folder (`process.resourcesPath`). */
  resourcesPath?: string;
  /** The unpackaged app's folder, whose `dist` holds the build. */
  appPath?: string;
  execPath?: string;
  defaultApp?: boolean;
  defaultAppPath?: string;
  platform?: NodeJS.Platform;
  selfCheckTimeoutMs?: number;
  /** Told once per binary (its path, modification time and size) that it
   *  did not pass its self-check, with why. */
  onNativeUnavailable?: (binary: string, reason: string) => void;
}

/** Where the native proxy is in this app: beside the asar when packaged
 *  (forge.config.ts), in `dist` when run from source. */
export function nativeGeminiMcpProxyPath(options: Pick<GeminiMcpProxyEntryOptions, "isPackaged" | "resourcesPath" | "appPath" | "platform">): string | undefined {
  const platform = options.platform ?? process.platform;
  const binaryName = platform === "win32" ? `${GEMINI_MCP_PROXY_BINARY}.exe` : GEMINI_MCP_PROXY_BINARY;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const appPath = options.appPath?.trim();
  const baseDir = options.isPackaged
    ? options.resourcesPath?.trim()
    : appPath ? pathApi.join(pathApi.resolve(appPath), "dist") : undefined;
  return baseDir ? pathApi.join(baseDir, GEMINI_MCP_PROXY_DIR, binaryName) : undefined;
}

/** The command agy starts for the app's tools: the native proxy (about 2 MB
 *  of memory) when this app has one that answers its self-check, else the
 *  app's own Electron binary in proxy mode (about 220 MB). A binary that
 *  does not start (another architecture, a missing system library, a damaged
 *  file) would leave agy without the app's tools, so it is never chosen
 *  unchecked. */
export async function geminiMcpProxyEntry(options: GeminiMcpProxyEntryOptions): Promise<GeminiMcpConfigEntry> {
  const binary = nativeGeminiMcpProxyPath(options);
  if (binary && await nativeGeminiMcpProxyWorks(binary, options)) {
    return { command: binary, args: [] };
  }
  return {
    command: options.execPath ?? process.execPath,
    args: geminiMcpProxyLaunchArgs(options.defaultApp ?? Boolean(process.defaultApp), options.defaultAppPath)
  };
}

/** Self-check results of this process, by binary path, modification time
 *  and size: a rebuilt or replaced binary is checked again. */
const nativeProxyChecks = new Map<string, Promise<string | undefined>>();

async function nativeGeminiMcpProxyWorks(binary: string, options: GeminiMcpProxyEntryOptions): Promise<boolean> {
  let key: string;
  try {
    const info = await stat(binary);
    if (!info.isFile()) return false;
    key = `${binary}\n${info.mtimeMs}\n${info.size}`;
  } catch {
    // Not built (a checkout without rustc): the Electron proxy, as always.
    return false;
  }
  let check = nativeProxyChecks.get(key);
  if (!check) {
    check = nativeProxySelfCheckFailure(binary, options.selfCheckTimeoutMs ?? GEMINI_MCP_PROXY_SELF_CHECK_TIMEOUT_MS);
    nativeProxyChecks.set(key, check);
    void check.then((failure) => {
      if (failure) options.onNativeUnavailable?.(binary, failure);
    }).catch(() => undefined);
  }
  return (await check) === undefined;
}

/** Undefined when the binary answered its self-check, else why not. */
function nativeProxySelfCheckFailure(binary: string, timeoutMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        binary,
        [GEMINI_MCP_PROXY_SELF_CHECK_ARG],
        { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true },
        (error, stdout) => {
          if (error) {
            resolve(error.killed ? `no answer within ${timeoutMs} ms` : error.message);
            return;
          }
          const answer = stdout.trim();
          resolve(answer === GEMINI_MCP_PROXY_SELF_CHECK_TOKEN ? undefined : `it answered ${JSON.stringify(answer.slice(0, 80))}`);
        }
      );
    } catch (error) {
      // A file the system cannot start at all (damaged, another format)
      // makes spawn throw instead of calling back (ENOEXEC, EBADMACHO).
      resolve(error instanceof Error ? error.message : String(error));
    }
  });
}
