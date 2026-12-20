import { randomBytes, randomUUID } from "node:crypto";
import type {
  CreateHostedVmRequest, HostedCreateSnapshot, HostedCreateStep, HostedCreateStepId, HostedLinkCheck, HostedMachinesView,
  HostedSizeLimits, HostedVm, HostedVmState, ResizeHostedVmRequest, ThisMachineInfo
} from "../../../shared/types";
import { CommandError, type CommandResult } from "../command";
import { checkServerLink, serverOwnerName, type CheckedServerLink } from "./hostedLink";
import type { HostedPreparation } from "./hostedPrepare";
import { hostedCapacity, hostedSizeLimits, parseHostedStatus, type HostedVmMeta } from "./hostedStatus";
import { HOSTED_IMAGE, isHostedVmId, type HostedLayout } from "./hostLayout";
import { cleanName, hostedLimaYaml } from "./limaTemplate";

/**
 * The machines on this Mac (Settings → Machines → Hosted): created from a
 * Server link (A3–A4), sized (A7) and deleted (A6), always through the
 * machines' command as their service account. After creation this Mac does
 * not talk to a machine: what it shows comes from Lima and from the lines
 * the machine writes on its console; the link's server confirms the machine
 * joined it.
 */
export interface HostedMachinesDeps {
  layout: HostedLayout;
  run: (command: string, args: string[], options?: { input?: string; timeoutMs?: number }) => Promise<CommandResult>;
  preparation: HostedPreparation;
  loader: () => Promise<string>;
  thisMachine: () => Promise<ThisMachineInfo>;
  diskSpace: () => Promise<{ totalBytes: number; freeBytes: number }>;
  publishCreation: (snapshot: HostedCreateSnapshot) => void;
  publishView: (view: HostedMachinesView) => void;
  checkLink?: (text: string) => Promise<CheckedServerLink>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const GIB = 1024 ** 3;
const STEP_IDS: HostedCreateStepId[] = ["create", "system", "encrypt", "program", "confirm", "connect"];
/** Lima's first start downloads the system image (about 600 MB). */
const START_TIMEOUT_S = 30 * 60;
/** A machine's states that say more than its creation's step. */
const OWN_STATES: ReadonlySet<HostedVmState> = new Set<HostedVmState>([
  "running", "waiting-owner", "waiting-link", "failed", "waiting-start", "waiting-server", "removed", "old-copy", "copy-running", "disk-failed"
]);
/** The machine's own setup: its packages, its program, joining. */
const SETUP_TIMEOUT_MS = 60 * 60_000;
/** Its owner's computer accepts it by itself when it is open; a machine
 *  waits longer for one that is closed, without this window. */
const OWNER_WAIT_MS = 3 * 60_000;
/** How long the window follows its first start waiting for its owner: the
 *  machine waits as long as it takes, the window says so and ends. */
const CONFIRM_WAIT_MS = 30 * 60_000;

interface Creation {
  snapshot: HostedCreateSnapshot;
  /** The Server link, in memory only, until the machine has it. */
  link?: CheckedServerLink;
}

export class HostedMachines {
  private readonly creations = new Map<string, Creation>();
  private readonly busy = new Set<string>();
  /** One creation is admitted at a time: the next sees what it takes. */
  private admitting: Promise<unknown> = Promise.resolve();
  /** The last list read in full: a read that fails keeps the machines on screen. */
  private lastVms: HostedVm[] = [];

  constructor(private readonly deps: HostedMachinesDeps) {}

  private get sleep(): (ms: number) => Promise<void> {
    return this.deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** The machines' command, as their account (or as the tester, on a test
   *  copy). A failure says Lima's own last words. */
  private async command(args: string[], options: { input?: string; timeoutMs?: number } = {}): Promise<string> {
    const { layout } = this.deps;
    const [file, argv] = layout.qa ? [layout.command, args] : ["/usr/bin/sudo", ["-n", "-u", layout.account, layout.command, ...args]];
    const result = await this.deps.run(file, argv, { timeoutMs: options.timeoutMs ?? 120_000, ...(options.input !== undefined ? { input: options.input } : {}) });
    if (result.exitCode !== 0) throw new Error(commandFailure(result));
    return result.stdout;
  }

  async view(): Promise<HostedMachinesView> {
    const [host, info, disk] = await Promise.all([this.deps.preparation.status(), this.deps.thisMachine(), this.deps.diskSpace()]);
    let vms: HostedVm[] = [];
    let error: string | undefined;
    if (host.installed) {
      try {
        vms = this.lastVms = parseHostedStatus(await this.command(["status"], { timeoutMs: 30_000 }));
      } catch (failure) {
        vms = this.lastVms;
        error = failure instanceof Error ? failure.message : String(failure);
      }
    }
    // A machine being created shows its creation's step until Lima lists it.
    for (const { snapshot } of this.creations.values()) {
      if (snapshot.phase !== "running") continue;
      const listed = vms.find((vm) => vm.id === snapshot.vmId);
      const current = snapshot.steps.find((step) => step.state === "current");
      const shown: HostedVm = listed ?? {
        id: snapshot.vmId, name: snapshot.name, ownerName: snapshot.ownerName, system: HOSTED_IMAGE.system,
        memoryBytes: snapshot.memoryGiB * GIB, cpus: snapshot.cpus, diskBytes: snapshot.diskGiB * GIB, state: "creating"
      };
      // What the machine says of itself wins once it says something an
      // admin can act on (ready, waiting for its owner, its link or its
      // server, or its disk cannot be opened).
      const own = listed && OWN_STATES.has(listed.state) ? listed.state : undefined;
      const state = current?.id === "create" || current?.id === "system" ? "creating" : own ?? "setting-up";
      vms = [...vms.filter((vm) => vm.id !== snapshot.vmId), { ...shown, state, ...(current?.detail ? { detail: current.detail } : {}) }];
    }
    const capacity = hostedCapacity({ memoryBytes: info.memoryBytes, cores: info.cores, diskBytes: disk.totalBytes, diskFreeBytes: disk.freeBytes, vms });
    return { host, vms, capacity, ...(error ? { error } : {}) };
  }

  async limits(vmId?: string): Promise<HostedSizeLimits> {
    const view = await this.view();
    const vm = vmId ? view.vms.find((item) => item.id === vmId) : undefined;
    if (vmId && !vm) throw new Error("This machine is not on this Mac any more.");
    return hostedSizeLimits(view.capacity, view.vms, vm);
  }

  async checkLink(text: string): Promise<HostedLinkCheck> {
    try {
      const checked = await (this.deps.checkLink ?? checkServerLink)(text);
      if (checked.state !== "open") return { ok: false, error: "This link was already used. Ask its owner for a new one." };
      return { ok: true, ownerName: serverOwnerName(checked.package), expiresAt: checked.package.expiresAt, hubUrl: checked.hubUrl };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  listCreations(): HostedCreateSnapshot[] {
    return [...this.creations.values()].map((creation) => creation.snapshot);
  }

  /** A new machine from a checked link, within what this Mac has free. */
  async create(request: CreateHostedVmRequest): Promise<HostedCreateSnapshot> {
    const link = await (this.deps.checkLink ?? checkServerLink)(String(request?.link ?? ""));
    if (link.state !== "open") throw new Error("This link was already used. Ask its owner for a new one.");
    const admitted = this.admitting.then(async (): Promise<Creation> => {
      checkSize(request, await this.limits(), "new");
      const vmId = `aa-${randomBytes(10).toString("hex").replace(/[^a-z0-9]/g, "").slice(0, 10).padEnd(10, "0")}`;
      const snapshot: HostedCreateSnapshot = {
        operationId: randomUUID(), vmId, name: cleanName(String(request.name ?? "")), ownerName: serverOwnerName(link.package),
        memoryGiB: request.memoryGiB, cpus: request.cpus, diskGiB: request.diskGiB,
        phase: "running", message: "Creating the machine.", steps: STEP_IDS.map((id) => ({ id, state: "pending" }))
      };
      const creation: Creation = { snapshot, link };
      this.creations.set(snapshot.operationId, creation);
      return creation;
    });
    this.admitting = admitted.catch(() => undefined);
    const creation = await admitted;
    const { snapshot } = creation;
    const { vmId } = snapshot;
    this.busy.add(vmId);
    void this.runCreation(creation).finally(() => {
      this.busy.delete(vmId);
      // The link is of no more use here, whatever happened.
      creation.link = undefined;
      void this.publishView();
    });
    this.emit(creation);
    return snapshot;
  }

  private async runCreation(creation: Creation): Promise<void> {
    const { vmId } = creation.snapshot;
    let step: HostedCreateStepId = "create";
    let created = false;
    let offered = false;
    try {
      this.setStep(creation, "create", "current");
      const spec = { name: creation.snapshot.name, memoryGiB: creation.snapshot.memoryGiB, cpus: creation.snapshot.cpus, diskGiB: creation.snapshot.diskGiB };
      await this.command(["create", vmId], { input: hostedLimaYaml(spec, await this.deps.loader()), timeoutMs: 5 * 60_000 });
      created = true;
      const meta: HostedVmMeta = {
        name: creation.snapshot.name, ownerName: creation.snapshot.ownerName, hubUrl: creation.link!.hubUrl,
        system: HOSTED_IMAGE.system, createdAt: new Date(this.now()).toISOString()
      };
      await this.command(["meta", vmId], { input: JSON.stringify(meta) });
      this.setStep(creation, "create", "done");
      step = "system";
      this.setStep(creation, "system", "current", "The first machine on this Mac downloads Ubuntu (about 600 MB).");
      await this.command(["start", vmId, String(START_TIMEOUT_S)], { timeoutMs: (START_TIMEOUT_S + 60) * 1000 });
      // Up, it installs on its open system what encrypting its disk needs;
      // the disk is encrypted only once it says so.
      this.setStep(creation, "system", "current");
      offered = true;
      await this.giveLink(creation);
      step = await this.followSetup(creation);
      creation.snapshot = { ...creation.snapshot, phase: "done" };
      this.emit(creation);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The step it stopped at, wherever the machine's own setup had got to.
      this.setStep(creation, creation.snapshot.steps.find((item) => item.state === "current")?.id ?? step, "failed", message);
      // Nothing of a machine that never got its link is worth keeping.
      if (created && !offered) await this.command(["delete", vmId], { timeoutMs: 5 * 60_000 }).catch(() => undefined);
      creation.snapshot = { ...creation.snapshot, phase: "error", message };
      this.emit(creation);
    }
  }

  /** The link, from this process's memory to the machine's, on stdin. */
  private async giveLink(creation: Creation): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!creation.link) throw new Error("The link is gone from this computer. Delete the machine and create it again.");
      try {
        await this.command(["link", creation.snapshot.vmId], { input: `${creation.link.link}\n`, timeoutMs: 60_000 });
        return;
      } catch (error) {
        lastError = error;
        await this.sleep(5_000);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("The machine did not take its link.");
  }

  /** The machine's own setup, from its console lines, until it is
   *  connected to its server (or its owner is not there yet to accept it or
   *  to confirm its first start, or its server does not answer: it goes on
   *  by itself then). */
  private async followSetup(creation: Creation): Promise<HostedCreateStepId> {
    const owner = creation.snapshot.ownerName;
    const vmId = creation.snapshot.vmId;
    // The setup's hour leaves out the time it waited for its owner or her server.
    let started = this.now();
    // Moved on by reach() too, so it is not narrowed to its first value.
    let step = "system" as HostedCreateStepId;
    let pendingSince: number | undefined;
    let waitingSince: number | undefined;
    let lastCheck = 0;
    const reach = (next: HostedCreateStepId, detail?: string): void => {
      const from = STEP_IDS.indexOf(step);
      const to = STEP_IDS.indexOf(next);
      // Forward, the steps between are done; back (its start waits again), the later ones are not.
      if (to > from) for (const id of STEP_IDS.slice(from, to)) this.setStep(creation, id, "done");
      else for (const id of STEP_IDS.slice(to + 1, from + 1)) this.setStep(creation, id, "pending");
      step = next;
      this.setStep(creation, next, "current", detail);
    };
    const stopWaiting = (): void => {
      if (waitingSince === undefined) return;
      started += this.now() - waitingSince;
      waitingSince = undefined;
    };
    for (;;) {
      await this.sleep(3_000);
      const output = await this.command(["status"], { timeoutMs: 30_000 });
      const vm = parseHostedStatus(output).find((item) => item.id === vmId);
      if (!vm) throw new Error("The machine is gone from this Mac.");
      if (vm.state === "waiting-link") await this.giveLink(creation);
      if (vm.state === "failed" && vm.detail) throw new Error(vm.detail);
      if (vm.state === "removed") throw new Error(`${owner} removed the machine from ${owner}’s server.`);
      if (vm.state === "old-copy") throw new Error("Its disk is an old copy and cannot be opened.");
      if (vm.state === "copy-running") throw new Error(`Another copy of this machine is connected to ${owner}’s server.`);
      if (vm.state === "disk-failed") throw new Error("Could not finish its encrypted disk. Delete it and create it again with a new link.");
      const waiting = vm.state === "waiting-start" || vm.state === "waiting-server";
      if (!waiting) stopWaiting();
      const said = vm.detail;
      if (vm.state !== "running" && !waiting && this.now() - started > SETUP_TIMEOUT_MS) {
        throw new Error(`The machine's setup did not finish in an hour${said ? `: ${said}` : "."}`);
      }
      // Set up in its encrypted disk, it restarts from there; under Apple's
      // virtualization a restart stops it, so it is started again.
      if (vm.state === "stopped") {
        await this.command(["start", vmId, "600", "running"], { timeoutMs: 6 * 60_000 });
        continue;
      }
      if (vm.state === "running") {
        reach("connect");
        this.setStep(creation, "connect", "done");
        creation.snapshot = { ...creation.snapshot, message: `The machine is connected to ${owner}’s server.` };
        return "connect";
      }
      // Its first start from its encrypted disk waits for its owner, as every
      // start does (agreement on disk encryption, §5.5); while its server
      // cannot be reached or does not prove itself, nobody is asked yet.
      if (waiting) {
        const server = vm.state === "waiting-server";
        reach("confirm", server ? `Waiting for ${owner}’s server.` : `${owner} is asked on ${owner}’s computer and phone. Every start of the machine waits for ${owner}.`);
        waitingSince ??= this.now();
        if (this.now() - waitingSince > CONFIRM_WAIT_MS) {
          this.setStep(creation, "confirm", "done", server ? `Waiting for ${owner}’s server.` : `Waiting for ${owner} to confirm the start.`);
          creation.snapshot = { ...creation.snapshot, message: server
            ? `The machine waits for ${owner}’s server; once it answers, ${owner} is asked to confirm the start.`
            : `The machine starts once ${owner} confirms its start on ${owner}’s phone or computer.` };
          return "confirm";
        }
        continue;
      }
      // Confirmed: it opens its disk and connects.
      if (step === "confirm") {
        reach("connect");
        continue;
      }
      const reached = (id: HostedCreateStepId): boolean => output.includes(`line ${vmId} accordagents-step ${id}`);
      if (step === "system" && (reached("encrypt") || reached("program"))) reach("encrypt", this.encryptDetail(creation));
      else if (step === "system" && said) this.setStep(creation, "system", "current", said);
      if (step === "encrypt" && reached("program")) reach("program", said);
      else if (step === "program" && said) this.setStep(creation, "program", "current", said);
      // Joining its owner's server: the server says how its claim stands.
      const joining = reached("connect");
      if (joining && step === "program" && creation.link && this.now() - lastCheck > 15_000) {
        lastCheck = this.now();
        const claim = await (this.deps.checkLink ?? checkServerLink)(creation.link.link).then((checked) => checked.state, () => undefined);
        if (claim === "refused") throw new Error(`${owner}’s computer did not accept the machine.`);
        if (claim === "pending") pendingSince ??= this.now();
        else if (claim) pendingSince = undefined;
        if (pendingSince !== undefined && this.now() - pendingSince > OWNER_WAIT_MS) {
          this.setStep(creation, "program", "done", `Waiting for ${owner}’s computer to accept it.`);
          creation.snapshot = { ...creation.snapshot, message: `The machine waits until ${owner} opens AccordAgents; it connects then by itself.` };
          return "program";
        }
      }
    }
  }

  private encryptDetail(creation: Creation): string {
    return `Its key is kept on ${creation.snapshot.ownerName}’s server. Nobody on this Mac can open the disk.`;
  }

  /** A new size (A7): memory and processors both ways, never below what
   *  the machine uses; the disk only grows. The machine restarts. */
  async resize(request: ResizeHostedVmRequest): Promise<HostedMachinesView> {
    if (!isHostedVmId(request?.vmId)) throw new Error("Not a machine.");
    if (this.busy.has(request.vmId)) throw new Error("The machine is busy with another change.");
    await this.preparedForThisVersion();
    const limits = await this.limits(request.vmId);
    checkSize(request, limits, "resize");
    this.busy.add(request.vmId);
    try {
      try {
        // Stopped and changed in one command: should this app end before the
        // start below, the service starts it again (closing review, 2026-12-20).
        await this.command(["resize", request.vmId, String(request.memoryGiB), String(request.cpus), String(request.diskGiB)], { timeoutMs: 10 * 60_000 });
      } finally {
        // Back up whatever happened to its stop or its size: a machine is
        // never left off.
        await this.command(["start", request.vmId, "600", "running"], { timeoutMs: 6 * 60_000 }).catch(() => undefined);
      }
    } finally {
      this.busy.delete(request.vmId);
    }
    return this.publishView();
  }

  /** Delete (A6): the machine and its disk. Its owner's server and chats stay. */
  async remove(vmId: string): Promise<HostedMachinesView> {
    if (!isHostedVmId(vmId)) throw new Error("Not a machine.");
    if (this.busy.has(vmId) && ![...this.creations.values()].some((creation) => creation.snapshot.vmId === vmId)) {
      throw new Error("The machine is busy with another change.");
    }
    await this.preparedForThisVersion();
    await this.command(["delete", vmId], { timeoutMs: 5 * 60_000 });
    return this.publishView();
  }

  /** A change goes to the machines' command this version wrote: one an
   *  earlier version installed may not know it (closing review, 2026-12-20).
   *  Reading the machines needs no more than one that is there. */
  private async preparedForThisVersion(): Promise<void> {
    const host = await this.deps.preparation.status();
    if (host.prepared) return;
    throw new Error(host.otherAccount
      ? "Another account of this Mac manages its machines."
      : "This Mac needs preparing again for this version: Create machine does it, with an administrator's password.");
  }

  private async publishView(): Promise<HostedMachinesView> {
    const view = await this.view();
    this.deps.publishView(view);
    return view;
  }

  private setStep(creation: Creation, id: HostedCreateStepId, state: HostedCreateStep["state"], detail?: string): void {
    const steps = creation.snapshot.steps.map((step): HostedCreateStep => {
      if (step.id !== id) return step;
      if (step.state === state && step.detail === detail) return step;
      return { id, state, ...(detail ? { detail } : {}), ...(state === "current" ? { startedAt: step.startedAt ?? new Date(this.now()).toISOString() } : {}) };
    });
    if (steps.every((step, index) => step === creation.snapshot.steps[index])) return;
    creation.snapshot = { ...creation.snapshot, steps };
    this.emit(creation);
  }

  private emit(creation: Creation): void {
    this.deps.publishCreation(creation.snapshot);
  }
}

function checkSize(request: { memoryGiB: number; cpus: number; diskGiB: number }, limits: HostedSizeLimits, kind: "new" | "resize"): void {
  const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
  if (!whole(request.memoryGiB) || !whole(request.cpus) || !whole(request.diskGiB)) throw new Error("Give the size in whole numbers.");
  if (request.memoryGiB < limits.minMemoryGiB) throw new Error(`Memory: at least ${limits.minMemoryGiB} GB${kind === "resize" ? " — the machine uses that" : ""}.`);
  if (request.memoryGiB > limits.maxMemoryGiB) throw new Error(`Memory: this Mac has ${limits.maxMemoryGiB} GB free for it.`);
  if (request.cpus < limits.minCpus || request.cpus > limits.maxCpus) throw new Error(`Processors: from ${limits.minCpus} to ${limits.maxCpus}.`);
  if (request.diskGiB < limits.minDiskGiB) throw new Error(kind === "resize" ? `Disk: at least ${limits.minDiskGiB} GB — a disk only grows.` : `Disk: at least ${limits.minDiskGiB} GB.`);
  if (request.diskGiB > limits.maxDiskGiB) throw new Error(`Disk: this Mac has room for ${limits.maxDiskGiB} GB.`);
}

/** A command of the machines run to its end: one that failed is answered
 *  with what it said, for the caller to turn into words (a rejection said
 *  only "/usr/bin/sudo exited with code 1", closing review 2026-12-20). A
 *  command that ended well but could not be given its input (a Server link)
 *  is no success: that still rejects. */
export async function runToItsEnd<O>(run: (command: string, args: string[], options: O) => Promise<CommandResult>,
  command: string, args: string[], options: O): Promise<CommandResult> {
  try {
    return await run(command, args, options);
  } catch (error) {
    const result = error instanceof CommandError ? error.result : undefined;
    if (result && (result.timedOut || (result.exitCode !== null && result.exitCode !== 0))) return result;
    throw error;
  }
}

/** Lima's last words, without its log decoration. */
export function commandFailure(result: CommandResult): string {
  if (result.timedOut) return "Lima did not answer in time.";
  const lines = result.stderr.split("\n").map((line) => line.trim()).filter(Boolean);
  const last = lines.pop() ?? "";
  const message = /msg="((?:[^"\\]|\\.)*)"/.exec(last)?.[1]?.replace(/\\"/g, "\"") ?? last;
  if (/^sudo: /.test(message)) return "This account may not manage the machines on this Mac. Prepare this Mac again.";
  return message.slice(0, 400) || `Lima stopped (${result.exitCode}).`;
}
