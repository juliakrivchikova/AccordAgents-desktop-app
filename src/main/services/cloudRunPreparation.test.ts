import assert from "node:assert/strict";
import test from "node:test";
import { CloudRunPreparationService, STARTED_MACHINE_GREETING_WAIT_MS } from "./cloudRunPreparation";
import { conversationOnMachine } from "../../shared/machineRepository";
import type { Conversation, AwsWorkerStatus } from "../../shared/types";
import type { MachineRecord } from "../../shared/machineLink";
import type { MachineInstallRecord, MachineInstallRequest } from "../../shared/machineInstall";
import { MACHINE_RECOVERY_OPERATION_PREFIX } from "../../shared/machineInstall";

function harness() {
  const machines: MachineRecord[] = [];
  const installs: MachineInstallRecord[] = [];
  const calls: string[] = [];
  const installRequests: MachineInstallRequest[] = [];
  let phase: "ready" | "error" = "ready";
  let failSave = false;
  let state: AwsWorkerStatus["state"] = "running";
  const options: ConstructorParameters<typeof CloudRunPreparationService>[0] = {
    appVersion: "test",
    configuredInstanceId: async () => "i-abc",
    environmentId: async () => "home-desktop",
    aws: {
      status: async () => ({ configured: true, state, handle: { instanceId: "i-abc", region: "eu-west-1" } } as AwsWorkerStatus),
      ensureExistingWorkerForRun: async (id, access) => {
        calls.push(`access:${id}${access?.start === false ? ":no-start" : ""}`);
        return { host: "198.51.100.8", user: "ubuntu" };
      }
    },
    listMachines: async () => machines,
    listInstalls: async () => installs,
    createMachine: async (name, awsInstanceId) => {
      calls.push("enroll");
      const machine = { id: "machine-1", name, awsInstanceId, deviceId: "", pairingKey: "test-pairing", createdAt: "2026-09-10" };
      machines.push(machine);
      return machine;
    },
    install: async (request, progress) => {
      installRequests.push(request);
      calls.push(`install:${request.machineId}:${request.requiredProvider}`);
      const snapshot = { machineId: request.machineId, phase, operationId: request.operationId, kind: "install" as const,
        message: phase === "ready" ? "Connected" : "Sign-in failed", updatedAt: "now", completed: [] };
      progress(snapshot);
      const root = request.installRoot?.replace("~", "/home/ubuntu") || "/home/ubuntu/accordagents-machine";
      const record = { machineId: request.machineId, target: request.target, installRoot: root,
        userDataDir: request.userDataDir || `${root}/data`, serviceName: request.serviceName || root.split("/").pop()!,
        profileHome: request.isolatedProfile ? `${root}/home` : undefined, serviceScope: "user" as const };
      if (!installs.length) installs.push(record);
      return { record, snapshot };
    },
    isConnected: () => false,
    waitForConnected: async () => false,
    instanceRunningSince: async () => undefined,
    prepareMachine: async () => { calls.push("profile"); },
    prepareProvider: async (_worker, provider) => { calls.push(`provider:${provider}`); },
    bootstrapProject: async () => {
      calls.push("project");
      return { inspection: { path: "/home/ubuntu/project/repo", state: "dirty", worktrees: ["../feature"], dirtyPaths: ["work.ts"] }, action: "refused", message: "Existing changes kept" };
    },
    saveInstall: async record => {
      if (failSave) throw new Error("disk unavailable");
      installs.splice(installs.findIndex(item => item.machineId === record.machineId), 1, record);
    }
  };
  return { options, machines, installs, calls, installRequests, service: new CloudRunPreparationService(options),
    failInstall: () => { phase = "error"; }, allowInstall: () => { phase = "ready"; },
    failSave: () => { failSave = true; }, allowSave: () => { failSave = false; },
    stop: () => { state = "stopped"; } };
}
const request = { operationId: "one", provider: "codex-cli" as const };

test("Cloud run returns the restored home identity so a new participant targets the existing runtime", async () => {
  const h = harness();
  const install = h.options.install;
  h.options.install = async (request, progress) => {
    const result = await install(request, progress);
    h.machines[0] = { ...h.machines[0], id: "original-home" };
    return { ...result, record: { ...result.record, machineId: "original-home" } };
  };
  const result = await h.service.prepare(request, () => {});
  assert.equal(result.machine.id, "original-home");
});

test("without the User's server Cloud run says so before AWS is touched", async () => {
  const h = harness();
  h.options.requireServer = async () => { throw new Error("Set up your server first (Settings → Your server): cloud machines connect through it."); };
  await assert.rejects(h.service.prepare(request, () => {}), /Set up your server first/);
  assert.deepEqual(h.calls, [], "no instance started, no machine enrolled");
  assert.deepEqual(h.machines, []);
});

test("two desktops sharing one AWS instance install into separate persistent environments", async () => {
  const home = harness();
  const work = harness(); work.options.environmentId = async () => "work-desktop";
  await Promise.all([home.service.prepare(request, () => {}), work.service.prepare(request, () => {})]);
  assert.notEqual(home.installRequests[0].installRoot, work.installRequests[0].installRoot);
  assert.equal(home.installRequests[0].target.host, work.installRequests[0].target.host);
  assert.equal(home.installRequests[0].isolatedProfile, true);
  await new CloudRunPreparationService(home.options).prepare(request, () => {});
  assert.equal(home.installRequests[1].installRoot, home.installs[0].installRoot);
  assert.equal(home.installRequests[1].isolatedProfile, true);
});

test("a legacy environment keeps its CLI sessions, data directory and worktrees", async () => {
  const h = harness();
  h.machines.push({ id: "legacy", name: "Cloud run", awsInstanceId: "i-abc", deviceId: "cloud", pairingKey: "legacy", createdAt: "now" });
  h.installs.push({ machineId: "legacy", target: { host: "198.51.100.8" }, installRoot: "/home/ubuntu/accordagents-machine",
    userDataDir: "/home/ubuntu/.accordagents/machine", serviceName: "accordagents-machine", serviceScope: "system" });
  await h.service.prepare(request, () => {});
  assert.equal(h.installRequests[0].installRoot, h.installs[0].installRoot);
  assert.equal(h.installRequests[0].userDataDir, h.installs[0].userDataDir);
  assert.equal(h.installRequests[0].isolatedProfile, false);
  assert.equal(h.calls.includes("enroll"), false);
});

test("a failed legacy attempt with no installed paths starts in this desktop's own environment", async () => {
  const h = harness();
  h.machines.push({ id: "partial", name: "Cloud run", awsInstanceId: "i-abc", deviceId: "", pairingKey: "partial", createdAt: "now" });
  h.installs.push({ machineId: "partial", target: { host: "198.51.100.8" }, installRoot: "", userDataDir: "",
    serviceName: "accordagents-machine", serviceScope: "system" });
  await h.service.prepare(request, () => {});
  assert.equal(h.installRequests[0].isolatedProfile, true);
  assert.equal(h.installRequests[0].serviceName, undefined);
  assert.notEqual(h.installRequests[0].installRoot, "~/accordagents-machine");
});

test("two Cloud selections prepare one existing instance and both receive progress", async () => {
  const h = harness();
  const progress: string[] = [];
  const [a, b] = await Promise.all([h.service.prepare(request, p => progress.push(p.operationId)),
    h.service.prepare({ ...request, operationId: "two" }, p => progress.push(p.operationId))]);
  assert.equal(a.machine.id, b.machine.id);
  assert.deepEqual(h.calls, ["access:i-abc", "enroll", "install:machine-1:codex-cli"]);
  assert.ok(progress.includes("one") && progress.includes("two"));
});

test("failed setup and desktop restart reuse the enrolled instance", async () => {
  const h = harness(); h.failInstall();
  await assert.rejects(h.service.prepare(request, () => {}), /Sign-in failed/);
  h.allowInstall();
  await new CloudRunPreparationService(h.options).prepare(request, () => {});
  assert.equal(h.calls.filter(call => call === "enroll").length, 1);
});

test("selecting Cloud never provisions an absent or stopped server", async () => {
  const h = harness(); h.stop();
  await assert.rejects(h.service.prepare(request, () => {}), /Start your AWS instance/);
  assert.deepEqual(h.calls, []);
});

test("selecting Cloud on a stopped instance asks to start it, whatever old-machine line the page shows", async () => {
  const h = harness();
  h.options.aws.status = async () => ({ configured: true, state: "stopped", handle: { instanceId: "i-abc", region: "eu-west-1" },
    notices: ["Your old cloud machine could not be removed from this computer yet: disk full. The app tries again by itself."] } as AwsWorkerStatus);
  await assert.rejects(new CloudRunPreparationService(h.options).prepare(request, () => {}), /Start your AWS instance/);
  assert.deepEqual(h.calls, []);
});

test("selecting Cloud on an instance the app just found gone says so and sets nothing up", async () => {
  const h = harness();
  h.options.aws.status = async () => ({ configured: false, notices: ["Your cloud machine no longer exists in AWS, so it was removed."] } as AwsWorkerStatus);
  await assert.rejects(new CloudRunPreparationService(h.options).prepare(request, () => {}), /no longer exists in AWS, so it was removed/);
  assert.deepEqual(h.calls, []);
});

const awsStatus = (state: AwsWorkerStatus["state"]) =>
  ({ configured: true, state, handle: { instanceId: "i-abc", region: "eu-west-1" } } as AwsWorkerStatus);
const currentHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", providers: [] };

/** A machine set up on the instance earlier, whose instance then stopped.
 *  `greets`: its program greets once waited for, with `hello`. */
async function stoppedSetUpMachine(options: { greets?: boolean; before?: Partial<MachineRecord["lastHello"]> } = {}) {
  const h = harness();
  await h.service.prepare(request, () => {});
  h.stop();
  h.calls.length = 0;
  h.machines[0].lastHello = { ...currentHello, ...options.before } as MachineRecord["lastHello"];
  let connected = false;
  const waits: number[] = [];
  h.options.isConnected = () => connected;
  h.options.waitForConnected = async (machineId, timeoutMs) => {
    assert.equal(machineId, "machine-1");
    waits.push(timeoutMs);
    if (options.greets === false) return false;
    connected = true;
    h.machines[0].lastHello = { ...currentHello };
    return true;
  };
  return { h, waits, service: new CloudRunPreparationService(h.options) };
}

test("a member's turn starts the stopped instance and waits for its machine to greet before using it", async () => {
  const { h, waits, service } = await stoppedSetUpMachine();
  const messages: string[] = [];
  const result = await service.prepare(request, p => messages.push(p.message), { startStopped: true });
  assert.equal(result.machine.id, "machine-1");
  // Started (no ":no-start"), then used as a running one: nothing set up again.
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
  assert.deepEqual(waits, [STARTED_MACHINE_GREETING_WAIT_MS]);
  assert.ok(messages.includes("Starting your AWS instance…"), messages.join(" | "));
  assert.ok(messages.includes("Waiting for your cloud machine to connect…"), messages.join(" | "));
});

test("the greeting is what counts: a machine that reported an older version or runs before it stopped is used as it greets now", async () => {
  const { h, service } = await stoppedSetUpMachine({ before: { appVersion: "old", activeRunIds: ["run-before-stop"] } });
  await service.prepare(request, () => {}, { startStopped: true });
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
});

test("a turn waits for an instance already starting, and one that is stopping, as for a stopped one", async () => {
  for (const state of ["pending", "stopping"] as const) {
    const { h, service } = await stoppedSetUpMachine();
    h.options.aws.status = async () => awsStatus(state);
    await service.prepare(request, () => {}, { startStopped: true });
    assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"], state);
  }
});

test("a turn waits for a machine whose instance was started a moment ago elsewhere (Settings, the User's server), not for one running for long", async () => {
  for (const [sinceMs, waited] of [[30_000, true], [60 * 60_000, false]] as const) {
    const { h, waits, service } = await stoppedSetUpMachine();
    h.options.aws.status = async () => awsStatus("running");
    h.options.instanceRunningSince = async () => Date.now() - sinceMs;
    await service.prepare(request, () => {}, { startStopped: true });
    assert.equal(waits.length, waited ? 1 : 0, `running for ${sinceMs} ms`);
    // Not waited for: its program is down, and it is set up again as before.
    assert.deepEqual(h.calls, waited ? ["access:i-abc", "profile", "provider:codex-cli"] : ["access:i-abc", "install:machine-1:codex-cli"]);
  }
});

test("a machine that greets while its instance starts is not waited for", async () => {
  const { h, waits, service } = await stoppedSetUpMachine();
  h.options.isConnected = () => true;
  await service.prepare(request, () => {}, { startStopped: true });
  assert.deepEqual(waits, []);
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
});

test("a started machine that never greets is set up again, even if it reported runs before it stopped", async () => {
  const { h, service } = await stoppedSetUpMachine({ greets: false, before: { activeRunIds: ["run-before-stop"] } });
  await service.prepare(request, () => {}, { startStopped: true });
  assert.deepEqual(h.calls, ["access:i-abc", "install:machine-1:codex-cli"]);
  assert.match(h.installRequests.at(-1)?.operationId ?? "", new RegExp(`^${MACHINE_RECOVERY_OPERATION_PREFIX}`),
    "a program that comes back while it is set up again is not drained");
});

test("a turn on a stopped instance with no machine on it yet starts it and sets the machine up", async () => {
  const h = harness(); h.stop();
  const messages: string[] = [];
  await h.service.prepare(request, p => messages.push(p.message), { startStopped: true });
  assert.deepEqual(h.calls, ["access:i-abc", "enroll", "install:machine-1:codex-cli"]);
  assert.ok(messages.includes("Starting your AWS instance…"), messages.join(" | "));
});

test("a turn never starts an instance that is gone or not set up", async () => {
  for (const [status, message] of [
    [awsStatus("absent"), /Start your AWS instance/],
    [awsStatus("terminated"), /Start your AWS instance/],
    [{ configured: false, notices: ["Your cloud machine no longer exists in AWS, so it was removed."] }, /no longer exists in AWS, so it was removed/]
  ] as const) {
    const h = harness();
    h.options.aws.status = async () => status as AwsWorkerStatus;
    await assert.rejects(new CloudRunPreparationService(h.options).prepare(request, () => {}, { startStopped: true }), message);
    assert.deepEqual(h.calls, [], JSON.stringify(status));
  }
});

test("a turn asked while selecting Cloud is still checking a stopped instance starts it once that check ends", async () => {
  const { h, service } = await stoppedSetUpMachine();
  const selection = service.prepare({ ...request, operationId: "select" }, () => {});
  const turn = service.prepare({ ...request, operationId: "turn" }, () => {}, { startStopped: true });
  await assert.rejects(selection, /Start your AWS instance/);
  assert.equal((await turn).machine.id, "machine-1");
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
});

test("selecting Cloud while a turn starts the instance takes that start, and starts nothing itself", async () => {
  const { h, service } = await stoppedSetUpMachine();
  const turn = service.prepare({ ...request, operationId: "turn" }, () => {}, { startStopped: true });
  const selection = service.prepare({ ...request, operationId: "select" }, () => {});
  assert.equal((await selection).machine.id, "machine-1");
  await turn;
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
});

test("a turn that joins a selection on a running instance is shown what it waits for, a sign-in included", async () => {
  const h = harness();
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const install = h.options.install;
  h.options.install = async (installRequest, progress) => {
    progress({ machineId: installRequest.machineId, phase: "preflight", operationId: installRequest.operationId, kind: "install",
      message: "Sign in to Codex", authUrl: "https://auth.example/device", authCode: "ABCD-1234", authProvider: "codex-cli",
      updatedAt: "now", completed: [] } as Parameters<typeof progress>[0]);
    await released;
    return install(installRequest, progress);
  };
  const service = new CloudRunPreparationService(h.options);
  const selection = service.prepare({ ...request, operationId: "select" }, () => {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  const seen: Array<{ message: string; authUrl?: string }> = [];
  const turn = service.prepare({ ...request, operationId: "turn" }, p => seen.push(p), { startStopped: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(seen.some(p => p.authUrl === "https://auth.example/device"), JSON.stringify(seen));
  release();
  await Promise.all([selection, turn]);
});

test("choosing an existing AWS machine never silently switches to a different instance", async () => {
  const h = harness();
  await assert.rejects(h.service.prepare({ ...request, instanceId: "i-def" }, () => {}), /different AWS instance/);
  assert.deepEqual(h.calls, []);
});

test("different providers each get their own setup check on the same machine", async () => {
  const h = harness();
  const install = h.options.install;
  h.options.install = async (request, progress) => {
    const result = await install(request, progress);
    h.options.isConnected = () => true;
    h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", providers: [] };
    return result;
  };
  await Promise.all([h.service.prepare(request, () => {}), h.service.prepare({ ...request, provider: "claude-code" }, () => {})]);
  assert.deepEqual(h.calls, ["access:i-abc", "enroll", "install:machine-1:codex-cli", "provider:claude-code"]);
  assert.equal(h.machines.length, 1);
});

test("selecting a member on a connected machine checks its provider without restarting the runtime", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  h.options.isConnected = () => true;
  h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", providers: [] };
  await h.service.prepare({ ...request, provider: "claude-code" }, () => {});
  assert.equal(h.calls.filter(call => call.startsWith("install:")).length, 1);
  assert.ok(h.calls.includes("provider:claude-code"));
});

test("project setup keeps a dirty remote checkout and persists its actual path once", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  await Promise.all([h.service.prepareProject("machine-1", "/Users/user/project"), h.service.prepareProject("machine-1", "/Users/user/project")]);
  assert.equal(h.calls.filter(call => call === "project").length, 1);
  const restarted = new CloudRunPreparationService(h.options);
  await restarted.prepareProject("machine-1", "/Users/user/project");
  assert.equal(h.calls.filter(call => call === "project").length, 1);
  assert.deepEqual(await restarted.repositoryPaths("/Users/user/project"), { "machine-1": "/home/ubuntu/project/repo" });
});

test("a refused project record is not treated as prepared and can be retried", async () => {
  const h = harness(); await h.service.prepare(request, () => {}); h.failSave();
  await assert.rejects(h.service.prepareProject("machine-1", "/Users/user/project"), /disk unavailable/);
  assert.deepEqual(await h.service.repositoryPaths("/Users/user/project"), {});
  h.allowSave(); await h.service.prepareProject("machine-1", "/Users/user/project");
  assert.equal(h.calls.filter(call => call === "project").length, 2);
});

test("a non-git project folder uses the machine's copy and persists its path", async () => {
  const h = harness();
  await h.service.prepare(request, () => undefined);
  h.options.bootstrapProject = async () => ({ inspection: { path: "/home/ubuntu/notes", state: "directory", dirtyPaths: [], worktrees: [] },
    action: "created", message: "Copied" });
  await h.service.prepareProject("machine-1", "/Users/user/notes");
  assert.deepEqual(await h.service.repositoryPaths("/Users/user/notes"), { "machine-1": "/home/ubuntu/notes" });
});

test("a project copy deleted on the instance is forgotten, so the next turn copies it again", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  const copies: Record<string, string> = {
    "/Users/user/app": "/home/ubuntu/accordagents-x/workspace/mirrors/app-0a62/repo",
    "/Users/user/notes": "/home/ubuntu/accordagents-x/workspace/mirrors/notes-f5ba/repo",
    "/Users/user/kept": "/home/ubuntu/accordagents-x/workspace/mirrors/kept-1234/repo"
  };
  h.options.bootstrapProject = async (_machineId, localPath) => {
    h.calls.push(`project:${localPath}`);
    return { inspection: { path: copies[localPath], state: "clean", dirtyPaths: [], worktrees: [] }, action: "created", message: "Copied" };
  };
  for (const localPath of Object.keys(copies)) await h.service.prepareProject("machine-1", localPath);
  assert.equal(h.calls.filter(call => call.startsWith("project:")).length, 3);

  const forgotten = await h.service.forgetRemovedCopies([
    "/home/ubuntu/accordagents-x/workspace/mirrors/app-0a62",
    "/home/ubuntu/accordagents-x/workspace/mirrors/notes-f5ba/",
    "/home/ubuntu/accordagents-x/workspace/mirrors/kept-12"
  ]);
  assert.deepEqual(forgotten.map(item => item.localPath).sort(), ["/Users/user/app", "/Users/user/notes"]);
  assert.deepEqual(Object.keys(h.installs[0].projects ?? {}), ["/Users/user/kept"], "only the deleted copies are forgotten");
  // The same service, and one started after a restart, copy the deleted projects again and only them.
  await h.service.prepareProject("machine-1", "/Users/user/app");
  await new CloudRunPreparationService(h.options).prepareProject("machine-1", "/Users/user/notes");
  await h.service.prepareProject("machine-1", "/Users/user/kept");
  assert.deepEqual(h.calls.filter(call => call.startsWith("project:")).slice(3), ["project:/Users/user/app", "project:/Users/user/notes"]);
  assert.deepEqual(await h.service.forgetRemovedCopies(["/home/ubuntu/elsewhere"]), []);
});

test("adding a project in Settings asks the machine even when the copy is recorded, so a copy that went is made again", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  h.options.bootstrapProject = async (_machineId, localPath) => {
    h.calls.push(`project:${localPath}`);
    return { inspection: { path: "/home/ubuntu/mirrors/app/repo", state: "clean", dirtyPaths: [], worktrees: [] }, action: "created", message: "Copied" };
  };
  await h.service.prepareProject("machine-1", "/Users/user/app");
  await h.service.prepareProject("machine-1", "/Users/user/app");
  assert.equal(h.calls.filter(call => call.startsWith("project:")).length, 1, "a turn trusts the record");
  await h.service.prepareProject("machine-1", "/Users/user/app", undefined, undefined, { checkCopy: true });
  assert.equal(h.calls.filter(call => call.startsWith("project:")).length, 2, "Add asks the machine");
  await assert.rejects(h.service.prepareProject("machine-unknown", "/Users/user/app", undefined, undefined, { checkCopy: true }), /not set up from this computer/);
});

test("forgetting a deleted copy does not wait for another project's copy, and that copy's save keeps the forget", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  let release!: () => void;
  let reached!: () => void;
  const copying = new Promise<void>(resolve => { reached = resolve; });
  h.options.bootstrapProject = async (_machineId, localPath) => {
    if (localPath === "/Users/user/slow") { reached(); await new Promise<void>(resolve => { release = resolve; }); }
    return { inspection: { path: `/home/ubuntu/mirrors${localPath}/repo`, state: "clean", dirtyPaths: [], worktrees: [] }, action: "created", message: "Copied" };
  };
  await h.service.prepareProject("machine-1", "/Users/user/app");
  const slow = h.service.prepareProject("machine-1", "/Users/user/slow");
  await copying;
  const forgotten = await h.service.forgetRemovedCopies(["/home/ubuntu/mirrors/Users/user/app"]);
  assert.deepEqual(forgotten, [{ machineId: "machine-1", localPath: "/Users/user/app" }], "done while the other copy still runs");
  release();
  await slow;
  assert.deepEqual(Object.keys(h.installs[0].projects ?? {}), ["/Users/user/slow"], "the running copy's save does not bring the forgotten one back");
  assert.equal(await h.service.forgetProject("machine-1", "/Users/user/slow"), true);
  assert.equal(await h.service.forgetProject("machine-1", "/Users/user/slow"), false, "forgetting twice changes nothing");
  assert.deepEqual(h.installs[0].projects, {});
});

test("replication selects each machine's native project path without changing the desktop", () => {
  const desktop = { repoPath: "/Users/user/project", metadata: { machineRepository: {
    sourcePath: "/Users/user/project", paths: { one: "/home/one/project", two: "/home/two/project" }
  } } } as unknown as Conversation;
  const one = conversationOnMachine(desktop, "one");
  assert.equal(desktop.repoPath, "/Users/user/project");
  assert.equal(one.repoPath, "/home/one/project");
  assert.equal(conversationOnMachine(one, "two").repoPath, "/home/two/project");
});


test("cancelling a queued project preserves the active copy and a later retry", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  let release!: () => void;
  let reached!: () => void;
  const copying = new Promise<void>(resolve => { reached = resolve; });
  const base = h.options.bootstrapProject;
  h.options.bootstrapProject = async (...args) => { reached(); await new Promise<void>(resolve => { release = resolve; }); return base(...args); };
  const first = h.service.prepareProject("machine-1", "/first");
  await copying;
  const controller = new AbortController();
  const second = h.service.prepareProject("machine-1", "/second", controller.signal);
  const cancelled = assert.rejects(second, /cancelled/);
  controller.abort(new Error("cancelled"));
  await cancelled;
  assert.equal(h.calls.filter(call => call === "project").length, 0);
  h.options.bootstrapProject = base;
  const third = h.service.prepareProject("machine-1", "/third");
  release();
  await Promise.all([first, third]);
  assert.deepEqual(await h.service.repositoryPaths("/second"), {});
  assert.ok((await h.service.repositoryPaths("/third"))["machine-1"]);
  assert.equal(h.calls.filter(call => call === "project").length, 2);
});

test("a cancelled copy which resolves late cannot publish a prepared project mapping", async () => {
  const h = harness(); await h.service.prepare(request, () => {});
  const controller = new AbortController();
  const base = h.options.bootstrapProject;
  h.options.bootstrapProject = async (...args) => { controller.abort(new Error("cancelled")); return base(...args); };
  await assert.rejects(h.service.prepareProject("machine-1", "/project", controller.signal), /cancelled/);
  assert.deepEqual(await h.service.repositoryPaths("/project"), {});
  assert.deepEqual(await new CloudRunPreparationService(h.options).repositoryPaths("/project"), {});
});


test("background preparation keeps a queryable result and reuses a connected prepared provider", async () => {
  const h = harness();
  const install = h.options.install;
  h.options.install = async (request, progress) => {
    const result = await install(request, progress);
    h.options.isConnected = () => true;
    h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", providers: [] };
    return result;
  };
  const snapshots: any[] = [];
  h.options.onProgress = snapshot => snapshots.push(snapshot);
  await h.service.prepare(request, () => {});
  assert.equal(h.service.snapshot(request)?.phase, "ready");
  assert.equal(h.service.snapshot(request)?.machine?.id, "machine-1");
  h.options.isConnected = () => true;
  h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", providers: [] };
  const before = h.calls.length;
  await h.service.prepare({ ...request, operationId: "reopen" }, () => {});
  assert.equal(h.calls.length, before);
  assert.ok(snapshots.some(snapshot => snapshot.phase === "preparing"));
  h.options.isConnected = () => false;
  h.failInstall();
  await assert.rejects(h.service.prepare({ ...request, operationId: "retry" }, () => {}), /Sign-in failed/);
  assert.equal(h.service.snapshot(request)?.phase, "error");
  assert.match(h.service.snapshot(request)?.message ?? "", /Sign-in failed/);
});


test("a cached Cloud result is not reused after the configured AWS instance changes", async () => {
  const h = harness();
  h.options.configuredInstanceId = async () => "i-abc";
  await h.service.prepare(request, () => {});
  h.options.isConnected = () => true;
  h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", providers: [] };
  h.options.configuredInstanceId = async () => "i-new";
  h.options.aws.status = async () => { throw new Error("new AWS instance unavailable"); };
  await assert.rejects(h.service.prepare(request, () => {}), /new AWS instance unavailable/);
  assert.equal(h.service.snapshot(request)?.phase, "error");
});

async function connectedHarness() {
  const h = harness();
  await h.service.prepare(request, () => {});
  h.options.isConnected = () => true;
  h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test",
    instanceId: "process-1", providers: [] };
  h.calls.length = 0;
  return { ...h, service: new CloudRunPreparationService(h.options) };
}

test("many members and configured/explicit aliases share AWS and profile work, with one check per provider", async () => {
  const h = await connectedHarness();
  const progress = new Set<string>();
  let statusChecks = 0;
  const status = h.options.aws.status;
  h.options.aws.status = async () => { statusChecks++; return status(); };
  const requests = Array.from({ length: 12 }, (_, i) => ({ operationId: `member-${i}`,
    provider: i % 2 ? "claude-code" as const : "codex-cli" as const, instanceId: i % 3 ? "i-abc" : undefined }));
  const results = await Promise.all(requests.map(item => h.service.prepare(item, p => progress.add(p.operationId))));
  assert.equal(new Set(results.map(item => item.machine.id)).size, 1);
  assert.equal(progress.size, requests.length);
  assert.equal(statusChecks, 1);
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli", "provider:claude-code"]);
  for (const item of requests) assert.equal(h.service.snapshot(item)?.phase, "ready");
  await Promise.all(requests.map(item => h.service.prepare(item, () => {})));
  assert.equal(statusChecks, 1);
  assert.equal(h.calls.length, 4);
});

test("provider failure reaches every same-provider waiter and a retry refreshes shared access once", async () => {
  const h = await connectedHarness();
  let fail = true;
  h.options.prepareProvider = async (_worker, provider) => {
    h.calls.push(`provider:${provider}`);
    if (fail) throw new Error("sign-in expired");
  };
  const failures = await Promise.allSettled([h.service.prepare(request, () => {}),
    h.service.prepare({ ...request, operationId: "alias", instanceId: "i-abc" }, () => {})]);
  assert.ok(failures.every(result => result.status === "rejected" && /sign-in expired/.test(result.reason.message)));
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
  assert.equal(h.service.snapshot(request)?.phase, "error");
  fail = false;
  await Promise.all([h.service.prepare(request, () => {}), h.service.prepare({ ...request, operationId: "retry" }, () => {})]);
  assert.deepEqual(h.calls.slice(3), ["access:i-abc", "profile", "provider:codex-cli"]);
});

test("a cancelled provider login preserves other ready members, including after its retry", async () => {
  const h = await connectedHarness();
  await h.service.prepare(request, () => {});
  const prepare = h.options.prepareProvider;
  h.options.prepareProvider = async () => { throw new Error("sign-in cancelled"); };
  const claude = { ...request, provider: "claude-code" as const };
  await assert.rejects(h.service.prepare(claude, () => {}), /sign-in cancelled/);
  await h.service.prepare({ ...request, instanceId: "i-abc" }, () => {});
  assert.deepEqual(h.calls, ["access:i-abc", "profile", "provider:codex-cli"]);
  h.options.prepareProvider = prepare;
  await h.service.prepare(claude, () => {});
  const before = h.calls.length;
  await h.service.prepare(request, () => {});
  assert.equal(h.calls.length, before);
  assert.deepEqual(h.calls.slice(3), ["access:i-abc", "profile", "provider:claude-code"]);
});

test("a failed profile save is not marked prepared and provider checks wait for the retry", async () => {
  const h = await connectedHarness();
  const prepare = h.options.prepareMachine;
  h.options.prepareMachine = async () => { throw new Error("profile not saved"); };
  await assert.rejects(h.service.prepare(request, () => {}), /profile not saved/);
  assert.deepEqual(h.calls, ["access:i-abc"]);
  h.options.prepareMachine = prepare;
  await h.service.prepare(request, () => {});
  assert.deepEqual(h.calls.slice(1), ["access:i-abc", "profile", "provider:codex-cli"]);
});

test("runtime restart, changed installation, disconnect and desktop restart invalidate prepared work", async () => {
  for (const change of ["runtime", "installation", "disconnect", "desktop"]) {
    const h = await connectedHarness();
    await h.service.prepare(request, () => {});
    h.calls.length = 0;
    if (change === "runtime") h.machines[0].lastHello!.instanceId = "process-2";
    if (change === "installation") h.installs[0].profileHome = "/home/ubuntu/changed/home";
    if (change === "disconnect") h.options.isConnected = () => false;
    const service = change === "desktop" ? new CloudRunPreparationService(h.options) : h.service;
    await service.prepare(request, () => {});
    assert.equal(h.calls.filter(call => call === "access:i-abc").length, 1, change);
    assert.ok(h.calls.some(call => call.startsWith(change === "disconnect" ? "install:" : "provider:")), change);
  }
});

test("queued configured selections resolve a changed instance again instead of reusing the old one", async () => {
  const h = await connectedHarness();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  h.options.prepareProvider = async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); };
  const first = h.service.prepare(request, () => {});
  await started;
  const queued = h.service.prepare({ ...request, provider: "claude-code" }, () => {});
  h.options.configuredInstanceId = async () => "i-new";
  const rejected = assert.rejects(queued, /different AWS instance/);
  release();
  await first;
  await rejected;
  await assert.rejects(h.service.prepare({ ...request, instanceId: "i-abc" }, () => {}), /different AWS instance/);
  assert.equal(h.calls.filter(call => call === "access:i-abc").length, 1);
});

test("Settings sets the machine's program up again without any provider, and leaves a connected current one running", async () => {
  // Settings → Machines → AWS instance → Diagnostics offers this when the program on the instance
  // is not connected, or could not take its automatic-stop key.
  const h = harness();
  await h.service.prepareRuntime();
  assert.doesNotMatch(h.installRequests[0].operationId, /^recovery-/, "a setup that did not ask the machine is not marked");
  assert.deepEqual(h.calls, ["access:i-abc", "enroll", "install:machine-1:undefined"], "an absent program is installed, no provider is checked");
  assert.equal(h.installRequests[0].requiredProvider, undefined);
  const connected = await connectedHarness();
  connected.calls.length = 0;
  await connected.service.prepareRuntime();
  assert.equal(connected.calls.some((call) => call.startsWith("install:")), false, "a connected program on this version is not reinstalled");
  assert.equal(connected.calls.some((call) => call.startsWith("provider:")), false);
  await connected.service.prepare(request, () => {});
  assert.ok(connected.calls.includes("provider:codex-cli"), "a member choosing Cloud run afterwards still gets its provider checked");
});

test("a program that crashed mid-turn is set up again once the machine said nothing runs", async () => {
  const h = harness();
  await h.service.prepareRuntime();
  h.installRequests.length = 0;
  h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "old", instanceId: "p", providers: [],
    activeRunIds: ["run-from-before-the-crash"] };
  await assert.rejects(h.service.prepareRuntime(), /Finish its current runs/, "without asking the machine, its last report holds");
  assert.equal(h.installRequests.length, 0);
  await h.service.prepareRuntime({ agentsChecked: true });
  assert.equal(h.installRequests.length, 1, "asked over SSH, the stale report no longer keeps the program down");
  assert.match(h.installRequests[0].operationId, /^recovery-/, "marked, so the drain refuses a program that came back meanwhile");
  assert.equal(h.installRequests[0].machineId, "machine-1", "the same machine is set up again, so a turn waiting on the server reaches it");
  h.options.isConnected = (machineId) => machineId === "machine-1";
  h.installRequests.length = 0;
  await new CloudRunPreparationService(h.options).prepareRuntime({ agentsChecked: true });
  assert.equal(h.installRequests.length, 0, "a program that came back meanwhile is not set up again; a version behind waits for the automatic update");
});

test("the app's own recovery never starts the instance or holds it to its configured size; the Settings button keeps its usual path", async () => {
  const h = harness();
  await h.service.prepareRuntime({ automatic: true });
  assert.equal(h.calls[0], "access:i-abc:no-start");
  h.calls.length = 0;
  await new CloudRunPreparationService(h.options).prepareRuntime({ agentsChecked: true, machineId: "machine-1" });
  assert.equal(h.calls[0], "access:i-abc", "a size the User must decide on is still offered by the button");
});

test("the machine that was asked is the one set up again, even beside another on the same instance", async () => {
  const h = harness();
  await h.service.prepareRuntime();
  h.machines.push({ id: "watched", name: "Cloud run", awsInstanceId: "i-abc", deviceId: "", pairingKey: "p", createdAt: "2026-09-11" });
  h.installs.push({ ...h.installs[0], machineId: "watched", installRoot: "/home/ubuntu/watched" });
  h.installRequests.length = 0;
  await h.service.prepareRuntime({ agentsChecked: true, machineId: "watched" });
  assert.deepEqual(h.installRequests.map((request) => request.machineId), ["watched"]);
  assert.equal(h.installRequests[0].installRoot, "/home/ubuntu/watched");
});

test("two requests to set the program up again run one setup, and a member's Cloud run waits for it", async () => {
  const h = harness();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const install = h.options.install;
  let connected = false;
  h.options.isConnected = () => connected;
  h.options.install = async (request, progress) => {
    await held;
    const result = await install(request, progress);
    // The program it installed connects, on this desktop's version.
    h.machines[0].lastHello = { deviceId: "cloud", machineName: "cloud", platform: "linux", appVersion: "test", instanceId: "p", providers: [] };
    connected = true;
    return result;
  };
  const service = new CloudRunPreparationService(h.options);
  const first = service.prepareRuntime();
  const second = service.prepareRuntime();
  const member = service.prepare(request, () => {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await Promise.all([first, second, member]);
  assert.equal(h.installRequests.length, 1, "one setup, however many asked");
  assert.ok(h.calls.includes("provider:codex-cli"), "the member still gets its provider checked");
});

test("setting the program up from Settings → Machines → AWS instance shows each of its steps, and a watcher that fails stops nothing", async () => {
  const h = harness();
  const seen: string[] = [];
  await h.service.prepareRuntime({ progress: (message) => { seen.push(message); } });
  assert.deepEqual(seen, ["Checking your AWS instance…", "Connecting to your AWS instance…", "Connected", "Cloud run is ready."]);
  // The watcher is gone once the setup ended, failed or not.
  const after = harness();
  after.failInstall();
  const failed: string[] = [];
  await assert.rejects(after.service.prepareRuntime({ progress: (message) => { failed.push(message); } }));
  const count = failed.length;
  after.allowInstall();
  await after.service.prepareRuntime();
  assert.equal(failed.length, count, "a later setup does not report to a finished one's watcher");
  const throwing = harness();
  await throwing.service.prepareRuntime({ progress: () => { throw new Error("window closed"); } });
  assert.ok(throwing.calls.includes("install:machine-1:undefined"));
});

function installedMachine(h: ReturnType<typeof harness>): void {
  h.machines.push({ id: "machine-1", name: "Cloud run", awsInstanceId: "i-abc", deviceId: "cloud", pairingKey: "p", createdAt: "now",
    lastHello: { appVersion: "test" } as MachineRecord["lastHello"] });
  h.installs.push({ machineId: "machine-1", target: { host: "198.51.100.8", hostKeyAlias: "accordagents-i-abc" }, installRoot: "/home/ubuntu/accordagents-home",
    userDataDir: "/home/ubuntu/accordagents-home/data", serviceName: "accordagents-home", serviceScope: "user" });
}

test("this computer out of its machine's room: the turn waits for the link, and the machine is not set up again for it", async () => {
  const h = harness();
  installedMachine(h);
  // Her desktop's own room link was down, the machine fine (2026-12-03).
  let linkUp = false, machineSeen = false;
  h.options.roomLinkDown = () => !linkUp;
  h.options.isConnected = () => machineSeen;
  h.options.waitForConnected = async () => { linkUp = true; machineSeen = true; return true; };
  const messages: string[] = [];
  const result = await new CloudRunPreparationService(h.options).prepare(request, (snapshot) => messages.push(snapshot.message));
  assert.equal(result.machine.id, "machine-1");
  assert.ok(!h.calls.some((call) => call.startsWith("install")), "not set up again");
  assert.ok(h.calls.includes("provider:codex-cli"));
  assert.ok(messages.includes("Waiting for your cloud machine to connect…"), "the existing waiting text");
});

test("a room link that stays down ends the turn's setup without touching the machine", async () => {
  const h = harness();
  installedMachine(h);
  h.options.roomLinkDown = () => true;
  h.options.roomLinkWaitMs = 60;
  h.options.waitForConnected = async (_id, timeoutMs) => { await new Promise((resolve) => setTimeout(resolve, Math.min(timeoutMs, 10))); return false; };
  await assert.rejects(new CloudRunPreparationService(h.options).prepare(request, () => {}), /cannot reach your cloud machine through your server/);
  assert.ok(!h.calls.some((call) => call.startsWith("install")), "nothing installed or restarted");
});

test("back in the room without the machine there: its program is set up again, as before", async () => {
  const h = harness();
  installedMachine(h);
  let linkUp = false;
  h.options.roomLinkDown = () => !linkUp;
  h.options.waitForConnected = async () => { linkUp = true; return false; };
  await new CloudRunPreparationService(h.options).prepare(request, () => {});
  assert.ok(h.calls.some((call) => call.startsWith("install:machine-1")), "a machine really absent is set up again");
});

test("an instance this turn started, with this computer's room link down, is waited for once, not twice", async () => {
  const { h, waits, service } = await stoppedSetUpMachine({ greets: false });
  h.options.roomLinkDown = () => true;
  await assert.rejects(service.prepare(request, () => {}, { startStopped: true }), /cannot reach your cloud machine through your server/);
  assert.deepEqual(waits, [STARTED_MACHINE_GREETING_WAIT_MS], "only the boot greeting wait");
  assert.ok(!h.calls.some((call) => call.startsWith("install")));
});

test("a machine this computer has no way into its room for (not set up with the server) is set up again at once, not waited for", async () => {
  const h = harness();
  installedMachine(h);
  let waits = 0;
  h.options.roomLinkDown = () => false;
  h.options.waitForConnected = async () => { waits += 1; return false; };
  await new CloudRunPreparationService(h.options).prepare(request, () => {});
  assert.equal(waits, 0, "no wait for a link that does not exist");
  assert.ok(h.calls.some((call) => call.startsWith("install:machine-1")));
});
