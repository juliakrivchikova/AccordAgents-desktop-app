import path from "node:path";
import { isLocalHost } from "../../../shared/browser";
import { shellQuotePosix } from "../../../shared/shellQuote";
import { asRecord } from "../../../shared/stableJson";
import { isPathInside } from "../repoFile";

/**
 * `.claude/launch.json`: the project's dev servers, in the format Claude
 * Code's own browser pane reads, so one file serves both.
 */
export const LAUNCH_CONFIG_FILE = path.join(".claude", "launch.json");

const DEFAULT_PORT = 3000;
const WORKSPACE_VARIABLE = "${workspaceFolder}";

export interface DevServerConfig {
  name: string;
  /** None: a server someone else runs, only opened here. */
  command?: { file: string; args: string[]; cwd: string; env: Record<string, string> };
  port: number;
  /** A busy `port`: true takes a free one, false says so; unset, see mayMovePort. */
  autoPort?: boolean;
  /** Set only when the file gives an address of its own. */
  url?: string;
}

export interface LaunchConfig {
  servers: DevServerConfig[];
  autoVerify: boolean;
}

/** Where the string that opens at `start` ends, past its closing quote. */
function stringEnd(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length && text[at] !== "\"") at += text[at] === "\\" ? 2 : 1;
  return at + 1;
}

/** JSON as editors keep it in this file (comments, trailing commas) as plain
 *  JSON, with spaces in their place: every other character keeps its own. */
function plainJson(source: string): string {
  const parts: string[] = [];
  const blank = (from: number, to: number): void => { parts.push(source.slice(from, to).replace(/[^\n]/g, " ")); };
  /** The part that is a comma nothing followed yet. */
  let comma = -1;
  let at = 0;
  while (at < source.length) {
    const char = source[at]!;
    const start = at;
    if (char === "/" && source[at + 1] === "/") {
      const end = source.indexOf("\n", at);
      blank(start, at = end < 0 ? source.length : end);
    } else if (char === "/" && source[at + 1] === "*") {
      const end = source.indexOf("*/", at + 2);
      blank(start, at = end < 0 ? source.length : end + 2);
    } else if (/[\s\uFEFF]/.test(char)) {
      blank(start, at += 1);
    } else {
      if (comma >= 0 && (char === "}" || char === "]")) parts[comma] = " ";
      comma = char === "," ? parts.length : -1;
      parts.push(source.slice(start, at = char === "\"" ? stringEnd(source, at) : at + 1));
    }
  }
  return parts.join("");
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function strings(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`"${field}" must be a list.`);
  return value.map((item) => String(item));
}

/** Names a shell takes too: the command shown for approval sets them as one would type it. */
function environment(value: unknown): Record<string, string> {
  const env = asRecord(value) ?? {};
  const wrong = Object.keys(env).find((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  if (wrong !== undefined) throw new Error(`"env" has a name no variable can have: ${JSON.stringify(wrong)}.`);
  return Object.fromEntries(Object.entries(env).map(([name, item]) => [name, String(item)]));
}

function port(value: unknown): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new Error(`"port" must be a number from 1 to 65535.`);
  return number;
}

/** An entry's own address and the port it serves on. A local one must be the
 *  bare origin of that port: a page of it is opened once the server is up. */
function serverAddress(value: unknown, givenPort: number | undefined, namedPort: number | undefined): { url?: string; port: number } {
  const raw = text(value);
  if (!raw) return { port: givenPort ?? namedPort ?? DEFAULT_PORT };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`"url" is not an address: ${raw}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`"url" must start with http:// or https://.`);
  if (url.username || url.password) throw new Error(`"url" must not hold a name or a password.`);
  if (!isLocalHost(url.hostname)) return { url: url.href, port: givenPort ?? namedPort ?? DEFAULT_PORT };
  const urlPort = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (url.pathname !== "/" || url.search || url.hash) throw new Error(`"url" of a local server must have no path: ${url.origin}`);
  if (givenPort !== undefined && urlPort !== givenPort) throw new Error(`"url" and "port" name different ports (${urlPort} and ${givenPort}).`);
  return { url: url.href, port: urlPort };
}

function serverConfig(value: unknown, root: string): DevServerConfig {
  const entry = asRecord(value);
  const name = text(entry?.name);
  if (!entry || !name) throw new Error("A configuration has no name.");
  try {
    const inRoot = (item: string): string => item.split(WORKSPACE_VARIABLE).join(root);
    const program = text(entry.program);
    const args = [...strings(entry.runtimeArgs, "runtimeArgs"), ...(program ? [program, ...strings(entry.args, "args")] : [])].map(inRoot);
    const address = serverAddress(entry.url, entry.port === undefined ? undefined : port(entry.port), namedPort(args));
    const file = text(entry.runtimeExecutable) ?? (program ? "node" : undefined);
    if (!file && !address.url) throw new Error(`"runtimeExecutable" or "url" is required.`);
    const cwd = path.resolve(root, inRoot(text(entry.cwd) ?? "."));
    if (cwd !== root && !isPathInside(root, cwd)) throw new Error(`"cwd" is outside the project.`);
    const env = Object.fromEntries(Object.entries(environment(entry.env)).map(([key, item]) => [key, inRoot(item)]));
    return {
      name,
      ...address,
      ...(file ? {
        command: {
          file: inRoot(file),
          args,
          cwd,
          env
        }
      } : {}),
      ...(typeof entry.autoPort === "boolean" ? { autoPort: entry.autoPort } : {})
    };
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`);
  }
}

/** Reads the file's text; throws what is wrong with it, in words for the User. */
export function parseLaunchConfig(source: string, root: string): LaunchConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plainJson(source));
  } catch (error) {
    throw new Error(`${LAUNCH_CONFIG_FILE} is not valid JSON: ${(error as Error).message}`);
  }
  const config = asRecord(parsed);
  const entries = config?.configurations ?? [];
  if (!config || !Array.isArray(entries)) throw new Error(`${LAUNCH_CONFIG_FILE} has no "configurations" list.`);
  const servers = entries.map((entry) => serverConfig(entry, root));
  const repeated = servers.find((server, index) => servers.findIndex((other) => other.name === server.name) !== index);
  if (repeated) throw new Error(`Two configurations are named "${repeated.name}".`);
  return { servers, autoVerify: config.autoVerify !== false };
}

/** Where the value of the file's own `name` is, not that of something inside it. */
function fieldValue(plain: string, name: string): { from: number; to: number } | undefined {
  const colon = /\s*:\s*/y;
  let depth = 0;
  let from = -1;
  for (let at = 0; at < plain.length;) {
    const char = plain[at]!;
    const end = char === "\"" ? stringEnd(plain, at) : at + 1;
    if (from >= 0 && depth === 1 && (char === "," || char === "}")) return { from, to: from + plain.slice(from, at).trimEnd().length };
    if (from < 0 && depth === 1 && char === "\"" && JSON.parse(plain.slice(at, end)) === name) {
      colon.lastIndex = end;
      if (colon.test(plain)) {
        at = from = colon.lastIndex;
        continue;
      }
    }
    if (char === "{" || char === "[") depth += 1;
    if (char === "}" || char === "]") depth -= 1;
    at = end;
  }
  return undefined;
}

/** The file's text with `autoVerify` changed, the rest of it (comments
 *  included) as it was. */
export function withAutoVerify(source: string, enabled: boolean): string {
  const plain = plainJson(source);
  const config = asRecord(JSON.parse(plain));
  if (!config) throw new Error(`${LAUNCH_CONFIG_FILE} must hold a JSON object.`);
  const empty = Object.keys(config).length === 0;
  const value = fieldValue(plain, "autoVerify");
  if (value) return `${source.slice(0, value.from)}${enabled}${source.slice(value.to)}`;
  const start = plain.indexOf("{") + 1;
  return `${source.slice(0, start)}\n  "autoVerify": ${enabled}${empty ? "\n" : ","}${source.slice(start)}`;
}

function shellWord(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : shellQuotePosix(text);
}

/** What the entry runs, as typed in the project's folder, with the variables it
 *  sets: they can change what the command does (`NODE_OPTIONS`, `PATH`). */
export function devServerCommandLine(server: DevServerConfig, root: string): string | undefined {
  if (!server.command) return undefined;
  const { file, args, env, cwd } = server.command;
  const command = [...Object.entries(env).map(([name, value]) => `${name}=${shellWord(value)}`), ...[file, ...args].map(shellWord)].join(" ");
  const folder = path.relative(root, cwd);
  return folder ? `cd ${shellWord(folder)} && ${command}` : command;
}

/** `--port=3000`; without the port in it, it is the next argument. */
const PORT_FLAG = /^(--port|-p)(?:=(\d+))?$/;

/** The port the arguments name, where the entry itself names none. */
function namedPort(args: readonly string[]): number | undefined {
  const values = args.map((arg, index) => {
    const flag = PORT_FLAG.exec(arg);
    const value = flag && (flag[2] ?? args[index + 1]);
    return value && /^\d+$/.test(value) ? Number(value) : 0;
  });
  return values.find((value) => value > 0 && value <= 65_535);
}

/** The entry on another port: a port its arguments name moves with it. */
export function onPort(server: DevServerConfig, port: number): DevServerConfig {
  if (!server.command) return { ...server, port };
  const args = server.command.args.map((arg, index, all) => {
    const flag = PORT_FLAG.exec(arg);
    if (flag?.[2]) return `${flag[1]}=${port}`;
    const before = PORT_FLAG.exec(all[index - 1] ?? "");
    return before && !before[2] && /^\d+$/.test(arg) ? String(port) : arg;
  });
  return { ...server, port, command: { ...server.command, args } };
}

const PACKAGE_MANAGERS = new Set(["npm", "yarn", "pnpm", "bun"]);

/** Whether a server whose port is busy starts on a free one, as Claude Code
 *  decides it: unless the entry forbids it, or says nothing and starts a
 *  package.json script that names the port itself (or cannot be read). */
export function mayMovePort(server: DevServerConfig, packageJson: string | undefined): boolean {
  if (server.autoPort !== undefined) return server.autoPort;
  const { file = "", args = [] } = server.command ?? {};
  if (!PACKAGE_MANAGERS.has(path.parse(file).name) || args.some((arg) => PORT_FLAG.test(arg))) return true;
  const name = args.find((arg) => arg !== "run" && !arg.startsWith("-"));
  let script: string | undefined;
  try {
    script = packageJson === undefined || name === undefined ? undefined : text(packageScripts(packageJson)[name]);
  } catch {
    // Not JSON: what the script names is not known.
  }
  return script !== undefined && !new RegExp(`\\b${server.port}\\b`).test(script);
}

function packageScripts(packageJson: string): Record<string, unknown> {
  return asRecord(asRecord(JSON.parse(packageJson))?.scripts) ?? {};
}

/** The port each tool serves on when its script names none. */
const TOOL_PORTS: ReadonlyArray<[pattern: RegExp, port: number]> = [
  [/\bastro\b/, 4321],
  [/\b(vite|svelte-kit)\b/, 5173],
  [/\bng\b/, 4200],
  [/\bgatsby\b/, 8000],
  [/\bstorybook\b/, 6006]
];

const SERVER_SCRIPTS = ["dev", "start", "serve"];

/** A first launch.json from the project's package.json: its dev script, run
 *  by the package manager whose lockfile is there. */
export function launchConfigFor(packageJson: string, files: readonly string[]): string {
  const scripts = packageScripts(packageJson);
  const name = SERVER_SCRIPTS.find((script) => text(scripts[script]));
  if (!name) throw new Error(`package.json has no ${SERVER_SCRIPTS.map((script) => `"${script}"`).join(", ")} script to start.`);
  const script = String(scripts[name]);
  const manager = files.includes("pnpm-lock.yaml") ? "pnpm"
    : files.includes("yarn.lock") ? "yarn"
      : files.some((file) => file === "bun.lock" || file === "bun.lockb") ? "bun" : "npm";
  const named = /(?:--port[= ]|-p |\bPORT=)(\d{2,5})\b/.exec(script)?.[1];
  const known = TOOL_PORTS.find(([pattern]) => pattern.test(script))?.[1];
  return `${JSON.stringify({
    version: "0.0.1",
    configurations: [{ name, runtimeExecutable: manager, runtimeArgs: ["run", name], port: Number(named ?? known ?? DEFAULT_PORT) }]
  }, null, 2)}\n`;
}
