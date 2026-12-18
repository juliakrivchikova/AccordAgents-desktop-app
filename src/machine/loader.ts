import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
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
import { DEFAULT_MACHINE_SERVICE_NAME, machineActivateReleaseScript, machineInstallLayout, machineServiceUnit } from "../main/services/machineInstallScripts";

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
}

const say = (line: string): void => { process.stdout.write(`accordagents: ${line}\n`); };

function parseArgs(argv: string[]): LoaderOptions {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const user = value("--user") ?? "ubuntu";
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) throw new Error(`Not a user name: ${user}`);
  return { user, name: (value("--name") ?? hostname()).slice(0, 100) };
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

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (process.getuid?.() !== 0) throw new Error("Run the loader as root (sudo): it installs the machine's service.");
  const linkText = await readLink();
  const start = parseMachineJoinStart(linkText);
  if (!start) throw new Refused("Give the Server link on stdin.");
  const home = `/home/${options.user}`;
  if (!existsSync(home)) {
    say(`Adding the user ${options.user}.`);
    await run("useradd", ["--create-home", "--shell", "/bin/bash", options.user]);
    await writeFile(`/etc/sudoers.d/90-accordagents-${options.user}`, `${options.user} ALL=(ALL) NOPASSWD:ALL\n`, { mode: 0o440 });
  }
  const layout = machineInstallLayout({
    installRoot: `${home}/accordagents-machine`, userDataDir: `${home}/.accordagents/machine`,
    serviceName: DEFAULT_MACHINE_SERVICE_NAME, serviceScope: "system"
  });
  await run("install", ["-d", "-o", options.user, "-g", options.user, "-m", "700", layout.installRoot, layout.releasesDir, path.dirname(layout.userDataDir), layout.userDataDir]);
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
  await run(process.execPath, [`${layout.currentLink}/accordagents-machine.cjs`, "--join", "--user-data", layout.userDataDir,
    "--enrollment", layout.enrollmentPath, "--name", options.name], {
    user: options.user, cwd: home, input: `${linkText}\n`, lines: (line) => { if (!line.startsWith("{")) say(line); }
  }).catch((error: unknown) => {
    // Refused for good: what it said is already above, and setup stops.
    throw error instanceof CommandFailed && error.code === MACHINE_JOIN_REFUSED_EXIT_CODE ? new Refused("This machine was not accepted.") : error;
  });
  say("Starting the machine.");
  await writeFile(`/etc/systemd/system/${layout.serviceName}.service`, machineServiceUnit({
    layout, machineName: options.name, home, user: options.user, nodePath: process.execPath
  }), { mode: 0o644 });
  await run("systemctl", ["daemon-reload"]);
  await run("systemctl", ["enable", "--now", `${layout.serviceName}.service`]);
  say("Ready.");
}

main().catch((error: unknown) => {
  say(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof Refused ? MACHINE_JOIN_REFUSED_EXIT_CODE : 1);
});
