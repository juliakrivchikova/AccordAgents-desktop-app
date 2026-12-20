import assert from "node:assert/strict";
import test from "node:test";
import { CloudRunPreparationService, InstanceNotRunningError } from "./cloudRunPreparation";
import { conversationOnMachine } from "../../shared/machineRepository";
import type { Conversation } from "../../shared/types";
import type { MachineRecord } from "../../shared/machineLink";
import type { MachineInstallRecord } from "../../shared/machineInstall";
import type { CloudRunPreparationProgress } from "../../shared/cloudRunPreparation";

// Selecting Cloud run, and a member's turn, prepare the configured
// instance's machine through the User's server (agreement «единый механизм
// обслуживания машин через сервер», 2.10): nothing here reaches a machine
// over SSH.

const MACHINE = { id: "machine-1", name: "AWS", awsInstanceId: "i-abc", deviceId: "device-1", pairingKey: "", createdAt: "2026-12-19" } as MachineRecord;

function harness() {
  // This computer installed machine-1 over SSH with an earlier version: its
  // record keeps the project copies.
  const installs: MachineInstallRecord[] = [{ machineId: "machine-1", target: { host: "198.51.100.8", user: "ubuntu" },
    installRoot: "/home/ubuntu/accordagents-machine", userDataDir: "/home/ubuntu/accordagents-machine/data", serviceName: "accordagents-machine", serviceScope: "user" }];
  const copies: Record<string, Record<string, string>> = {};
  const calls: string[] = [];
  let failSave = false;
  let machine: MachineRecord | undefined = MACHINE;
  let joinFailure: Error | undefined;
  const options: ConstructorParameters<typeof CloudRunPreparationService>[0] = {
    configuredInstanceId: async () => "i-abc",
    listInstalls: async () => installs,
    copiesThroughServer: (machineId) => machineId === "machine-joined",
    listCopies: async () => structuredClone(copies),
    saveCopies: async (machineId, projects) => { copies[machineId] = { ...projects }; },
    joined: async ({ provider, startStopped }, report) => {
      calls.push(`joined:${provider}${startStopped ? ":start" : ""}`);
      report({ message: "Checking Codex sign-in…" });
      if (joinFailure) throw joinFailure;
      return machine;
    },
    bootstrapProject: async () => {
      calls.push("project");
      return { inspection: { path: "/home/ubuntu/project/repo", state: "dirty", worktrees: ["../feature"], dirtyPaths: ["work.ts"] }, action: "refused", message: "Existing changes kept" };
    },
    saveInstall: async record => {
      if (failSave) throw new Error("disk unavailable");
      installs.splice(installs.findIndex(item => item.machineId === record.machineId), 1, record);
    }
  };
  return { options, installs, copies, calls, service: new CloudRunPreparationService(options),
    failSave: () => { failSave = true; }, allowSave: () => { failSave = false; },
    noInstance: () => { machine = undefined; }, failJoin: (error: Error) => { joinFailure = error; } };
}
const request = { operationId: "one", provider: "codex-cli" as const };

test("selecting Cloud prepares the configured instance's machine through the server and leaves a stopped instance as it is", async () => {
  const h = harness();
  const progress: CloudRunPreparationProgress[] = [];
  const result = await h.service.prepare(request, (snapshot) => progress.push(snapshot));
  assert.equal(result.machine?.id, "machine-1");
  assert.deepEqual(h.calls, ["joined:codex-cli"]);
  assert.deepEqual(progress.map((item) => item.message), ["Checking Codex sign-in…", "Cloud run is ready."]);
  assert.equal(h.service.snapshot(request)?.phase, "ready");
  assert.equal(h.service.snapshot(request)?.machine?.id, "machine-1");
});

test("a member's turn may start a stopped instance", async () => {
  const h = harness();
  await h.service.prepare({ ...request, provider: "claude-code" }, () => undefined, { startStopped: true });
  assert.deepEqual(h.calls, ["joined:claude-code:start"]);
});

test("a machine of another instance, an instance not set up, a failure and an unknown provider each end with a message", async () => {
  const other = harness();
  await assert.rejects(other.service.prepare({ ...request, instanceId: "i-other" }, () => undefined), /different AWS instance/);
  assert.deepEqual(other.calls, [], "nothing is asked of the machine");
  assert.equal(other.service.snapshot({ ...request, instanceId: "i-other" })?.phase, "error");

  const none = harness();
  none.noInstance();
  await assert.rejects(none.service.prepare(request, () => undefined), /Set up your AWS instance in Settings/);
  assert.equal(none.service.snapshot(request)?.phase, "error");

  const failing = harness();
  failing.failJoin(new Error("Codex is not signed in on your cloud machine."));
  await assert.rejects(failing.service.prepare(request, () => undefined), /not signed in/);
  assert.equal(failing.service.snapshot(request)?.message, "Codex is not signed in on your cloud machine.");

  const unknown = harness();
  await assert.rejects(unknown.service.prepare({ operationId: "x", provider: "other" as never }, () => undefined), /supported provider/);
  await assert.rejects(unknown.service.prepare({ operationId: " ", provider: "codex-cli" }, () => undefined), /supported provider/);
  assert.deepEqual(unknown.calls, []);
});

test("preparations run one at a time: the same provider joins the running one, another provider waits for it", async () => {
  const h = harness();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const joined = h.options.joined;
  const service = new CloudRunPreparationService({ ...h.options, joined: async (asked, report) => {
    if (h.calls.length === 0) {
      h.calls.push(`joined:${asked.provider}`);
      report({ message: "Installing Codex…" });
      await gate;
      return MACHINE;
    }
    return joined(asked, report);
  } });
  const heard = { first: [] as string[], second: [] as string[], other: [] as string[] };
  const first = service.prepare(request, (snapshot) => heard.first.push(snapshot.message));
  await new Promise((resolve) => setImmediate(resolve));
  const second = service.prepare({ ...request, operationId: "two" }, (snapshot) => heard.second.push(snapshot.message));
  const other = service.prepare({ operationId: "three", provider: "claude-code" }, (snapshot) => heard.other.push(snapshot.message));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.calls, ["joined:codex-cli"], "nothing else runs while the first preparation does");
  release();
  assert.equal((await first).machine?.id, "machine-1");
  assert.equal((await second).machine?.id, "machine-1");
  await other;
  assert.deepEqual(h.calls, ["joined:codex-cli", "joined:claude-code"]);
  assert.deepEqual(heard.second, ["Installing Codex…", "Cloud run is ready."], "a joining caller hears the running preparation");
  assert.deepEqual(heard.other, ["Waiting for the other cloud setup to finish…", "Checking Codex sign-in…", "Cloud run is ready."]);
});

test("a member's turn that joined a selection's preparation stopped at the stopped instance starts the instance itself", async () => {
  const h = harness();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const service = new CloudRunPreparationService({ ...h.options, joined: async ({ provider, startStopped }) => {
    h.calls.push(`joined:${provider}${startStopped ? ":start" : ""}`);
    if (startStopped) return MACHINE;
    await gate;
    throw new InstanceNotRunningError("The instance is stopped.", true);
  } });
  const selection = service.prepare(request, () => undefined);
  await new Promise((resolve) => setImmediate(resolve));
  const turn = service.prepare({ ...request, operationId: "turn" }, () => undefined, { startStopped: true });
  release();
  await assert.rejects(selection, /stopped/);
  assert.equal((await turn).machine?.id, "machine-1");
  assert.deepEqual(h.calls, ["joined:codex-cli", "joined:codex-cli:start"]);
});

test("a machine that joined by itself gets its project copies through the server, recorded apart from install records", async () => {
  const h = harness();
  h.options.bootstrapProject = async (machineId, localPath) => {
    h.calls.push(`project:${machineId}:${localPath}`);
    return { inspection: { path: "/home/ubuntu/accordagents-y/workspace/mirrors/app/repo", state: "clean", dirtyPaths: [], worktrees: [] }, action: "created", message: "Copied" };
  };
  await h.service.prepareProject("machine-joined", "/Users/user/app");
  await h.service.prepareProject("machine-joined", "/Users/user/app");
  assert.deepEqual(h.calls, ["project:machine-joined:/Users/user/app"]);
  assert.deepEqual(h.copies, { "machine-joined": { "/Users/user/app": "/home/ubuntu/accordagents-y/workspace/mirrors/app/repo" } });
  assert.deepEqual(await new CloudRunPreparationService(h.options).machineProjects("machine-joined"), h.copies["machine-joined"], "kept across a restart");
  // A machine set up by hand, neither installed here nor taking copies, keeps its own path.
  await h.service.prepareProject("machine-manual", "/Users/user/app");
  assert.equal(h.calls.length, 1);
  assert.deepEqual(await h.service.forgetRemovedCopies(["/home/ubuntu/accordagents-y/workspace/mirrors/app"]), [{ machineId: "machine-joined", localPath: "/Users/user/app" }]);
  assert.deepEqual(h.copies["machine-joined"], {});
});

test("project setup keeps a dirty remote checkout and persists its actual path once", async () => {
  const h = harness();
  await Promise.all([h.service.prepareProject("machine-1", "/Users/user/project"), h.service.prepareProject("machine-1", "/Users/user/project")]);
  assert.equal(h.calls.filter(call => call === "project").length, 1);
  const restarted = new CloudRunPreparationService(h.options);
  await restarted.prepareProject("machine-1", "/Users/user/project");
  assert.equal(h.calls.filter(call => call === "project").length, 1);
  assert.deepEqual(await restarted.repositoryPaths("/Users/user/project"), { "machine-1": "/home/ubuntu/project/repo" });
});

test("a refused project record is not treated as prepared and can be retried", async () => {
  const h = harness(); h.failSave();
  await assert.rejects(h.service.prepareProject("machine-1", "/Users/user/project"), /disk unavailable/);
  assert.deepEqual(await h.service.repositoryPaths("/Users/user/project"), {});
  h.allowSave(); await h.service.prepareProject("machine-1", "/Users/user/project");
  assert.equal(h.calls.filter(call => call === "project").length, 2);
});

test("a non-git project folder uses the machine's copy and persists its path", async () => {
  const h = harness();
  h.options.bootstrapProject = async () => ({ inspection: { path: "/home/ubuntu/notes", state: "directory", dirtyPaths: [], worktrees: [] },
    action: "created", message: "Copied" });
  await h.service.prepareProject("machine-1", "/Users/user/notes");
  assert.deepEqual(await h.service.repositoryPaths("/Users/user/notes"), { "machine-1": "/home/ubuntu/notes" });
});

test("a project copy deleted on the instance is forgotten, so the next turn copies it again", async () => {
  const h = harness();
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
  const h = harness();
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
  const h = harness();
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
  const h = harness();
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
  const h = harness();
  const controller = new AbortController();
  const base = h.options.bootstrapProject;
  h.options.bootstrapProject = async (...args) => { controller.abort(new Error("cancelled")); return base(...args); };
  await assert.rejects(h.service.prepareProject("machine-1", "/project", controller.signal), /cancelled/);
  assert.deepEqual(await h.service.repositoryPaths("/project"), {});
  assert.deepEqual(await new CloudRunPreparationService(h.options).repositoryPaths("/project"), {});
});
