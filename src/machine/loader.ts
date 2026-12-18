import { spawn } from "node:child_process";
import { MACHINE_ROOT_HELPER_PATH, machineRootHelperScript, machineRootHelperSudoers } from "../main/services/machineRootHelper";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import {
  HUB_MACHINE_JOIN_PATH, HUB_MACHINE_RUNTIME_PATH, isMachineJoinPackage, MACHINE_JOIN_REFUSED_EXIT_CODE, parseMachineJoinStart,
  type HubMachineJoinCheckResponse,
  type MachineRuntimeOffer
} from "../shared/machineJoin";
import { openChannelPayload } from "../main/services/machineChannelSealing";
import { machineJoinKeys } from "../main/services/machineJoinCrypto";
import { readMachineBundle, releaseName } from "../main/services/machineInstaller/machineBundle";
import {
  DEFAULT_MACHINE_SERVICE_NAME, machineActivateReleaseScript, machineInstallLayout, machineServiceUnit, type MachineInstallLayout
} from "../main/services/machineInstallScripts";
import {
  MACHINE_ENV_TAG_PREFIX, machineEnvKey, machineEnvLine, readMachineEnvLine, readMachineEnvTags, type MachineEnvRequest
} from "../main/services/machineEnvTags";
import { awsInstanceTags } from "./instanceTags";

/**
 * The machine loader (agreement «единый механизм обслуживания машин через
 * сервер», 2.2), run as root once the bootstrap put Node and the system
 * packages on the machine: it downloads the machine program from its owner's
 * server, checks it against the hash its owner sealed in the Server link's
 * package (the server cannot swap it), installs it for the machine's user,
 * runs `--join` (which waits until the owner's computer accepts the machine)
 * and starts the service. The link comes on stdin, never in argv or a log.
 * Run again after a failure, it goes on from what is already there.
 */

interface LoaderOptions {
  user: string;
  name: string;
  /** Set up the environments the instance's tags ask for (AWS). */
  fromTags: boolean;
  /** Set up this one kept environment (AWS). */
  environment?: string;
}

const say = (line: string): void => { process.stdout.write(`accordagents: ${line}\n`); };

function parseArgs(argv: string[]): LoaderOptions {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const user = value("--user") ?? "ubuntu";
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) throw new Error(`Not a user name: ${user}`);
  const environment = value("--environment");
  if (environment !== undefined && !/^[0-9a-f]{24}$/.test(environment)) throw new Error(`Not an environment: ${environment}`);
  return { user, name: (value("--name") ?? hostname()).slice(0, 100), fromTags: argv.includes("--from-tags"), ...(environment ? { environment } : {}) };
}

async function readLink(): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 4096) throw new Error("A Server link is a short address; what was given is too long.");
    chunks.push(buffer);
    if (buffer.includes(0x0a)) break;
  }
  process.stdin.pause();
  return Buffer.concat(chunks).toString("utf8").split("\n")[0]!.trim();
}

async function post(url: string, body: unknown): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000)
      });
      if (response.ok) return response;
      const detail = await response.json().catch(() => ({})) as { error?: string };
      if (response.status < 500 && response.status !== 429) throw new Refused(detail.error || `The server answered ${response.status}.`);
      throw new Error(detail.error || `The server answered ${response.status}.`);
    } catch (error) {
      if (error instanceof Refused || attempt >= 20) throw error;
      say(`Waiting for the server: ${error instanceof Error ? error.message : String(error)}`);
      await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 5_000 * attempt)));
    }
  }
}

class Refused extends Error {}

/** A command that ended with an exit code other than 0. */
class CommandFailed extends Error {
  constructor(message: string, readonly code: number | null) { super(message); }
}

/** The program the link's sealed package names, as the server holds it. */
async function runtimeOffer(hubUrl: string, token: string, sealKey: string): Promise<MachineRuntimeOffer> {
  const checked = await (await post(`${hubUrl}${HUB_MACHINE_JOIN_PATH}`, { token })).json() as HubMachineJoinCheckResponse;
  let opened: unknown;
  try { opened = await openChannelPayload(checked.sealedPackage, sealKey); } catch { opened = undefined; }
  if (!isMachineJoinPackage(opened) || opened.inviteId !== checked.invite?.inviteId) {
    throw new Refused("This Server link does not match what its server holds. Ask for a new one.");
  }
  if (!opened.runtime) throw new Refused("This Server link names no machine program. Its owner updates AccordAgents, then sends a new link.");
  return opened.runtime;
}

async function run(command: string, args: string[], options: { user?: string; cwd?: string; input?: string; lines?: (line: string) => void } = {}): Promise<void> {
  const [file, argv] = options.user ? ["runuser", ["-u", options.user, "--", command, ...args]] : [command, args];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, argv, { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let tail = "";
    const read = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      tail = `${tail}${text}`.slice(-2_000);
      if (options.lines) for (const line of text.split("\n")) if (line.trim()) options.lines(line.trim());
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new CommandFailed(`${command} ${args[0] ?? ""} failed (${code}): ${tail.trim().slice(-600)}`, code)));
    writeAll(child.stdin, options.input ?? "");
  });
}

/** Where the program comes from and what it must be: a link's sealed
 *  package names it, and an AWS instance's start-up data, which its owner
 *  wrote, does. */
async function programSource(start: NonNullable<ReturnType<typeof parseMachineJoinStart>>): Promise<{ hubUrl: string; token: string; offer: MachineRuntimeOffer }> {
  if (start.kind === "aws") return { hubUrl: start.params.package.hubUrl, token: start.params.token, offer: start.params.package.runtime! };
  const keys = machineJoinKeys(start.secret);
  return { hubUrl: start.hubUrl, token: keys.token, offer: await runtimeOffer(start.hubUrl, keys.token, keys.sealKey) };
}

/** The release in place, checked: downloaded only when it is not there yet. */
async function installRelease(releasesDir: string, offer: MachineRuntimeOffer, hubUrl: string, token: string, user: string): Promise<string> {
  const release = path.join(releasesDir, releaseName(offer));
  const intact = (dir: string): boolean => {
    try { return readMachineBundle(dir).digest === offer.digest; } catch { return false; }
  };
  if (existsSync(release) && intact(release)) return release;
  say(`Downloading AccordAgents machine ${offer.version}.`);
  const bytes = Buffer.from(await (await post(`${hubUrl}${HUB_MACHINE_RUNTIME_PATH}`, { token })).arrayBuffer());
  if (bytes.length !== offer.archive.byteLength || `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== offer.archive.blobHash) {
    throw new Error("The machine program from the server does not match what its owner named. Run this again; if it keeps failing, ask for a new link.");
  }
  const partial = path.join(releasesDir, `.${releaseName(offer)}.partial`);
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true, mode: 0o755 });
  await extract(bytes, partial);
  if (!intact(partial)) throw new Error("The machine program did not unpack as its owner built it.");
  await run("chown", ["-R", `${user}:${user}`, partial]);
  await rm(release, { recursive: true, force: true });
  await rename(partial, release);
  return release;
}

async function extract(archive: Buffer, dir: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("tar", ["-xzf", "-", "-C", dir, "--no-same-owner"], { stdio: ["pipe", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => { errors += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`The machine program could not be unpacked: ${errors.trim().slice(-400)}`)));
    writeAll(child.stdin, archive);
  });
}

/** Gives a child its input. A child that exits without reading all of it
 *  closes the pipe (EPIPE), which says nothing more than its exit code does;
 *  unheard, that error ended the whole loader at random (AWS QA 2026-12-18). */
function writeAll(stdin: NodeJS.WritableStream, input: string | Buffer): void {
  stdin.on("error", () => undefined);
  stdin.end(input);
}

/** Where an AWS instance keeps which invite each of its environments was set
 *  up from, so a tag it already took is not taken again. */
const ENVIRONMENTS_DIR = "/var/lib/accordagents/envs";

type JoinStart = NonNullable<ReturnType<typeof parseMachineJoinStart>>;

/**
 * Where a machine lives. A VM from a Server link has one, the machine's own.
 * Every environment on an AWS instance has its own, named by the computer it
 * belongs to, with its own home for the CLIs' sign-ins and memory (the User:
 * two laptops share one instance, docs/parity-requirements.md), so a computer
 * that adds its environment again finds it where it left it.
 */
function machineLayout(home: string, start: JoinStart): { layout: MachineInstallLayout; profileHome?: string; key?: string } {
  if (start.kind !== "aws") {
    return { layout: machineInstallLayout({
      installRoot: `${home}/accordagents-machine`, userDataDir: `${home}/.accordagents/machine`,
      serviceName: DEFAULT_MACHINE_SERVICE_NAME, serviceScope: "system"
    }) };
  }
  const key = machineEnvKey(start.params.package.ownerDeviceId);
  const layout = machineInstallLayout({
    installRoot: `${home}/accordagents-env-${key}`, userDataDir: `${home}/.accordagents/env-${key}`,
    serviceName: `accordagents-env-${key}`, serviceScope: "system"
  });
  return { layout, profileHome: `${layout.installRoot}/home`, key };
}

/** Sets up one machine from what it was given, up to its running service. */
async function setUp(options: LoaderOptions, start: JoinStart, linkText: string): Promise<void> {
  const home = `/home/${options.user}`;
  if (!existsSync(home)) {
    say(`Adding the user ${options.user}.`);
    await run("useradd", ["--create-home", "--shell", "/bin/bash", options.user]);
    await writeFile(`/etc/sudoers.d/90-accordagents-${options.user}`, `${options.user} ALL=(ALL) NOPASSWD:ALL\n`, { mode: 0o440 });
  }
  // The only root this machine's maintenance uses (machineRootHelper.ts).
  await mkdir(path.dirname(MACHINE_ROOT_HELPER_PATH), { recursive: true, mode: 0o755 });
  await writeFile(`${MACHINE_ROOT_HELPER_PATH}.new`, machineRootHelperScript(), { mode: 0o755 });
  await rename(`${MACHINE_ROOT_HELPER_PATH}.new`, MACHINE_ROOT_HELPER_PATH);
  await writeFile(`/etc/sudoers.d/91-accordagents-helper-${options.user}`, machineRootHelperSudoers(options.user), { mode: 0o440 });
  const { layout, profileHome, key } = machineLayout(home, start);
  await run("install", ["-d", "-o", options.user, "-g", options.user, "-m", "700", layout.installRoot, layout.releasesDir,
    path.dirname(layout.userDataDir), layout.userDataDir, ...(profileHome ? [profileHome] : [])]);
  const { hubUrl, token, offer } = await programSource(start);
  const release = await installRelease(layout.releasesDir, offer, hubUrl, token, options.user);
  say("Installing its packages.");
  await run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], { user: options.user, cwd: release });
  // As the desktop activates a release, with its record of what is
  // installed, so a later upgrade from Settings sees this one.
  await run("bash", ["-s"], {
    user: options.user, cwd: home,
    input: machineActivateReleaseScript(layout, path.basename(release), {
      version: offer.version, digest: offer.digest, installedAt: new Date().toISOString()
    })
  });
  say("Joining its owner's server.");
  const inviteId = start.kind === "aws" ? start.params.package.inviteId : undefined;
  await run(process.execPath, [`${layout.currentLink}/accordagents-machine.cjs`, "--join", "--user-data", layout.userDataDir,
    "--enrollment", layout.enrollmentPath, "--name", options.name], {
    user: options.user, cwd: home, input: `${linkText}\n`, lines: (line) => { if (!line.startsWith("{")) say(line); }
  }).catch(async (error: unknown) => {
    // Refused for good: what it said is already above, and setup stops.
    if (!(error instanceof CommandFailed && error.code === MACHINE_JOIN_REFUSED_EXIT_CODE)) throw error;
    if (key && inviteId) await noteEnvironment(key, inviteId, "refused");
    throw new Refused("This machine was not accepted.");
  });
  say("Starting the machine.");
  await writeFile(`/etc/systemd/system/${layout.serviceName}.service`, machineServiceUnit({
    layout, machineName: options.name, home, user: options.user, nodePath: process.execPath, ...(profileHome ? { profileHome } : {})
  }), { mode: 0o644 });
  await run("systemctl", ["daemon-reload"]);
  await run("systemctl", ["enable", `${layout.serviceName}.service`]);
  // Joined again (its computer added it once more): the running one takes
  // its new enrollment.
  await run("systemctl", ["restart", `${layout.serviceName}.service`]);
  if (key && inviteId) await noteEnvironment(key, inviteId, "joined");
  say("Ready.");
}

async function noteEnvironment(key: string, inviteId: string, state: "joined" | "refused"): Promise<void> {
  await mkdir(ENVIRONMENTS_DIR, { recursive: true, mode: 0o700 });
  await writeFile(`${ENVIRONMENTS_DIR}/${key}.json.new`, JSON.stringify({ inviteId, state, at: new Date().toISOString() }), { mode: 0o600 });
  await rename(`${ENVIRONMENTS_DIR}/${key}.json.new`, `${ENVIRONMENTS_DIR}/${key}.json`);
  await rm(`${ENVIRONMENTS_DIR}/${key}.line`, { force: true });
}

/** The invite an environment was last set up from (or refused for). */
async function environmentInvite(key: string): Promise<string | undefined> {
  try {
    const noted = JSON.parse(await readFile(`${ENVIRONMENTS_DIR}/${key}.json`, "utf8")) as { inviteId?: unknown };
    return typeof noted.inviteId === "string" ? noted.inviteId : undefined;
  } catch {
    return undefined;
  }
}

/** The line an environment waits to be set up from: kept here, where only
 *  root reads, until it is set up or refused. */
async function keptEnvironment(key: string): Promise<MachineEnvRequest | undefined> {
  const text = await readFile(`${ENVIRONMENTS_DIR}/${key}.line`, "utf8").catch(() => undefined);
  return text === undefined ? undefined : readMachineEnvLine(text, key);
}

/**
 * `--from-tags`, every minute: another computer's environment from the
 * instance's tags (machineEnvTags.ts). Each new line is kept first, so a
 * setup cut short (a reboot) goes on after its computer took the tags off;
 * then each one still waiting is set up in a unit of its own, so a computer
 * that does not answer holds up no other. A unit that failed is started
 * again on the next run; one refused is not, until its computer writes a
 * new invite.
 */
async function setUpFromTags(options: LoaderOptions): Promise<void> {
  await mkdir(ENVIRONMENTS_DIR, { recursive: true, mode: 0o700 });
  for (const [key, request] of readMachineEnvTags(await awsInstanceTags(MACHINE_ENV_TAG_PREFIX))) {
    const inviteId = request.params.package.inviteId;
    if (await environmentInvite(key) === inviteId || (await keptEnvironment(key))?.params.package.inviteId === inviteId) continue;
    await writeFile(`${ENVIRONMENTS_DIR}/${key}.line.new`, machineEnvLine(request), { mode: 0o600 });
    await rename(`${ENVIRONMENTS_DIR}/${key}.line.new`, `${ENVIRONMENTS_DIR}/${key}.line`);
  }
  for (const file of await readdir(ENVIRONMENTS_DIR)) {
    const key = /^([0-9a-f]{24})\.line$/.exec(file)?.[1];
    if (!key) continue;
    // Already running: systemd refuses a second unit of that name.
    await run("systemd-run", ["--unit", `accordagents-env-setup-${key}`, "--collect", "--quiet", "--",
      process.execPath, process.argv[1]!, "--user", options.user, "--environment", key]).catch(() => undefined);
  }
}

/** `--environment <key>`: sets up one kept environment, as its own unit. */
async function setUpKeptEnvironment(options: LoaderOptions, key: string): Promise<void> {
  const request = await keptEnvironment(key);
  if (!request) return;
  const inviteId = request.params.package.inviteId;
  if (await environmentInvite(key) === inviteId) return noteEnvironment(key, inviteId, "joined");
  say(`Setting up the environment of ${request.params.package.ownerName}.`);
  await setUp({ ...options, name: request.name }, { kind: "aws", params: request.params }, JSON.stringify(request.params)).catch(async (error: unknown) => {
    if (error instanceof Refused) await noteEnvironment(key, inviteId, "refused");
    throw error;
  });
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (process.getuid?.() !== 0) throw new Error("Run the loader as root (sudo): it installs the machine's service.");
  if (options.fromTags) return setUpFromTags(options);
  if (options.environment) return setUpKeptEnvironment(options, options.environment);
  const linkText = await readLink();
  const start = parseMachineJoinStart(linkText);
  if (!start) throw new Refused("Give the Server link on stdin.");
  await setUp(options, start, linkText);
}

main().catch((error: unknown) => {
  say(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof Refused ? MACHINE_JOIN_REFUSED_EXIT_CODE : 1);
});
