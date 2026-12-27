// Settings → Machines mounted in a DOM with a bridge that records every call,
// opened on the AWS instance's page when there is one; the page's tests share it.
import assert from "node:assert/strict";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";

import type {
  AwsDiskReport, AwsInstanceProjectProgress, AwsInstanceProjects, AwsWorkerOperationSnapshot, AwsWorkerStartRequest, AwsWorkerStatus, CloudRunWorkerDoctorReport,
  CloudRunWorkerSetupProgress, CloudRunsSettings, CreateHostedVmRequest, HostedCreateSnapshot, HostedMachinesView, HostedPrepareSnapshot,
  MachineAccountSignIn, MachineAccountSignInRequest, RemoteVmSetupSnapshot, ThisMachineInfo
} from "../../../shared/types";
import type { MachineCopyRoom, MachineFirstChoice, MachineSharing, MachineSharingSources, MachineSharingState } from "../../../shared/machineSharing";
import { type MachinePage, MachinesSettingsPage } from "./machines-settings-page";
import { SettingsView } from "./settings-view";
import { forgetAwsSetupChecks } from "./use-aws-setup-checks";
import { forgetRemoteVmChecks } from "../../app/use-remote-vm-needs";
import { forgetThisMachine } from "./this-machine-section";
import { clearAwsAttention } from "./use-aws-attention";
import { useAwsAttention } from "../../app/use-machines-attention";

declare global {
  var ACCORD_RENDERER_JSDOM: boolean | undefined;
}

export const SETTINGS = { enabled: true, mode: "aws", worker: {}, hasAwsCredentials: true, awsInstanceType: "t3.small",
  awsRootVolumeSizeGb: 40, maxRuntimeMs: 86_400_000, pollIntervalMs: 2_500, awsRegion: "us-east-1" } as CloudRunsSettings;
export const RUNNING = { configured: true, state: "running",
  handle: { instanceId: "i-0943", region: "us-east-1" },
  actualSpec: { instanceId: "i-0943", region: "us-east-1", instanceType: "t3.small", rootVolumeSizeGb: 40, vCpu: 2, memoryMiB: 2048 },
  autoStop: { enabled: true, needsSetup: false } } as AwsWorkerStatus;
export const DISK: AwsDiskReport = { totalBytes: 40_500_000_000, usedBytes: 36_800_000_000, availableBytes: 3_700_000_000, measuredAt: Date.now(), categories: [
  { id: "system", bytes: 6_700_000_000 },
  { id: "program-logs", bytes: 2_260_000_000, cleanableBytes: 900_000_000, files: 4 },
  { id: "project-copies", bytes: 1_460_000_000, projects: ["AccordAgents-0a6205133d"] },
  { id: "program-versions", bytes: 930_000_000, cleanableBytes: 820_000_000, count: 8, inUse: 1 },
  { id: "swap", bytes: 8_590_000_000 }
] };
export const CHECKS: CloudRunWorkerDoctorReport = { ok: false, message: "1 problem", checks: [
  { id: "connect", label: "SSH connection", status: "pass" },
  { id: "codex", label: "Codex CLI", status: "pass" },
  { id: "codex-auth", label: "Codex signed in", status: "warn", detail: "Codex is not signed in on the worker.", fixable: true },
  { id: "claude", label: "Claude Code CLI", status: "pass" },
  { id: "claude-auth", label: "Claude Code signed in", status: "pass" },
  { id: "gh", label: "GitHub CLI", status: "pass", fixable: true }
] };

export const PROJECTS: AwsInstanceProjects = {
  copies: [
    { path: "/home/ubuntu/own/workspace/mirrors/AccordAgents-0a6205133d", name: "AccordAgents", localPath: "/Users/me/IdeaProjects/AccordAgents",
      bytes: 1_460_000_000, lock: null, work: ["worktree", "changes"] },
    { path: "/home/ubuntu/own/workspace/mirrors/busy-0987654321", name: "busy", localPath: "/Users/me/busy", bytes: 200_000_000, lock: "in-use" }
  ],
  available: [{ path: "/Users/me/IdeaProjects/landing", label: "landing" }, { path: "/Users/me/notes", label: "notes" }],
  freeBytes: 3_700_000_000
};

export const SOURCES: MachineSharingSources = { claudeMd: true, agentsMd: false, skills: 12, rules: 3, plugins: 5, environment: 2,
  projects: [{ path: "/Users/me/IdeaProjects/landing", label: "landing" }, { path: "/Users/me/notes", label: "notes" }] };

export const THIS_MAC: ThisMachineInfo = { model: "MacBook Pro", chip: "Apple M4 Pro", memoryBytes: 48 * 1024 ** 3, cores: 14, diskBytes: 994_662_584_320, canHostMachines: true };

const GIB = 1024 ** 3;
/** Hosted on a Mac not prepared yet: 48 GB of memory, 8 GB kept for macOS. */
export const HOSTED_NONE: HostedMachinesView = { host: { prepared: false, missing: ["Lima 2.3.1"], installed: false }, vms: [], capacity: {
  memoryBytes: 48 * GIB, keptMemoryBytes: 8 * GIB, diskBytes: 1000 * GIB, keptDiskBytes: 100 * GIB, freeDiskBytes: 500 * GIB, cores: 14 } };
export const LENA_VM = { id: "aa-lena000001", name: "Lena", ownerName: "Lena", system: "Ubuntu 24.04", memoryBytes: 16 * GIB, cpus: 4,
  diskBytes: 100 * GIB, diskUsedBytes: 12 * GIB, memoryUsedBytes: 5 * GIB, state: "running" } as const;

/** Machines as Settings shows it: the page of one machine opens from the list. */
export function MachinesHost(props: { settings: CloudRunsSettings; onDeleted: () => Promise<void> }): JSX.Element {
  const [page, setPage] = useState<MachinePage>();
  return <MachinesSettingsPage settings={props.settings} onAwsDeleted={props.onDeleted} page={page} onPage={setPage} />;
}

let mounted: ReturnType<typeof createRoot> | undefined;

interface Bridge {
  calls: Record<string, unknown[][]>;
  progress: Array<(progress: CloudRunWorkerSetupProgress) => void>;
  projectProgress: Array<(progress: AwsInstanceProjectProgress) => void>;
  operations: Array<(operation: AwsWorkerOperationSnapshot) => void>;
  vmSetup: Array<(snapshot: RemoteVmSetupSnapshot) => void>;
  accounts: Set<(signIn: MachineAccountSignIn) => void>;
  hostedPrepare: Array<(snapshot: HostedPrepareSnapshot) => void>;
  hostedCreate: Array<(snapshot: HostedCreateSnapshot) => void>;
  hostedViews: Array<(view: HostedMachinesView) => void>;
  machineLists: Array<(list: unknown) => void>;
}

/** The Settings sidebar's AWS dot, as the sidebar reads it. */
function AttentionProbe(): JSX.Element {
  return <span data-testid="attention-probe" data-attention={String(useAwsAttention())} />;
}

export async function mount(options: {
  status?: AwsWorkerStatus;
  settings?: CloudRunsSettings;
  start?: (request: AwsWorkerStartRequest) => Promise<{ operation: AwsWorkerOperationSnapshot; status: AwsWorkerStatus }>;
  machines?: unknown;
  installs?: unknown[];
  appVersion?: string;
  disk?: AwsDiskReport;
  checks?: CloudRunWorkerDoctorReport;
  getStatus?: () => Promise<AwsWorkerStatus>;
  stop?: () => Promise<AwsWorkerStatus>;
  remove?: () => Promise<AwsWorkerStatus>;
  clean?: (category: string) => Promise<unknown>;
  list?: (path?: string) => Promise<unknown>;
  del?: (paths: string[]) => Promise<unknown>;
  /** Settings → Machines → AWS instance → Projects. */
  projects?: () => AwsInstanceProjects;
  add?: (localPath: string) => Promise<void>;
  keepSetupChecks?: boolean;
  /** The User's server; set up unless a test says otherwise. */
  hubUrl?: string | null;
  /** Stay on the Machines list instead of opening the instance's page. */
  listOnly?: boolean;
  /** Inside Settings itself, with its title row. */
  inSettings?: boolean;
  thisMachine?: ThisMachineInfo;
  /** Add machine → Remote VM → Get link. */
  invite?: () => Promise<{ link: string; expiresAt: string }>;
  /** A remote VM's checks, and its Finish setup. */
  vmChecks?: (machineId: string) => Promise<CloudRunWorkerDoctorReport>;
  vmSetup?: (machineId: string) => Promise<RemoteVmSetupSnapshot>;
  /** The machines' account sign-ins from before the page opened. */
  accountSignIns?: MachineAccountSignIn[];
  /** Hosted: the machines on this Mac, read each time it is asked. */
  hosted?: () => HostedMachinesView;
  /** What every machine gets from this computer; none recorded unless a test says. */
  sharing?: MachineSharingState | null;
  saveSharing?: (machineId: string, sharing: MachineSharing) => Promise<MachineSharingState>;
  /** What the chosen projects need on a machine and what it has free; each 1 GB on 100 GB free unless a test says. */
  room?: (machineId: string, projects: string[]) => Promise<MachineCopyRoom>;
} = {}) {
  assert.equal(globalThis.ACCORD_RENDERER_JSDOM, true, "run this test with scripts/renderer-jsdom-setup.mjs");
  if (mounted) { const previous = mounted; mounted = undefined; await act(async () => { previous.unmount(); }); }
  if (!options.keepSetupChecks) { forgetAwsSetupChecks(); forgetRemoteVmChecks(); }
  forgetThisMachine();
  clearAwsAttention();
  let status = options.status ?? RUNNING;
  const bridge: Bridge = { calls: {}, progress: [], projectProgress: [], operations: [], vmSetup: [], accounts: new Set(), hostedPrepare: [], hostedCreate: [], hostedViews: [], machineLists: [] };
  const hostedView = (): HostedMachinesView => options.hosted?.() ?? HOSTED_NONE;
  // As the main process does after a change: the new view goes out to every window.
  const publishHosted = (): HostedMachinesView => { const next = hostedView(); for (const listener of bridge.hostedViews) listener(next); return next; };
  const record = (name: string, ...args: unknown[]): void => { (bridge.calls[name] ??= []).push(args); };
  (window as unknown as { consensus: unknown }).consensus = {
    getAwsWorkerStatus: options.getStatus ?? (async () => status),
    getThisMachine: async () => options.thisMachine ?? THIS_MAC,
    onAwsWorkerProgress: (listener: (operation: AwsWorkerOperationSnapshot) => void) => { bridge.operations.push(listener); return () => undefined; },
    startAwsWorker: async (request: AwsWorkerStartRequest) => {
      record("startAwsWorker", request);
      const result = options.start ? await options.start(request)
        : { operation: { operationId: request.operationId, intent: request.intent, phase: "ready", message: "Done", updatedAt: new Date().toISOString() } as AwsWorkerOperationSnapshot, status };
      status = result.status;
      return result;
    },
    stopAwsWorker: async () => { record("stopAwsWorker"); return options.stop ? options.stop() : { ...status, state: "stopped" }; },
    deleteAwsWorker: async () => {
      record("deleteAwsWorker");
      const next = options.remove ? await options.remove() : { configured: false } as AwsWorkerStatus;
      status = next;
      return next;
    },
    getAwsWorkerBootstrapCommand: async (region: string, recovery?: string) => { record("command", region, recovery); return `command-for-${region}`; },
    setAwsAutoStop: async () => status,
    getHubSetupState: async () => options.hubUrl === null ? { status: "none", bundledVersion: "1" } : { status: "ready", url: options.hubUrl ?? "https://hub.example", bundledVersion: "1" },
    reconnectAwsMachine: async (machineId?: string) => { record("reconnectAwsMachine", machineId); return status; },
    listMachines: async () => options.machines ?? { machines: [], status: [] },
    removeMachine: async (request: { id: string }) => { record("removeMachine", request); return { machines: [], status: [] }; },
    onMachinesUpdated: (listener: (list: unknown) => void) => {
      bridge.machineLists.push(listener);
      return () => { bridge.machineLists.splice(bridge.machineLists.indexOf(listener), 1); };
    },
    checkRemoteVm: async (machineId: string) => { record("checkRemoteVm", machineId); return options.vmChecks ? options.vmChecks(machineId) : { ok: true, message: "Ready.", checks: [] }; },
    setUpRemoteVm: async (machineId: string, choice?: MachineFirstChoice) => {
      record("setUpRemoteVm", ...(choice ? [machineId, choice] : [machineId]));
      return options.vmSetup ? options.vmSetup(machineId) : new Promise(() => undefined);
    },
    getMachineSharing: async (machineId: string) => { record("getMachineSharing", machineId); return options.sharing ?? null; },
    saveMachineSharing: async (machineId: string, sharing: MachineSharing) => {
      record("saveMachineSharing", machineId, sharing);
      return options.saveSharing ? options.saveSharing(machineId, sharing) : { sharing, chosenAt: "2026-12-19T00:00:00.000Z" };
    },
    getMachineSharingSources: async () => SOURCES,
    measureMachineCopyRoom: async (machineId: string, projects: string[]) => {
      record("measureMachineCopyRoom", machineId, projects);
      if (options.room) return options.room(machineId, projects);
      return { sizes: Object.fromEntries(projects.map((path) => [path, 1_000_000_000])), neededBytes: projects.length * 1_000_000_000, availableBytes: 100_000_000_000 };
    },
    signInMachineAccount: async (request: MachineAccountSignInRequest): Promise<MachineAccountSignIn> => {
      record("signInMachineAccount", request);
      return { ...request, id: `sign-in-${bridge.calls.signInMachineAccount?.length}`, phase: "running", message: "Preparing the sign-in…" };
    },
    listMachineAccountSignIns: async () => options.accountSignIns ?? [],
    onMachineAccountSignInProgress: (listener: (signIn: MachineAccountSignIn) => void) => { bridge.accounts.add(listener); return () => { bridge.accounts.delete(listener); }; },
    listRemoteVmSetups: async () => [],
    onRemoteVmSetupProgress: (listener: (snapshot: RemoteVmSetupSnapshot) => void) => {
      bridge.vmSetup.push(listener);
      return () => { bridge.vmSetup.splice(bridge.vmSetup.indexOf(listener), 1); };
    },
    getHostedMachines: async () => hostedView(),
    getMachineStarts: async () => ({ requests: [] }),
    onMachineStartsChanged: () => () => undefined,
    getHostedPreparation: async () => undefined,
    listHostedCreations: async () => [],
    prepareHostedMac: async (): Promise<HostedPrepareSnapshot> => {
      record("prepareHostedMac");
      return { operationId: "prepare-1", phase: "running", message: "Preparing this Mac.", steps: [{ id: "check", state: "current" }] };
    },
    checkHostedLink: async (text: string) => { record("checkHostedLink", text); return { ok: true, ownerName: "Lena", expiresAt: new Date(Date.now() + 23.5 * 3_600_000).toISOString(), hubUrl: "https://lena.example" }; },
    getHostedSizeLimits: async (vmId?: string) => {
      record("getHostedSizeLimits", vmId);
      return vmId ? { minMemoryGiB: 5, maxMemoryGiB: 40, minCpus: 1, maxCpus: 14, minDiskGiB: 100, maxDiskGiB: 600 }
        : { minMemoryGiB: 2, maxMemoryGiB: 40, minCpus: 1, maxCpus: 14, minDiskGiB: 20, maxDiskGiB: 500 };
    },
    createHostedMachine: async (request: CreateHostedVmRequest): Promise<HostedCreateSnapshot> => {
      record("createHostedMachine", request);
      return { operationId: "create-1", vmId: "aa-new0000001", name: request.name, ownerName: "Lena", memoryGiB: request.memoryGiB, cpus: request.cpus,
        diskGiB: request.diskGiB, phase: "running", message: "Creating the machine.", steps: [{ id: "create", state: "current" }] };
    },
    resizeHostedMachine: async (request: unknown) => { record("resizeHostedMachine", request); return publishHosted(); },
    deleteHostedMachine: async (vmId: string) => { record("deleteHostedMachine", vmId); return publishHosted(); },
    onHostedPrepareProgress: (listener: (snapshot: HostedPrepareSnapshot) => void) => { bridge.hostedPrepare.push(listener); return () => undefined; },
    onHostedCreateProgress: (listener: (snapshot: HostedCreateSnapshot) => void) => { bridge.hostedCreate.push(listener); return () => undefined; },
    onHostedMachinesUpdated: (listener: (view: HostedMachinesView) => void) => {
      bridge.hostedViews.push(listener);
      return () => { bridge.hostedViews.splice(bridge.hostedViews.indexOf(listener), 1); };
    },
    createMachineInvite: async () => { record("createMachineInvite"); return options.invite ? options.invite() : { link: "https://hub.example/join#secret", expiresAt: "2026-12-19T00:00:00.000Z" }; },
    listMachineInstalls: async () => options.installs ?? [],
    getAppVersion: async () => options.appVersion ?? "1.11.2-beta.3",
    onMachineInstallProgress: () => () => undefined,
    getAwsInstanceDisk: async (request?: { refresh?: boolean }) => { record("getAwsInstanceDisk", request); return options.disk ?? DISK; },
    cleanAwsInstanceDisk: async (category: string) => {
      record("cleanAwsInstanceDisk", category);
      if (options.clean) return options.clean(category);
      return { freedBytes: 900_000_000, failed: [], space: { totalBytes: DISK.totalBytes, usedBytes: 35_900_000_000, availableBytes: 4_600_000_000 } };
    },
    listAwsInstanceFiles: async (path?: string) => {
      record("listAwsInstanceFiles", path);
      if (options.list) return options.list(path);
      return { path: "/home/ubuntu/own/workspace/mirrors", home: "/home/ubuntu", own: "/home/ubuntu/own", truncated: 0, entries: [
        { name: "AccordAgents-0a6205133d", path: "/home/ubuntu/own/workspace/mirrors/AccordAgents-0a6205133d", bytes: 1_460_000_000, dir: true, lock: null, work: ["worktree", "changes"] },
        { name: "old-project-1234567890", path: "/home/ubuntu/own/workspace/mirrors/old-project-1234567890", bytes: 300_000_000, dir: true, lock: null },
        { name: "busy-project-0987654321", path: "/home/ubuntu/own/workspace/mirrors/busy-project-0987654321", bytes: 200_000_000, dir: true, lock: "in-use" }
      ] };
    },
    deleteAwsInstanceFiles: async (paths: string[], deleteOptions?: { withWork?: Record<string, string[]> }) => {
      if (deleteOptions) record("deleteAwsInstanceFiles", paths, deleteOptions);
      else record("deleteAwsInstanceFiles", paths);
      if (options.del) return options.del(paths);
      return { freedBytes: 300_000_000, removed: 1, failed: [], space: { totalBytes: DISK.totalBytes, usedBytes: 36_500_000_000, availableBytes: 4_000_000_000 } };
    },
    listAwsInstanceProjects: async () => { record("listAwsInstanceProjects"); return options.projects ? options.projects() : PROJECTS; },
    addAwsInstanceProject: async (localPath: string) => { record("addAwsInstanceProject", localPath); if (options.add) await options.add(localPath); },
    cancelAwsInstanceProjectAdd: async (localPath: string) => { record("cancelAwsInstanceProjectAdd", localPath); },
    onAwsInstanceProjectProgress: (listener: (progress: AwsInstanceProjectProgress) => void) => {
      bridge.projectProgress.push(listener);
      return () => { bridge.projectProgress.splice(bridge.projectProgress.indexOf(listener), 1); };
    },
    getMachineDisk: async (machineId: string) => { record("getMachineDisk", machineId); return options.disk ?? DISK; },
    listMachineProjects: async (machineId: string) => { record("listMachineProjects", machineId); return options.projects ? options.projects() : PROJECTS; },
    onMachineProjectProgress: () => () => undefined,
    diagnoseCloudRunWorker: async () => { record("diagnoseCloudRunWorker"); return options.checks ?? CHECKS; },
    setupCloudRunWorker: async () => { record("setupCloudRunWorker"); return new Promise(() => undefined); },
    onCloudRunSetupProgress: (listener: (progress: CloudRunWorkerSetupProgress) => void) => { bridge.progress.push(listener); return () => undefined; },
    getCloudRunSetupProgress: async () => undefined,
    openExternal: async (url: string) => { record("openExternal", url); },
    submitCloudRunAuthCode: async (request: unknown) => { record("submitCloudRunAuthCode", request); },
    cancelCloudRunAuth: async (requestId: string) => { record("cancelCloudRunAuth", requestId); },
    isCloudRunAuthActive: async () => true
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async () => undefined } } });
  document.body.replaceChildren();
  const container = document.createElement("div");
  container.className = "settings-view";
  document.body.append(container);
  const root = createRoot(container);
  mounted = root;
  const deleted: string[] = [];
  const page = (): JSX.Element => (
    <TooltipProvider>
      {options.inSettings ? (
        <SettingsView {...{
          section: "machines", settings: { cloudRuns: options.settings ?? SETTINGS, providers: [] }, agents: [], sidebarCollapsed: false,
          saveCloudRunsSettings: async () => { deleted.push("deleted"); }, onExpandSidebar: () => undefined, onClose: () => undefined
        } as unknown as Parameters<typeof SettingsView>[0]} />
      ) : <MachinesHost settings={options.settings ?? SETTINGS} onDeleted={async () => { deleted.push("deleted"); }} />}
      <AttentionProbe />
    </TooltipProvider>
  );
  await act(async () => { root.render(page()); });
  // setImmediate, not setTimeout: tests that mock timers still settle.
  const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); }); };
  await settle();
  /** Opens the AWS instance's page from Machines → Remote, as the User does. */
  const openInstance = async (): Promise<void> => {
    const row = document.querySelector<HTMLElement>('[data-testid="machines-aws"]');
    if (!row || options.listOnly) return;
    await act(async () => { row.click(); });
    await settle();
  };
  await openInstance();
  /** Leaves Settings and comes back, with the same app behind it. */
  const remount = async (): Promise<void> => {
    await act(async () => { mounted?.unmount(); });
    const next = createRoot(container);
    mounted = next;
    await act(async () => { next.render(page()); });
    await settle();
    await openInstance();
  };
  const find = <T extends HTMLElement>(testId: string): T | null => document.querySelector<T>(`[data-testid="${testId}"]`);
  const button = (label: string, scope: ParentNode = document): HTMLButtonElement | null =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label) ?? null;
  const click = async (element: Element | null): Promise<void> => {
    assert.ok(element, "missing element to click");
    await act(async () => { (element as HTMLElement).click(); });
    await settle();
  };
  const type = async (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null, value: string): Promise<void> => {
    assert.ok(element, "missing field");
    const proto = element instanceof HTMLSelectElement ? window.HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
    await act(async () => { element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
    await settle();
  };
  /** Opens a kit select and picks the option whose text starts with this
   *  label, as the keyboard does (Radix opens and selects on Enter). */
  const choose = async (trigger: HTMLElement | null, label: string): Promise<void> => {
    assert.ok(trigger, "missing select");
    await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((item) => item.textContent?.trim().startsWith(label));
    assert.ok(option, `"${label}" is offered`);
    await act(async () => { option.focus(); option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await settle();
  };
  const tick = async (t: { mock: { timers: { tick: (ms: number) => void } } }, ms: number): Promise<void> => {
    await act(async () => { t.mock.timers.tick(ms); });
    await settle();
  };
  /** Machines → Add machine → On AWS: the window that connects AWS. */
  const openConnect = async (): Promise<void> => {
    await click(find("machines-add"));
    await click(find("machines-add-aws"));
  };
  return { bridge, find, button, click, type, choose, settle, deleted, remount, tick, openConnect, openInstance, setStatus: (next: AwsWorkerStatus) => { status = next; } };
}

export async function unmount(): Promise<void> {
  await act(async () => { mounted?.unmount(); });
  mounted = undefined;
}
