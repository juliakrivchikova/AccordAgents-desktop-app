import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { createWriteStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import crossSpawn from "cross-spawn";
import {
  capturePosixDescendantsFromTable, readPosixProcessTableSync, terminateProcess, terminateCapturedPosixProcesses, type CapturedPosixProcess
} from "./processTermination";
import { isSqliteShellCommand, sqliteErrorKind } from "../../shared/sqliteErrorKind";
import { startRunningTimeLimit } from "./runningTimeLimit";

const LOGIN_SHELL_ENV_TIMEOUT_MS = 8000;
const LOGIN_SHELL_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VOLATILE_LOGIN_SHELL_ENV_KEYS = new Set(["PWD", "OLDPWD", "SHLVL", "_", "TERM"]);

interface CommandDebugLogger {
  write(event: string, payload: Record<string, unknown>): Promise<void>;
}

export interface CommandResult {
  command: string;
  args: string[];
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

export const CLI_DIAGNOSTIC_TAIL_CHARS = 64 * 1024;

export interface CommandOptions {
  /** Private temporary output owned by a caller that may need the complete result. */
  stdoutFile?: string;
  cwd?: string;
  input?: string;
  /** Interactive input owned by the caller; never included in command arguments. */
  inputStream?: Readable;
  timeoutMs?: number;
  allowNoTimeout?: boolean;
  env?: NodeJS.ProcessEnv;
  envOptions?: CommandEnvironmentOptions;
  primeLoginShellEnv?: boolean;
  killProcessGroup?: boolean;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Use `env` as the whole environment: no `process.env`, no login-shell
   *  variables. For programs that must see only what they were given. */
  exactEnv?: boolean;
  /** Keep only the last N characters of stdout and of stderr. */
  maxOutputChars?: number;
  /** Called once with the child's pid (its process group with killProcessGroup). */
  onSpawn?: (pid: number) => void;
  /** With killProcessGroup: when the child itself exits, kill whatever it
   *  left running in its group and stop waiting for their output. The run
   *  is the child; background helpers do not outlive it. */
  killGroupOnExit?: boolean;
  /** With killProcessGroup: stopping the child (cancel or time limit) also
   *  stops what it started in process groups of their own, as agy runs each
   *  shell command; found under the child just before it is signalled, since
   *  once it is gone they belong to launchd. */
  stopDescendantGroups?: boolean;
}

export interface CommandEnvironmentOptions {
  dropProcessEnvKeysAbsentFromLoginShell?: readonly string[];
  /** Values the command gets unless this computer, the app's own environment
   *  or the caller sets them. */
  defaults?: Readonly<Record<string, string>>;
}

let loginShellEnv: NodeJS.ProcessEnv | undefined;
/** The last successful reading of what this computer sets (the login shell on
 *  macOS, the User and Machine variables on Windows); undefined until one
 *  succeeded. A later failed reading keeps the previous one. */
let computerVariables: NodeJS.ProcessEnv | undefined;
const computerReadListeners = new Set<() => void>();

/** Called after every successful reading of this computer, whoever asked for
 *  it (Settings, the CLI checks, a terminal), so the automatic variables
 *  follow the computer without waiting for the Environment page. */
export function onComputerEnvironmentRead(listener: () => void): () => void {
  computerReadListeners.add(listener);
  return () => computerReadListeners.delete(listener);
}

function computerEnvironmentWasRead(variables: NodeJS.ProcessEnv): void {
  computerVariables = variables;
  for (const listener of computerReadListeners) {
    try { listener(); } catch { /* a listener's failure is not the reading's */ }
  }
}
let loginShellEnvRefresh: Promise<LoginShellEnvironmentRefresh> | undefined;
let debugLogger: CommandDebugLogger | undefined;

export const spawnCommand: typeof import("node:child_process").spawn = crossSpawn.spawn;

export function setCommandDebugLogger(logger: CommandDebugLogger | undefined): void {
  debugLogger = logger;
}

export async function ensureLoginShellEnvPrimed(): Promise<NodeJS.ProcessEnv> {
  if (loginShellEnv) {
    return loginShellEnv;
  }
  return (await refreshLoginShellEnv()).env;
}

export interface LoginShellEnvironmentRefresh {
  ok: boolean;
  env: NodeJS.ProcessEnv;
}

export function refreshLoginShellEnv(): Promise<LoginShellEnvironmentRefresh> {
  if (loginShellEnvRefresh) {
    return loginShellEnvRefresh;
  }
  const refresh = captureFreshLoginShellEnv().finally(() => {
    if (loginShellEnvRefresh === refresh) {
      loginShellEnvRefresh = undefined;
    }
  });
  loginShellEnvRefresh = refresh;
  return refresh;
}

async function captureFreshLoginShellEnv(): Promise<LoginShellEnvironmentRefresh> {
  if (process.platform === "win32") {
    const [pathEnv, variables] = await Promise.all([captureWindowsPath(), captureWindowsVariables()]);
    loginShellEnv = pathEnv;
    if (variables) computerEnvironmentWasRead(variables);
    return { ok: true, env: loginShellEnv };
  }
  if (process.platform !== "darwin") {
    loginShellEnv = {};
    computerEnvironmentWasRead({ ...process.env });
    return { ok: true, env: {} };
  }
  try {
    const env = await captureLoginShellEnv();
    loginShellEnv = env;
    computerEnvironmentWasRead(env);
    return { ok: true, env };
  } catch (error) {
    void writeCommandDebugLog("command.login-shell-env-prime-failed", {
      reason: error instanceof CommandError && error.result.timedOut ? "timeout" : "failed"
    });
    return { ok: false, env: {} };
  }
}

export function commandEnvironment(extraEnv: NodeJS.ProcessEnv = {}, options: CommandEnvironmentOptions = {}): NodeJS.ProcessEnv {
  const shellEnv = loginShellEnv ?? {};
  const env: NodeJS.ProcessEnv = {
    ...options.defaults,
    ...process.env,
    ...shellEnv,
    ...extraEnv,
    PATH: commandPath(shellEnv.PATH ?? process.env.PATH, extraEnv.PATH)
  };
  for (const key of options.dropProcessEnvKeysAbsentFromLoginShell ?? []) {
    if (hasOwn(extraEnv, key) || hasOwn(shellEnv, key)) {
      continue;
    }
    delete env[key];
  }
  return env;
}

/** True once this computer has been read successfully. Until then the
 *  automatic variables are not brought in step: a failed first reading would
 *  look as if every variable had been removed. */
export function computerEnvironmentRead(): boolean {
  return computerVariables !== undefined;
}

/** What this computer sets right now, from the last successful reading only
 *  (not the environment the app was started with, which would keep a variable
 *  the computer no longer sets). The automatic variables come from it. */
export function computerEnvironment(): NodeJS.ProcessEnv {
  return { ...(computerVariables ?? {}) };
}

export class CommandError extends Error {
  readonly result: CommandResult;

  constructor(message: string, result: CommandResult) {
    super(message);
    this.name = "CommandError";
    this.result = result;
  }
}

/** True when a failed command (or any error) ran out of disk space. */
export function isDiskSpaceFailure(error: unknown): boolean {
  const chunks = [error instanceof Error ? error.message : String(error)];
  if (error instanceof CommandError) chunks.push(error.result.stdout, error.result.stderr);
  // Node's "ENOSPC: System limit for number of file watchers" is not the disk.
  return /no space left on device|disk quota exceeded|\benospc\b(?!:?\s*system limit)/i.test(chunks.join("\n"));
}

/** The last meaningful line a failed command printed, cleaned for a person:
 *  "ssh exited with code 1" alone does not say what went wrong. */
export function commandFailureDetail(error: unknown, maxLength = 240): string | undefined {
  if (!(error instanceof CommandError)) return undefined;
  const lines = `${error.result.stderr}`
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line && !/^(warning: permanently added|\+ )/i.test(line));
  const last = lines[lines.length - 1];
  if (!last) return undefined;
  return last.length > maxLength ? `${last.slice(0, maxLength - 1)}…` : last;
}

export function resolveCommandTimeoutMs(requestedTimeoutMs: number | undefined, allowNoTimeout = false): number {
  const requested = requestedTimeoutMs ?? 30_000;
  if (requested > 0) {
    return requested;
  }
  return requested === 0 && allowNoTimeout ? 0 : 30_000;
}

export async function runCommand(command: string, args: string[], options: CommandOptions = {}): Promise<CommandResult> {
  // The input can fail while the environment is still being read: keep its
  // error for the run instead of leaving it unhandled.
  let earlyInputError: Error | undefined;
  const holdEarlyInputError = (error: Error): void => {
    earlyInputError ??= error;
  };
  options.inputStream?.once("error", holdEarlyInputError);
  if (options.primeLoginShellEnv !== false) {
    await ensureLoginShellEnvPrimed();
  }
  options.inputStream?.off("error", holdEarlyInputError);
  const timeoutMs = resolveCommandTimeoutMs(options.timeoutMs, options.allowNoTimeout === true);

  let spooling: Promise<void> | undefined;
  const running = new Promise<CommandResult>((resolve, reject) => {
    const killProcessTree = options.killProcessGroup === true;
    const useProcessGroup = killProcessTree && process.platform !== "win32";
    const child = spawnCommand(command, args, {
      cwd: options.cwd,
      env: options.exactEnv === true ? { ...(options.env ?? {}) } : commandEnvironment(options.env, options.envOptions),
      detached: useProcessGroup,
      stdio: ["pipe", "pipe", "pipe"],
      // On Windows a console program started from the app gets a console
      // window of its own; closing it would kill the command.
      windowsHide: true
    });
    if (child.pid !== undefined) {
      options.onSpawn?.(child.pid);
    }
    const maxOutputChars = options.maxOutputChars !== undefined && options.maxOutputChars > 0 ? options.maxOutputChars : undefined;
    const keepTail = (text: string): string => (maxOutputChars !== undefined && text.length > maxOutputChars ? text.slice(-maxOutputChars) : text);

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let stdinError: Error | undefined;

    // Descendants of the child can inherit its stdio pipes and keep them open
    // past the child's death; `close` (and this promise) would then wait on
    // them indefinitely. A cancelled or timed-out run must not, so release our
    // ends once the child itself is gone.
    const releaseStdio = () => {
      options.inputStream?.unpipe(child.stdin);
      child.stdout.destroy();
      child.stderr.destroy();
    };

    let descendants: CapturedPosixProcess[] = [];
    const terminate = (signal: NodeJS.Signals): void => {
      if (useProcessGroup && child.pid) {
        // Read before the child is signalled: once it is gone, what it
        // started belongs to launchd. Read again at each signal, keeping
        // what was found, so a failed read or a process started since is
        // caught by the next one; one reading serves the signals too.
        const table = options.stopDescendantGroups === true ? readPosixProcessTableSync() ?? readPosixProcessTableSync() : undefined;
        if (table) {
          const childRunning = child.exitCode === null && child.signalCode === null;
          descendants = capturePosixDescendantsFromTable(childRunning ? child.pid : undefined, table, descendants);
        }
        try {
          process.kill(-child.pid, signal);
        } catch {
          // Fall back to the direct child when the process group is already gone
          // or the current platform cannot signal it.
          terminateProcess(child, signal, killProcessTree);
        }
        if (table) {
          terminateCapturedPosixProcesses(descendants, signal, () => table);
        }
        return;
      }
      terminateProcess(child, signal, killProcessTree);
    };

    const scheduleForceKill = (): void => {
      setTimeout(() => {
        // A shell can exit after SIGTERM while a descendant in its process
        // group ignores the signal. Escalate the whole group even after the
        // direct child has settled so readiness probes cannot leak helpers.
        if (useProcessGroup || !settled) {
          terminate("SIGKILL");
        }
        if (!settled) {
          releaseStdio();
        }
      }, 1500).unref();
    };

    const expire = (): void => {
      timedOut = true;
      terminate("SIGTERM");
      scheduleForceKill();
    };
    let cancelTimeLimit: (() => void) | undefined;
    if (timeoutMs > 0 && isSqliteShellCommand(command)) {
      // A database is not late for the time the computer slept.
      cancelTimeLimit = startRunningTimeLimit(timeoutMs, expire, { unref: true });
    } else if (timeoutMs > 0) {
      const timer = setTimeout(expire, timeoutMs);
      timer.unref();
      cancelTimeLimit = () => clearTimeout(timer);
    }

    const abort = () => {
      terminate("SIGTERM");
      scheduleForceKill();
    };

    if (options.signal?.aborted) {
      abort();
    }
    options.signal?.addEventListener("abort", abort, { once: true });

    child.on("exit", () => {
      if (!settled && (options.signal?.aborted || timedOut)) {
        releaseStdio();
      }
      if (options.killGroupOnExit === true && useProcessGroup && child.pid) {
        const pid = child.pid;
        // A short grace lets the child's last output arrive first.
        setTimeout(() => {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            // The group is already empty.
          }
          if (!settled) {
            releaseStdio();
          }
        }, 200).unref();
      }
    });

    if (options.stdoutFile) {
      spooling = pipeline(child.stdout, createWriteStream(options.stdoutFile, { flags: "wx", mode: 0o600 }));
      void spooling.catch(() => { if (!settled) terminate("SIGKILL"); });
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk) => {
      stdout = keepTail(stdout + chunk);
      options.onStdout?.(chunk);
    });

    child.stderr.on("data", (chunk) => {
      stderr = keepTail(stderr + chunk);
      options.onStderr?.(chunk);
    });

    child.stdin.on("error", (error) => {
      stdinError = error;
    });

    child.on("error", (error) => {
      options.inputStream?.unpipe(child.stdin);
      cancelTimeLimit?.();
      options.signal?.removeEventListener("abort", abort);
      settled = true;
      const result: CommandResult = { command, args, stdout, stderr: stderr || error.message, exitCode: null, timedOut };
      reject(new CommandError(error.message, result));
    });

    child.on("close", (exitCode) => {
      options.inputStream?.unpipe(child.stdin);
      cancelTimeLimit?.();
      options.signal?.removeEventListener("abort", abort);
      settled = true;
      const result: CommandResult = { command, args, stdout, stderr: stderr || stdinError?.message || "", exitCode, timedOut };

      if (options.signal?.aborted) {
        reject(new CommandError(`${command} was cancelled`, result));
        return;
      }

      if (timedOut) {
        reject(new CommandError(`${command} timed out after ${timeoutMs}ms`, result));
        return;
      }

      if (exitCode !== 0) {
        // The sqlite3 shell says which kind of failure it was; only that is
        // added, never its output, which repeats the failing statement.
        const kind = isSqliteShellCommand(command) ? sqliteErrorKind(stderr) : undefined;
        reject(new CommandError(`${command} exited with code ${exitCode}${kind ? `: ${kind}` : ""}`, result));
        return;
      }

      if (stdinError) {
        reject(new CommandError(stdinError.message, result));
        return;
      }

      resolve(result);
    });

    if (options.input) {
      child.stdin.write(options.input, (error) => {
        if (error) {
          stdinError = error;
        }
      });
    }
    if (options.inputStream && earlyInputError) {
      stdinError ??= earlyInputError;
      child.stdin.end();
    } else if (options.inputStream) {
      // pipe() leaves its destination open when the source fails: the child
      // would wait for more input until the timeout.
      options.inputStream.once("error", (error) => {
        stdinError ??= error;
        child.stdin.end();
      });
      options.inputStream.pipe(child.stdin);
    } else {
      child.stdin.end();
    }
  });
  try {
    const result = await running;
    await spooling;
    return result;
  } finally {
    // The caller can now remove its file, including after an aborted child.
    await spooling?.catch(() => undefined);
  }
}

function hasOwn(object: NodeJS.ProcessEnv, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export function parseLoginShellEnvOutput(stdout: string, startSentinel: string, endSentinel: string): NodeJS.ProcessEnv {
  const startMatch = new RegExp(`(^|\\n)${escapeRegExp(startSentinel)}\\r?\\n`).exec(stdout);
  if (!startMatch) {
    throw new Error("login shell env capture did not include a start sentinel");
  }
  const bodyStart = startMatch.index + startMatch[0].length;
  const endIndex = stdout.indexOf(endSentinel, bodyStart);
  if (endIndex < 0) {
    throw new Error("login shell env capture did not include an end sentinel");
  }
  const body = stdout.slice(bodyStart, endIndex);
  // `env -0` ends every entry with NUL; an older `env` prints one per line.
  const entries = body.includes("\0")
    ? body.split("\0")
    : body.split(/\r?\n/).map((line) => line.endsWith("\r") ? line.slice(0, -1) : line);

  const env: NodeJS.ProcessEnv = {};
  for (const entry of entries) {
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }
    const key = entry.slice(0, separatorIndex);
    if (!LOGIN_SHELL_ENV_KEY_PATTERN.test(key) || VOLATILE_LOGIN_SHELL_ENV_KEYS.has(key)) {
      continue;
    }
    env[key] = entry.slice(separatorIndex + 1);
  }
  return env;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface CommandLookupResult {
  status: "found" | "not-found" | "unknown";
  path?: string;
  timedOut?: boolean;
}

export interface CommandLookupInvocation {
  command: string;
  args: string[];
}

export function commandLookupInvocation(command: string, platform = process.platform): CommandLookupInvocation {
  return platform === "win32"
    ? { command: "where.exe", args: [command] }
    : { command: "which", args: [command] };
}

export function firstCommandLookupPath(
  stdout: string,
  platform = process.platform,
  pathExt = process.env.PATHEXT
): string | undefined {
  const candidates = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (platform !== "win32") {
    return candidates[0];
  }
  const runnableExtensions = new Set(
    (pathExt?.trim() || ".COM;.EXE;.BAT;.CMD")
      .split(";")
      .map((extension) => extension.trim().toLowerCase())
      .filter(Boolean)
      .map((extension) => extension.startsWith(".") ? extension : `.${extension}`)
  );
  return candidates.find((candidate) => runnableExtensions.has(path.extname(candidate).toLowerCase())) ?? candidates[0];
}

export async function lookupCommand(command: string, env?: NodeJS.ProcessEnv): Promise<CommandLookupResult> {
  const lookup = commandLookupInvocation(command);
  try {
    const result = await runCommand(lookup.command, lookup.args, {
      env,
      killProcessGroup: true,
      primeLoginShellEnv: env ? false : undefined,
      timeoutMs: 5000
    });
    const commandPath = firstCommandLookupPath(result.stdout, process.platform, env?.PATHEXT);
    return commandPath ? { status: "found", path: commandPath } : { status: "not-found" };
  } catch (error) {
    if (error instanceof CommandError && error.result.exitCode === 1 && !error.result.timedOut) {
      return { status: "not-found" };
    }
    return {
      status: "unknown",
      timedOut: error instanceof CommandError ? error.result.timedOut : false
    };
  }
}

export async function resolveCommandPath(command: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (path.isAbsolute(command)) {
    return command;
  }
  const result = await lookupCommand(command, env);
  if (result.status === "found" && result.path) {
    return result.path;
  }
  if (result.status === "not-found") {
    throw new Error(`${command} was not found on PATH.`);
  }
  throw new Error(`${command} executable lookup failed${result.timedOut ? " because it timed out" : ""}.`);
}

export async function commandExists(command: string): Promise<{ path?: string; version?: string; error?: string }> {
  const result = await lookupCommand(command);
  if (result.status === "found") {
    return { path: result.path };
  }
  return result.status === "not-found" ? {} : { error: "Command lookup failed." };
}

function commandPath(basePath?: string, extraPath?: string): string {
  return uniquePathSegments([
    ...(basePath ?? "").split(path.delimiter),
    ...(extraPath ?? "").split(path.delimiter),
    ...macOSUserPathSegments()
  ]).join(path.delimiter);
}

function uniquePathSegments(segments: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const segment of segments) {
    const normalized = segment.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function macOSUserPathSegments(): string[] {
  if (process.platform !== "darwin") {
    return [];
  }

  const home = homedir();
  return [
    path.join(home, ".local", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".asdf", "shims"),
    path.join(home, ".cargo", "bin"),
    ...nvmNodeBinSegments(home),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin"
  ].filter((segment) => existsSync(segment));
}

function nvmNodeBinSegments(home: string): string[] {
  const versionsRoot = path.join(home, ".nvm", "versions", "node");
  if (!existsSync(versionsRoot)) {
    return [];
  }

  try {
    return readdirSync(versionsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(versionsRoot, entry.name, "bin"))
      .filter((segment) => {
        try {
          return statSync(segment).isDirectory();
        } catch {
          return false;
        }
      })
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

async function captureLoginShellEnv(): Promise<NodeJS.ProcessEnv> {
  const shell = process.env.SHELL?.trim() || "/bin/zsh";
  const startSentinel = `__ACCORD_AGENTS_ENV_START_${randomUUID()}__`;
  const endSentinel = `__ACCORD_AGENTS_ENV_END_${randomUUID()}__`;
  const script = [
    `printf '%s\\n' ${shellQuote(startSentinel)}`,
    // NUL-separated: a value that spans lines (a key file, JSON) stays whole
    // instead of turning its later lines into variables of their own.
    "/usr/bin/env -0",
    `printf '%s\\n' ${shellQuote(endSentinel)}`
  ].join("; ");

  // Exactly the app's own environment, as a new Terminal window starts:
  // inheriting the previous reading would keep a variable the profile no
  // longer sets.
  const result = await runCommand(shell, ["-ilc", script], {
    env: process.env,
    exactEnv: true,
    primeLoginShellEnv: false,
    killProcessGroup: true,
    timeoutMs: LOGIN_SHELL_ENV_TIMEOUT_MS
  });
  return parseLoginShellEnvOutput(result.stdout, startSentinel, endSentinel);
}

/** Windows has no login shell: a new terminal takes PATH from the registry,
 *  where an installer adds its folder while the app runs. This process's own
 *  entries stay after it. Without the registry, PATH stays as it was. */
async function captureWindowsPath(): Promise<NodeJS.ProcessEnv> {
  try {
    const result = await runCommand(windowsPowerShellPath(), [
      "-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable('Path', 'Machine'); [Environment]::GetEnvironmentVariable('Path', 'User')"
    ], { env: process.env, primeLoginShellEnv: false, timeoutMs: LOGIN_SHELL_ENV_TIMEOUT_MS });
    const segments = [...result.stdout.split(/\r?\n/), process.env.PATH ?? ""].flatMap((value) => value.split(path.delimiter));
    return { PATH: uniquePathSegments(segments).join(path.delimiter) };
  } catch (error) {
    void writeCommandDebugLog("command.windows-path-refresh-failed", {
      reason: error instanceof CommandError && error.result.timedOut ? "timeout" : "failed"
    });
    return {};
  }
}

/** The Windows User and Machine variables (User wins), as a new terminal
 *  would get them. Undefined when they could not be read. */
async function captureWindowsVariables(): Promise<NodeJS.ProcessEnv | undefined> {
  try {
    const result = await runCommand(windowsPowerShellPath(), [
      "-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $o = [ordered]@{}; "
        + "foreach ($t in 'Machine','User') { $v = [Environment]::GetEnvironmentVariables($t); foreach ($k in $v.Keys) { $o[[string]$k] = [string]$v[$k] } }; "
        + "$o | ConvertTo-Json -Compress"
    ], { env: process.env, primeLoginShellEnv: false, timeoutMs: LOGIN_SHELL_ENV_TIMEOUT_MS });
    return parseWindowsVariables(result.stdout);
  } catch (error) {
    void writeCommandDebugLog("command.windows-variables-read-failed", {
      reason: error instanceof CommandError && error.result.timedOut ? "timeout" : "failed"
    });
    return undefined;
  }
}

/** PowerShell's JSON object of names and values; PATH stays with the PATH
 *  reading, which also keeps this process's own entries. */
export function parseWindowsVariables(stdout: string): NodeJS.ProcessEnv | undefined {
  const text = stdout.trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== "string" || key.toUpperCase() === "PATH") continue;
    env[key] = value;
  }
  return env;
}

export function windowsPowerShellPath(): string {
  return path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function writeCommandDebugLog(event: string, payload: Record<string, unknown>): Promise<void> {
  try {
    await debugLogger?.write(event, payload);
  } catch {
    // Debug logging must not affect command execution.
  }
}
