import type { ChildProcess } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserDevServer, BrowserDevServers, BrowserDevServerStatus } from "../../../shared/browser";
import { commandEnvironment, ensureLoginShellEnvPrimed, spawnCommand } from "../command";
import { terminateProcessTreeIfRunning } from "../processTermination";
import { devServerCommandLine, LAUNCH_CONFIG_FILE, launchConfigFor, parseLaunchConfig, withAutoVerify, type DevServerConfig, type LaunchConfig } from "./launchConfig";

/** How much of a server's output is kept to read back. */
const LOG_MAX_CHARS = 256 * 1024;
const READY_POLL_MS = 200;
/** A server asked to stop that is still there after this is killed. */
const STOP_GRACE_MS = 3_000;
/** Windows ends a console program's tree only by force: a gentler request
 *  is refused, and what the command started would stay on the port. */
const STOP_SIGNAL: NodeJS.Signals = process.platform === "win32" ? "SIGKILL" : "SIGTERM";

interface RunningServer {
  child: ChildProcess;
  port: number;
  url: string;
  status: Exclude<BrowserDevServerStatus, "stopped">;
  error?: string;
  /** Whether it answers on its port; false once it ended before it did. */
  ready: Promise<boolean>;
  exited: Promise<void>;
  stopping?: boolean;
}

async function portAnswers(port: number): Promise<boolean> {
  const answers = (host: string): Promise<boolean> => new Promise((resolve) => {
    const socket = connect({ port, host });
    const done = (value: boolean) => () => { socket.destroy(); resolve(value); };
    socket.once("connect", done(true)).once("error", done(false)).setTimeout(1_000, done(false));
  });
  // Dev servers listen on either: Vite on ::1 only, others on 127.0.0.1.
  return (await Promise.all([answers("127.0.0.1"), answers("::1")])).includes(true);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, () => {
      const address = probe.address();
      probe.close(() => typeof address === "object" && address ? resolve(address.port) : reject(new Error("No free port.")));
    });
  });
}

/** Colours and cursor moves of a terminal, which a log read back has none of. */
function plainOutput(text: string): string {
  return text.replace(/\u001b(?:\[[\d;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g, "").replace(/\r(?!\n)/g, "\n");
}

/** The dev servers of the User's projects: what each `.claude/launch.json`
 *  lists, started and stopped here, all stopped when the app quits. */
export class DevServers {
  private readonly projects = new Map<string, Map<string, RunningServer>>();
  /** A server's output outlives it: why it stopped is in its last lines. */
  private readonly logs = new Map<string, string>();

  constructor(private readonly onChanged: (root: string) => void) {}

  async list(root: string): Promise<BrowserDevServers> {
    let config: LaunchConfig | undefined;
    try {
      config = await this.config(root);
    } catch (error) {
      return { configPath: LAUNCH_CONFIG_FILE, problem: (error as Error).message, servers: [] };
    }
    if (!config) return { servers: [] };
    const { autoVerify } = config;
    return { configPath: LAUNCH_CONFIG_FILE, servers: config.servers.map((server) => this.describe(root, server, autoVerify)) };
  }

  /** The server's entry, for the approval of its command before it starts. */
  async find(root: string, name: string): Promise<DevServerConfig> {
    const config = await this.config(root);
    if (!config) throw new Error(`The project has no ${LAUNCH_CONFIG_FILE}. Create it with a "configurations" list: each entry has name, runtimeExecutable, runtimeArgs and port.`);
    const server = config.servers.find((item) => item.name === name);
    if (!server) throw new Error(`${LAUNCH_CONFIG_FILE} has no server named "${name}". It has: ${config.servers.map((item) => item.name).join(", ") || "none"}.`);
    return server;
  }

  /** Starts the entry as given (what was approved is what runs) and answers
   *  once its process is up; `ready` says when it serves pages, or that it
   *  ended before that. */
  async start(root: string, server: DevServerConfig): Promise<{ url: string; ready: Promise<boolean> }> {
    if (!server.command) return { url: server.url ?? `http://localhost:${server.port}/`, ready: Promise.resolve(true) };
    const current = this.running(root, server.name);
    if (current) return { url: current.url, ready: current.ready };
    // One being stopped holds its port until it is gone.
    await this.projects.get(root)?.get(server.name)?.exited;
    const { command } = server;
    const busy = await portAnswers(server.port);
    if (busy && server.autoPort !== true) {
      throw new Error(`Port ${server.port} is already in use, so "${server.name}" was not started. Stop what uses it, or add "autoPort": true to its entry in ${LAUNCH_CONFIG_FILE}.`);
    }
    const port = busy ? await freePort() : server.port;
    await ensureLoginShellEnvPrimed();
    const again = this.running(root, server.name);
    if (again) return { url: again.url, ready: again.ready };
    const child = spawnCommand(command.file, command.args, {
      cwd: command.cwd,
      env: commandEnvironment({ ...command.env, PORT: String(port) }),
      // Its own group, so stopping it also stops what it started.
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const logKey = `${root}\n${server.name}`;
    this.logs.set(logKey, "");
    const append = (chunk: string): void => {
      this.logs.set(logKey, `${this.logs.get(logKey) ?? ""}${plainOutput(chunk)}`.slice(-LOG_MAX_CHARS));
    };
    child.stdout?.setEncoding("utf8").on("data", append);
    child.stderr?.setEncoding("utf8").on("data", append);
    const url = server.url && !busy ? server.url : `http://localhost:${port}/`;
    const entry: RunningServer = { child, port, url, status: "starting", ready: Promise.resolve(false), exited: Promise.resolve() };
    entry.exited = new Promise((resolve) => {
      const ended = (reason: string) => (): void => {
        resolve();
        if (entry.stopping) this.projects.get(root)?.delete(server.name);
        else Object.assign(entry, { status: "failed", error: reason });
        this.onChanged(root);
      };
      child.once("error", (error) => ended(`Could not start: ${error.message}`)());
      child.once("exit", (code, signal) => ended(`Stopped by itself (${signal ?? `exit code ${code}`}).`)());
    });
    entry.ready = this.waitUntilReady(root, entry);
    const servers = this.projects.get(root) ?? new Map<string, RunningServer>();
    this.projects.set(root, servers.set(server.name, entry));
    this.onChanged(root);
    return { url, ready: entry.ready };
  }

  async stop(root: string, name: string): Promise<void> {
    const entry = this.projects.get(root)?.get(name);
    if (!entry) return;
    if (entry.status === "failed") {
      this.projects.get(root)?.delete(name);
      this.onChanged(root);
      return;
    }
    entry.stopping = true;
    terminateProcessTreeIfRunning(entry.child, STOP_SIGNAL);
    const stopped = await Promise.race([entry.exited.then(() => true), delay(STOP_GRACE_MS, false, { ref: false })]);
    if (!stopped) terminateProcessTreeIfRunning(entry.child, "SIGKILL");
    await entry.exited;
  }

  async stopAll(root: string): Promise<void> {
    await Promise.all([...this.projects.get(root)?.keys() ?? []].map((name) => this.stop(root, name)));
  }

  /** The app is going: every server at once, without waiting. */
  killAll(): void {
    for (const servers of this.projects.values()) {
      for (const entry of servers.values()) {
        entry.stopping = true;
        terminateProcessTreeIfRunning(entry.child, STOP_SIGNAL);
      }
    }
  }

  isRunning(root: string, name: string): boolean {
    return this.running(root, name) !== undefined;
  }

  /** Why the server is not up, once it ended by itself. */
  failure(root: string, name: string): string | undefined {
    return this.projects.get(root)?.get(name)?.error;
  }

  readLogs(root: string, name: string): string {
    return this.logs.get(`${root}\n${name}`) ?? "";
  }

  async setAutoVerify(root: string, enabled: boolean): Promise<void> {
    const file = path.join(root, LAUNCH_CONFIG_FILE);
    await writeFile(file, withAutoVerify(await readFile(file, "utf8"), enabled));
    this.onChanged(root);
  }

  async createConfig(root: string): Promise<void> {
    const [packageJson, files] = await Promise.all([
      readFile(path.join(root, "package.json"), "utf8").catch(() => {
        throw new Error("The project has no package.json to read its dev server from. Ask a member to set up .claude/launch.json.");
      }),
      readdir(root)
    ]);
    const file = path.join(root, LAUNCH_CONFIG_FILE);
    await mkdir(path.dirname(file), { recursive: true });
    // Never over a file that appeared meanwhile.
    await writeFile(file, launchConfigFor(packageJson, files), { flag: "wx" });
    this.onChanged(root);
  }

  private async config(root: string): Promise<LaunchConfig | undefined> {
    const source = await readFile(path.join(root, LAUNCH_CONFIG_FILE), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      throw error;
    });
    return source === undefined ? undefined : parseLaunchConfig(source, root);
  }

  private running(root: string, name: string): RunningServer | undefined {
    const entry = this.projects.get(root)?.get(name);
    return entry && entry.status !== "failed" && !entry.stopping ? entry : undefined;
  }

  private describe(root: string, server: DevServerConfig, autoVerify: boolean): BrowserDevServer {
    const entry = this.projects.get(root)?.get(server.name);
    const command = devServerCommandLine(server);
    return {
      name: server.name,
      url: entry?.url ?? server.url ?? `http://localhost:${server.port}/`,
      ...(command ? { command } : {}),
      status: entry?.status ?? "stopped",
      ...(entry?.error ? { error: entry.error } : {}),
      autoVerify
    };
  }

  private async waitUntilReady(root: string, entry: RunningServer): Promise<boolean> {
    while (entry.status === "starting" && !entry.stopping) {
      if (await portAnswers(entry.port)) {
        // It may have ended while the port was asked.
        if (entry.stopping || entry.child.exitCode !== null || entry.child.signalCode !== null) return false;
        entry.status = "running";
        this.onChanged(root);
        return true;
      }
      await Promise.race([delay(READY_POLL_MS, undefined, { ref: false }), entry.exited]);
    }
    return false;
  }
}
