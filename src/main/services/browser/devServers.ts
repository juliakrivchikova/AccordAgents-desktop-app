import type { ChildProcess } from "node:child_process";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isLocalHost, type BrowserDevServer, type BrowserDevServers, type BrowserDevServerStatus } from "../../../shared/browser";
import { commandEnvironment, ensureLoginShellEnvPrimed, spawnCommand } from "../command";
import { terminateProcessTreeIfRunning } from "../processTermination";
import { isPathInside } from "../repoFile";
import {
  devServerCommandLine, LAUNCH_CONFIG_FILE, launchConfigFor, mayMovePort, onPort, parseLaunchConfig, withAutoVerify, type DevServerConfig, type LaunchConfig
} from "./launchConfig";

/** How much of a server's output is kept to read back. */
const LOG_MAX_CHARS = 256 * 1024;
const READY_POLL_MS = 200;
const END_POLL_MS = 50;
/** A server asked to stop that is still there after this is killed. */
const STOP_GRACE_MS = 3_000;
/** Windows ends a console program's tree only by force: a gentler request
 *  is refused, and what the command started would stay on the port. */
const STOP_SIGNAL: NodeJS.Signals = process.platform === "win32" ? "SIGKILL" : "SIGTERM";

/** One start of a server, from the moment it was asked for. */
interface ServerRun {
  /** Its entry as it runs: the file may have changed since. */
  server: DevServerConfig;
  /** None yet while its port is looked at. */
  child?: ChildProcess;
  url: string;
  status: Exclude<BrowserDevServerStatus, "stopped">;
  error?: string;
  /** Once its process is up. */
  started: Promise<StartedServer>;
  exited: Promise<void>;
  stopping?: boolean;
}

export interface StartedServer {
  url: string;
  /** Whether it answers on its port; false once it ended before it did. */
  ready: Promise<boolean>;
}

async function portAnswers(port: number): Promise<boolean> {
  const answers = (host: string): Promise<true> => new Promise((resolve, reject) => {
    const socket = connect({ port, host });
    const silent = (): void => { socket.destroy(); reject(new Error("No answer.")); };
    socket.once("connect", () => { socket.destroy(); resolve(true); }).once("error", silent).setTimeout(1_000, silent);
  });
  // Dev servers listen on either: Vite on ::1 only, others on 127.0.0.1.
  return Promise.any([answers("127.0.0.1"), answers("::1")]).catch(() => false);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, () => {
      const address = probe.address();
      probe.close(() => typeof address === "object" && address ? resolve(address.port) : reject(new Error("No free port.")));
    });
  });
}

/** Ends a server with everything it started, which may outlive the command itself. */
function endTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform === "win32" || child.pid === undefined) return terminateProcessTreeIfRunning(child, signal);
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Nothing of it is left.
  }
}

/** Ends a server, by force once it was given time. */
async function endFully(child: ChildProcess): Promise<void> {
  endTree(child, STOP_SIGNAL);
  for (const until = Date.now() + STOP_GRACE_MS; treeRuns(child); await delay(END_POLL_MS)) {
    if (Date.now() >= until) return endTree(child, "SIGKILL");
  }
}

/** Whether anything a server started still runs. */
function treeRuns(child: ChildProcess): boolean {
  if (child.pid === undefined) return false;
  if (process.platform === "win32") return child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether a folder of the project is really in it: a link may lead out. */
async function staysIn(root: string, folder: string): Promise<boolean> {
  return isPathInside(await realpath(root), await realpath(folder));
}

/** Colours and cursor moves of a terminal, which a log read back has none of. */
function plainOutput(text: string): string {
  return text.replace(/\u001b(?:\[[\d;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g, "").replace(/\r(?!\n)/g, "\n");
}

/** The dev servers of the User's projects: what each `.claude/launch.json`
 *  lists, started and stopped here, all stopped when the app quits. */
export class DevServers {
  private readonly projects = new Map<string, Map<string, ServerRun>>();
  /** A server's output outlives it: why it stopped is in its last lines. */
  private readonly logs = new Map<string, string>();

  constructor(private readonly onChanged: (root: string) => void) {}

  /** What the file lists, and what still runs of what it listed before. */
  async list(root: string): Promise<BrowserDevServers> {
    let config: LaunchConfig | undefined;
    let problem: string | undefined;
    try {
      config = await this.config(root);
    } catch (error) {
      problem = (error as Error).message;
    }
    const listed = new Set(config?.servers.map(({ name }) => name));
    const gone = [...this.projects.get(root)?.values() ?? []].filter(({ server, status }) => status !== "failed" && !listed.has(server.name));
    return {
      ...(config || problem ? { configPath: LAUNCH_CONFIG_FILE } : {}),
      ...(problem ? { problem } : {}),
      servers: [...config?.servers ?? [], ...gone.map(({ server }) => server)].map((server) => this.describe(root, server, config?.autoVerify !== false))
    };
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
  start(root: string, server: DevServerConfig): Promise<StartedServer> {
    const url = server.url ?? localUrl(server.port);
    if (!server.command) return Promise.resolve({ url, ready: Promise.resolve(true) });
    const servers = this.projects.get(root) ?? new Map<string, ServerRun>();
    this.projects.set(root, servers);
    const before = servers.get(server.name);
    if (before && isUp(before)) return before.started;
    const run: ServerRun = { server, url, status: "starting", started: Promise.resolve({ url, ready: Promise.resolve(false) }), exited: Promise.resolve() };
    // One being stopped holds its port until it is gone.
    run.started = (before?.exited ?? Promise.resolve()).then(() => this.launch(root, run)).catch((error: unknown) => {
      this.forget(root, run);
      throw error;
    });
    servers.set(server.name, run);
    this.onChanged(root);
    return run.started;
  }

  async stop(root: string, name: string): Promise<void> {
    const run = this.projects.get(root)?.get(name);
    if (!run) return;
    if (run.status === "failed") {
      this.projects.get(root)?.delete(name);
      this.onChanged(root);
      return;
    }
    run.stopping = true;
    // One whose port is still looked at does not start any more.
    await run.started.catch(() => undefined);
    if (run.child) await endFully(run.child);
    await run.exited;
  }

  async stopAll(root: string): Promise<void> {
    await Promise.all([...this.projects.get(root)?.keys() ?? []].map((name) => this.stop(root, name)));
  }

  /** The app is going: every server at once, without waiting. */
  killAll(): void {
    for (const servers of this.projects.values()) {
      for (const run of servers.values()) {
        run.stopping = true;
        const { child } = run;
        // The number of one that ended may be another program's by now.
        if (!child || run.status === "failed") continue;
        endTree(child, STOP_SIGNAL);
        // One that does not listen is not left behind on its port.
        process.once("exit", () => endTree(child, "SIGKILL"));
      }
    }
  }

  isRunning(root: string, name: string): boolean {
    const run = this.projects.get(root)?.get(name);
    return run !== undefined && isUp(run);
  }

  /** Whether a server of this name was started here, whatever the file lists now. */
  known(root: string, name: string): boolean {
    return this.logs.has(logKey(root, name));
  }

  /** Why the server is not up, once it ended by itself. */
  failure(root: string, name: string): string | undefined {
    return this.projects.get(root)?.get(name)?.error;
  }

  readLogs(root: string, name: string): string {
    return this.logs.get(logKey(root, name)) ?? "";
  }

  async setAutoVerify(root: string, enabled: boolean): Promise<void> {
    const file = await realpath(path.join(root, LAUNCH_CONFIG_FILE));
    if (!await staysIn(root, file)) throw new Error(`${LAUNCH_CONFIG_FILE} is a link to a file outside the project. Change "autoVerify" there: ${file}`);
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
    if (!await staysIn(root, path.dirname(file))) throw new Error(`${path.dirname(LAUNCH_CONFIG_FILE)} is a link to a folder outside the project, so nothing was written there.`);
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

  private describe(root: string, server: DevServerConfig, autoVerify: boolean): BrowserDevServer {
    const run = this.projects.get(root)?.get(server.name);
    const command = devServerCommandLine(run && isUp(run) ? run.server : server, root);
    return {
      name: server.name,
      url: run?.url ?? server.url ?? localUrl(server.port),
      ...(command ? { command } : {}),
      status: run?.status ?? "stopped",
      ...(run?.error ? { error: run.error } : {}),
      autoVerify
    };
  }

  private async launch(root: string, run: ServerRun): Promise<StartedServer> {
    const { server } = run;
    if (!await staysIn(root, server.command!.cwd)) throw new Error(`"cwd" of "${server.name}" leads outside the project.`);
    const busy = await portAnswers(server.port);
    const packageJson = busy ? await readFile(path.join(server.command!.cwd, "package.json"), "utf8").catch(() => undefined) : undefined;
    if (busy && !mayMovePort(server, packageJson)) {
      throw new Error(`Port ${server.port} is already in use, so "${server.name}" was not started. Stop what uses it, or let the server take another one: "autoPort": true in its entry in ${LAUNCH_CONFIG_FILE}, when it reads its port from PORT.`);
    }
    const port = busy ? await freePort() : server.port;
    await ensureLoginShellEnvPrimed();
    if (run.stopping) {
      this.forget(root, run);
      return { url: run.url, ready: Promise.resolve(false) };
    }
    // As it was approved, unless its port is taken.
    const { file, args, cwd, env } = (busy ? onPort(server, port) : server).command!;
    const child = spawnCommand(file, args, {
      cwd,
      env: commandEnvironment({ ...env, PORT: String(port) }),
      // Its own group, so stopping it also stops what it started.
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    run.child = child;
    run.url = addressOn(server, port);
    const key = logKey(root, server.name);
    this.logs.set(key, "");
    const append = (chunk: string): void => {
      this.logs.set(key, `${this.logs.get(key) ?? ""}${plainOutput(chunk)}`.slice(-LOG_MAX_CHARS));
    };
    child.stdout?.setEncoding("utf8").on("data", append);
    child.stderr?.setEncoding("utf8").on("data", append);
    run.exited = new Promise((resolve) => {
      let told = false;
      const ended = (reason: string): void => {
        if (told) return;
        told = true;
        // What the command left running would hold its port with nobody to stop it.
        void endFully(child).then(() => {
          if (run.stopping) this.forget(root, run);
          else {
            Object.assign(run, { status: "failed", error: reason });
            this.onChanged(root);
          }
          resolve();
        });
      };
      child.once("error", (error) => ended(`Could not start: ${error.message}`));
      child.once("exit", (code, signal) => ended(`Stopped by itself (${signal ?? `exit code ${code}`}).`));
    });
    this.onChanged(root);
    return { url: run.url, ready: this.waitUntilReady(root, run, port) };
  }

  /** The server is not there any more: its entry is a stopped one. */
  private forget(root: string, run: ServerRun): void {
    const servers = this.projects.get(root);
    if (servers?.get(run.server.name) === run) servers.delete(run.server.name);
    this.onChanged(root);
  }

  private async waitUntilReady(root: string, run: ServerRun, port: number): Promise<boolean> {
    const { child } = run;
    const alive = (): boolean => !run.stopping && child?.exitCode === null && child.signalCode === null;
    while (run.status === "starting" && alive()) {
      if (await portAnswers(port)) {
        // It may have ended while the port was asked.
        if (!alive()) break;
        run.status = "running";
        this.onChanged(root);
        return true;
      }
      await delay(READY_POLL_MS, undefined, { ref: false });
    }
    // Why it ended is known then.
    await run.exited;
    return false;
  }
}

function isUp(run: ServerRun): boolean {
  return run.status !== "failed" && !run.stopping;
}

function logKey(root: string, name: string): string {
  return `${root}\n${name}`;
}

function localUrl(port: number): string {
  return `http://localhost:${port}/`;
}

/** The entry's own address, with the port it got. */
function addressOn(server: DevServerConfig, port: number): string {
  if (!server.url) return localUrl(port);
  const url = new URL(server.url);
  if (isLocalHost(url.hostname)) url.port = String(port);
  return url.href;
}
