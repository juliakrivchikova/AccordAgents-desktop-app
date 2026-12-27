import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import type { HostedHostStatus, HostedPrepareSnapshot, HostedPrepareStep, HostedPrepareStepId } from "../../../shared/types";
import type { CommandResult } from "../command";
import { HOSTED_NETWORK_LABEL, HOSTED_SERVICE_LABEL, LIMA_ARCHIVE_SHA256, LIMA_ARCHIVE_URL, LIMA_VERSION, type HostedLayout } from "./hostLayout";
import { hostedCommandScript, hostedNetworkRules, hostedPrepareScript, hostedQaPrepareScript } from "./hostScripts";
import { supportsLimaVz } from "./thisMachine";

/**
 * Preparing this Mac once, before its first machine (mockup A2): the Mac is
 * checked, Lima is downloaded and checked, then one script as root (macOS
 * asks the admin's password once) puts in the service account, the
 * background service and the network rule.
 */
export interface HostedPrepareDeps {
  layout: HostedLayout;
  run: (command: string, args: string[], options?: { input?: string; timeoutMs?: number }) => Promise<CommandResult>;
  publish: (snapshot: HostedPrepareSnapshot) => void;
  /** The account this app runs as: the one allowed to manage the machines. */
  user: () => string;
  fetchImpl?: typeof fetch;
}

const STEP_IDS: HostedPrepareStepId[] = ["check", "virtualization", "service", "network"];

export class HostedPreparation {
  private current: HostedPrepareSnapshot | undefined;
  private running: Promise<void> | undefined;

  constructor(private readonly deps: HostedPrepareDeps) {}

  snapshot(): HostedPrepareSnapshot | undefined {
    return this.current;
  }

  /** The preparation that runs, or a new one. */
  start(): HostedPrepareSnapshot {
    if (this.running && this.current) return this.current;
    this.current = {
      operationId: randomUUID(), phase: "running", message: "Preparing this Mac.",
      steps: STEP_IDS.map((id) => ({ id, state: "pending" }))
    };
    this.running = this.prepare().finally(() => { this.running = undefined; });
    this.emit();
    return this.current;
  }

  /** What is in place: the command, Lima, and (outside a test copy) the
   *  rule that lets this account run the command, the service and the
   *  network rule. */
  async status(): Promise<HostedHostStatus> {
    const { layout } = this.deps;
    const missing: string[] = [];
    const command = await readFile(layout.command, "utf8").catch(() => undefined);
    if (command === undefined) missing.push("the machines' command");
    else if (command !== hostedCommandScript()) missing.push("a newer machines' command");
    if (!(await exists(path.join(layout.limaRoot, LIMA_VERSION, "bin", "limactl")))) missing.push(`Lima ${LIMA_VERSION}`);
    const installed = command !== undefined && await exists(path.join(layout.limaRoot, "current", "bin", "limactl"));
    if (!layout.qa) {
      if (!(await exists(`/Library/LaunchDaemons/${HOSTED_SERVICE_LABEL}.plist`))) missing.push("the background service");
      const rules = await readFile(path.join(layout.root, "network.pf"), "utf8").catch(() => undefined);
      if (!(await exists(`/Library/LaunchDaemons/${HOSTED_NETWORK_LABEL}.plist`)) || rules === undefined) missing.push("the network rule");
      // One an earlier version wrote may hang a new machine's setup (its
      // answers on lo0 were blocked, 2026-12-21): prepared again, it is
      // written as this version has it.
      else if (rules !== hostedNetworkRules()) missing.push("a newer network rule");
      if (command !== undefined) {
        const allowed = await this.deps.run("/usr/bin/sudo", ["-n", "-u", layout.account, layout.command, "version"], { timeoutMs: 15_000 })
          .then((result) => result.exitCode === 0, () => false);
        // A Mac another account prepared stays theirs however old its parts
        // (closing review, 2026-12-21): only what is missing outright says
        // this account may be the one to prepare it.
        const otherAccount = missing.every((item) => item.startsWith("a newer "));
        if (!allowed) return { prepared: false, otherAccount, missing: otherAccount ? [...missing, "this account's right to manage the machines"] : missing, installed: false };
      }
    }
    return { prepared: missing.length === 0, missing, installed };
  }

  private async prepare(): Promise<void> {
    let step: HostedPrepareStepId = "check";
    const work = await mkdtemp(path.join(os.tmpdir(), "accordagents-prepare-"));
    try {
      this.setStep("check", "current");
      this.setStep("check", "done", await this.checkMac());
      step = "virtualization";
      this.setStep(step, "current", `Downloading Lima ${LIMA_VERSION}.`);
      const archive = path.join(work, `lima-${LIMA_VERSION}.tar.gz`);
      await this.download(archive);
      this.setStep(step, "current", `Lima ${LIMA_VERSION}: checked.`);
      const script = path.join(work, "prepare.sh");
      const { layout } = this.deps;
      const text = layout.qa ? hostedQaPrepareScript(layout.root) : hostedPrepareScript(layout.root);
      await writeFile(script, text, { mode: 0o600 });
      if (!layout.qa) this.setStep(step, "current", "macOS asks for an administrator's password once.");
      const result = layout.qa
        ? await this.deps.run("/bin/bash", [script, this.deps.user(), archive], { timeoutMs: 10 * 60_000 })
        : await this.deps.run("/usr/bin/osascript", [
          "-e", "on run argv",
          "-e", "do shell script \"/bin/bash -c \" & quoted form of item 1 of argv & \" accordagents \" & quoted form of item 2 of argv & \" \" & " +
            "quoted form of item 3 of argv & \" \" & quoted form of item 4 of argv with prompt \"AccordAgents prepares this Mac for virtual machines.\" with administrator privileges",
          "-e", "end run",
          rootRunner(createHash("sha256").update(text).digest("hex")), script, this.deps.user(), archive
        ], { timeoutMs: 15 * 60_000 });
      const reached = [...result.stdout.matchAll(/^accordagents-step: (\S+)/gm)].map((match) => match[1]);
      for (const id of ["virtualization", "service", "network"] as const) {
        if (reached.includes(id)) { step = id; }
      }
      if (result.exitCode !== 0 || !reached.includes("done")) {
        throw new Error(prepareFailure(result));
      }
      this.setStep("virtualization", "done", `Lima ${LIMA_VERSION}.`);
      this.setStep("service", "done", "So the machines run with AccordAgents closed and start with the Mac.");
      this.setStep("network", "done", layout.qa ? "Not on a test copy." : "Machines on this Mac reach only the internet.");
      this.finish("done", "This Mac is ready for machines.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStep(step, "failed", message);
      this.finish("error", message);
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Apple silicon and a macOS Lima runs on, and what the admin should
   *  know: sleep pauses the machines; with FileVault they start once
   *  someone logs in after a restart. */
  private async checkMac(): Promise<string> {
    if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Virtual machines need a Mac with Apple silicon.");
    if (!supportsLimaVz(os.release())) throw new Error("Virtual machines need macOS 13.5 or later.");
    const version = (await this.deps.run("/usr/bin/sw_vers", ["-productVersion"], { timeoutMs: 5_000 }).catch(() => undefined))?.stdout.trim() || "";
    const sleep = await this.deps.run("/usr/bin/pmset", ["-g"], { timeoutMs: 5_000 }).then((result) => /^\s*sleep\s+(\d+)/m.exec(result.stdout)?.[1], () => undefined);
    const vault = await this.deps.run("/usr/bin/fdesetup", ["status"], { timeoutMs: 5_000 }).then((result) => /FileVault is On/.test(result.stdout), () => false);
    const parts = ["Apple silicon", `macOS ${version || os.release()}`, sleep === "0" ? "sleep is off" : "sleep is on: the machines pause while this Mac sleeps"];
    return `${parts.join(" · ")}.${vault ? " FileVault is on: after a restart, log in once and the machines start." : ""}`;
  }

  /** Lima's archive, by its pinned SHA-256; the root script checks it again. */
  private async download(file: string): Promise<void> {
    const response = await (this.deps.fetchImpl ?? fetch)(LIMA_ARCHIVE_URL, { signal: AbortSignal.timeout(10 * 60_000) })
      .catch(() => { throw new Error("Lima could not be downloaded. Check this Mac's internet connection and try again."); });
    if (!response.ok || !response.body) throw new Error(`Lima could not be downloaded (${response.status}). Try again.`);
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), createWriteStream(file, { mode: 0o600 }));
    const digest = createHash("sha256").update(await readFile(file)).digest("hex");
    if (digest !== LIMA_ARCHIVE_SHA256) throw new Error("The Lima download does not match its checksum. Try again.");
  }

  private setStep(id: HostedPrepareStepId, state: HostedPrepareStep["state"], detail?: string): void {
    if (!this.current) return;
    this.current = {
      ...this.current,
      steps: this.current.steps.map((step) => step.id !== id ? step : {
        id, state, ...(detail ? { detail } : {}),
        ...(state === "current" ? { startedAt: step.startedAt ?? new Date().toISOString() } : {})
      })
    };
    this.emit();
  }

  private finish(phase: "done" | "error", message: string): void {
    if (!this.current) return;
    this.current = { ...this.current, phase, message };
    this.emit();
  }

  private emit(): void {
    if (this.current) this.deps.publish(this.current);
  }
}

/** What the root script said when it stopped; macOS's own words when the
 *  admin cancelled its password prompt. */
export function prepareFailure(result: CommandResult): string {
  const said = result.stderr.trim();
  if (/User canceled|-128/.test(said)) return "The administrator's password was not given. Try again when ready.";
  const last = said.split("\n").map((line) => line.replace(/^\d+:\d+: execution error: /, "").replace(/ \(\d+\)$/, "").trim()).filter(Boolean).pop();
  return last || `Preparing this Mac stopped (${result.exitCode ?? "timed out"}).`;
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(() => true, () => false);
}

/**
 * What runs as root: the script and the archive are first copied out of this
 * account's temporary folder into one only root can write, and the script is
 * run only when it is the one this app wrote (its hash is in this command,
 * which no file holds). The archive's own checksum is checked on the copy.
 */
export function rootRunner(scriptSha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(scriptSha256)) throw new Error("Not a SHA-256.");
  return [
    "set -u",
    "d=$(/usr/bin/mktemp -d /private/var/tmp/accordagents-prepare.XXXXXX) || exit 1",
    "trap '/bin/rm -rf \"$d\"' EXIT",
    "/bin/cp \"$1\" \"$d/prepare.sh\" && /bin/cp \"$3\" \"$d/lima.tar.gz\" || exit 1",
    `[ "$(/usr/bin/shasum -a 256 "$d/prepare.sh" | /usr/bin/cut -d' ' -f1)" = ${scriptSha256} ] || { echo "The preparation changed before it ran. Try again." >&2; exit 1; }`,
    "/bin/bash \"$d/prepare.sh\" \"$2\" \"$d/lima.tar.gz\""
  ].join("\n");
}
