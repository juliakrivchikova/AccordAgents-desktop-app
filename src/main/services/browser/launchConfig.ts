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
  /** Take a free port when `port` is busy. Unset: say that it is busy. */
  autoPort?: boolean;
  /** Set only when the file gives an address of its own. */
  url?: string;
}

export interface LaunchConfig {
  servers: DevServerConfig[];
  autoVerify: boolean;
}

/** JSON as editors keep it in this file: with comments and trailing commas. */
function parseJsonWithComments(text: string): unknown {
  const tokens = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|,(?=(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[}\]])/g;
  return JSON.parse(text.replace(tokens, (token) => token.startsWith("\"") ? token : ""));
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
  if (value === undefined) return DEFAULT_PORT;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new Error(`"port" must be a number from 1 to 65535.`);
  return number;
}

/** A local address must be the bare origin of the entry's own port: a page
 *  of it is opened once the server is up. */
function serverUrl(value: unknown, givenPort: number | undefined): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`"url" is not an address: ${raw}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`"url" must start with http:// or https://.`);
  if (isLocalHost(url.hostname)) {
    const urlPort = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    if (url.pathname !== "/" || url.search || url.hash) throw new Error(`"url" of a local server must have no path: ${url.origin}`);
    if (givenPort !== undefined && urlPort !== givenPort) throw new Error(`"url" and "port" name different ports (${urlPort} and ${givenPort}).`);
  }
  return url.href;
}

function serverConfig(value: unknown, root: string): DevServerConfig {
  const entry = asRecord(value);
  const name = text(entry?.name);
  if (!entry || !name) throw new Error("A configuration has no name.");
  try {
    const inRoot = (item: string): string => item.split(WORKSPACE_VARIABLE).join(root);
    const url = serverUrl(entry.url, entry.port === undefined ? undefined : port(entry.port));
    const program = text(entry.program);
    const file = text(entry.runtimeExecutable) ?? (program ? "node" : undefined);
    if (!file && !url) throw new Error(`"runtimeExecutable" or "url" is required.`);
    const cwd = path.resolve(root, inRoot(text(entry.cwd) ?? "."));
    if (cwd !== root && !isPathInside(root, cwd)) throw new Error(`"cwd" is outside the project.`);
    const env = Object.fromEntries(Object.entries(environment(entry.env)).map(([key, item]) => [key, inRoot(item)]));
    return {
      name,
      port: url && entry.port === undefined ? Number(new URL(url).port) || port(undefined) : port(entry.port),
      ...(file ? {
        command: {
          file: inRoot(file),
          args: [...strings(entry.runtimeArgs, "runtimeArgs"), ...(program ? [program] : []), ...strings(entry.args, "args")].map(inRoot),
          cwd,
          env
        }
      } : {}),
      ...(typeof entry.autoPort === "boolean" ? { autoPort: entry.autoPort } : {}),
      ...(url ? { url } : {})
    };
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`);
  }
}

/** Reads the file's text; throws what is wrong with it, in words for the User. */
export function parseLaunchConfig(source: string, root: string): LaunchConfig {
  let parsed: unknown;
  try {
    parsed = parseJsonWithComments(source);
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

/** The file's text with `autoVerify` changed, the rest of it (comments
 *  included) as it was. */
export function withAutoVerify(source: string, enabled: boolean): string {
  const existing = /("autoVerify"\s*:\s*)(?:true|false)/;
  return existing.test(source)
    ? source.replace(existing, `$1${enabled}`)
    : source.replace("{", `{\n  "autoVerify": ${enabled},`);
}

function shellWord(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : shellQuotePosix(text);
}

/** What the entry runs, as typed in a terminal, with the variables it sets:
 *  they can change what the command does (`NODE_OPTIONS`, `PATH`). */
export function devServerCommandLine(server: DevServerConfig): string | undefined {
  if (!server.command) return undefined;
  const { file, args, env } = server.command;
  return [...Object.entries(env).map(([name, value]) => `${name}=${shellWord(value)}`), ...[file, ...args].map(shellWord)].join(" ");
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
  const scripts = asRecord(asRecord(JSON.parse(packageJson))?.scripts) ?? {};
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
