import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateRestartGate, type MembersWorkingAnswer, type UpdateRestartInfo } from "./appUpdater";

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function makeGate(options: {
  busy?: () => boolean;
  answer?: () => Promise<MembersWorkingAnswer>;
  promptChoice?: "restart" | "later";
  ensureLatest?: () => Promise<void>;
} = {}) {
  const log: string[] = [];
  const order: string[] = [];
  const listeners = new Set<() => void>();
  let busy = options.busy ?? (() => false);
  let quits = 0;
  let prompts = 0;
  let questions = 0;
  const gate = createUpdateRestartGate({
    isBusy: async () => busy(),
    onActivitySettled: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prompt: async () => { prompts += 1; order.push("prompt"); return options.promptChoice ?? "restart"; },
    confirmRestart: async () => { order.push("confirm"); return true; },
    ensureLatest: async () => { order.push("latest"); await options.ensureLatest?.(); },
    askMembersWorking: async () => { questions += 1; order.push("members"); return options.answer ? options.answer() : "restart-now"; },
    quitAndInstall: () => { quits += 1; order.push("quit"); },
    log: (event) => { log.push(event); },
    recheckIntervalMs: 60_000
  });
  return {
    gate, log, order,
    setBusy: (next: () => boolean) => { busy = next; },
    settle: async () => { for (const listener of [...listeners]) listener(); await tick(); },
    quits: () => quits,
    prompts: () => prompts,
    questions: () => questions
  };
}

const v1: UpdateRestartInfo = { releaseName: "AccordAgents v1.11.15-beta.2" };
const v2: UpdateRestartInfo = { releaseName: "AccordAgents v1.11.15-beta.3" };

test("the Update button with nobody working makes sure of the newest, asks about the terminal and restarts", async () => {
  const harness = makeGate({ promptChoice: "later" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(harness.prompts(), 1);
  harness.order.length = 0;
  // Later keeps the download: it still installs on quit, and the button
  // still offers it.
  assert.equal(harness.gate.pending(), undefined);
  assert.deepEqual(harness.gate.downloaded(), v1);
  assert.equal(await harness.gate.requestRestart(), "restarting");
  assert.deepEqual(harness.order, ["latest", "confirm", "quit"]);
  assert.equal(harness.questions(), 0, "nobody to ask about");
});

test("with members working the button asks first; Restart now stops them", async () => {
  const harness = makeGate({ busy: () => true, answer: async () => "restart-now" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(harness.prompts(), 0, "the window prompt waits for the members");
  assert.equal(await harness.gate.requestRestart(), "restarting");
  assert.deepEqual(harness.order, ["members", "latest", "confirm", "quit"]);
  harness.gate.dispose();
});

test("When they finish restarts by itself, with no further question, as soon as nothing runs", async () => {
  let working = true;
  const harness = makeGate({ busy: () => working, answer: async () => "when-finished" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(await harness.gate.requestRestart(), "waiting-for-members");
  assert.equal(harness.quits(), 0);
  await harness.settle();
  assert.equal(harness.quits(), 0, "still working");
  working = false;
  await harness.settle();
  assert.equal(harness.quits(), 1);
  assert.equal(harness.prompts(), 0, "the window prompt is not shown on top");
  assert.equal(harness.questions(), 1, "asked once");
  assert.deepEqual(harness.order, ["members", "latest", "confirm", "quit"]);
});

test("an unanswered members question changes nothing", async () => {
  const harness = makeGate({ busy: () => true, answer: async () => "unanswered" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(await harness.gate.requestRestart(), "unanswered");
  assert.equal(harness.quits(), 0);
  assert.ok(!harness.log.includes("app-update-restart-when-idle"));
  harness.gate.dispose();
});

test("a member who starts while the newer release downloads is asked about before the restart", async () => {
  let working = false;
  const harness = makeGate({ busy: () => working, answer: async () => "when-finished", ensureLatest: async () => { working = true; }, promptChoice: "later" });
  harness.gate.onDownloaded(v1);
  await tick();
  harness.order.length = 0;
  working = false;
  assert.equal(await harness.gate.requestRestart(), "waiting-for-members");
  assert.equal(harness.quits(), 0, "never restarted underneath the member");
  assert.deepEqual(harness.order, ["latest", "confirm", "members"]);
  harness.gate.dispose();
});

test("the window's Restart installs the newest: a newer download during the check asks nothing more", async () => {
  let gateRef: ReturnType<typeof createUpdateRestartGate> | undefined;
  const harness = makeGate({ ensureLatest: async () => { gateRef?.onDownloaded(v2); await tick(); } });
  gateRef = harness.gate;
  harness.gate.onDownloaded(v1);
  await tick(20);
  assert.equal(harness.prompts(), 1, "one prompt, not a second one for the newer download");
  assert.equal(harness.quits(), 1);
  assert.deepEqual(harness.order, ["prompt", "latest", "confirm", "quit"]);
  assert.deepEqual(harness.gate.downloaded(), v2);
});

test("the button does nothing while a restart is already under way, or with nothing downloaded", async () => {
  let release!: () => void;
  const harness = makeGate({ ensureLatest: () => new Promise<void>((resolve) => { release = resolve; }), promptChoice: "later" });
  assert.equal(await harness.gate.requestRestart(), "nothing-downloaded");
  harness.gate.onDownloaded(v1);
  await tick();
  const first = harness.gate.requestRestart();
  await tick();
  assert.equal(await harness.gate.requestRestart(), "in-progress");
  release();
  assert.equal(await first, "restarting");
  assert.equal(harness.quits(), 1);
});

test("a channel change during the restart's check drops the restart", async () => {
  let release!: () => void;
  const harness = makeGate({ ensureLatest: () => new Promise<void>((resolve) => { release = resolve; }), promptChoice: "later" });
  harness.gate.onDownloaded(v1);
  await tick();
  const restarting = harness.gate.requestRestart();
  await tick();
  harness.gate.forget();
  release();
  assert.equal(await restarting, "nothing-downloaded");
  assert.equal(harness.quits(), 0);
  assert.equal(harness.gate.downloaded(), undefined);
});

test("Restart now stops members but never a machine being installed: the restart waits for that", async () => {
  let installing = true;
  const log: string[] = [];
  const listeners = new Set<() => void>();
  let quits = 0;
  const gate = createUpdateRestartGate({
    isBusy: async () => true,
    membersWorking: async () => true,
    nonMemberWork: () => installing,
    onActivitySettled: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prompt: async () => "later",
    askMembersWorking: async () => "restart-now",
    quitAndInstall: () => { quits += 1; },
    log: (event) => { log.push(event); },
    recheckIntervalMs: 60_000
  });
  gate.onDownloaded(v1);
  await tick();
  assert.equal(await gate.requestRestart(), "waiting-for-members");
  assert.equal(quits, 0, "the install goes on");
  installing = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(quits, 1, "restarted once the install ended, members working or not");
});

test("with only a machine install running the button asks nothing about members and waits for it", async () => {
  let installing = true;
  let questions = 0;
  const listeners = new Set<() => void>();
  let quits = 0;
  const gate = createUpdateRestartGate({
    isBusy: async () => installing,
    membersWorking: async () => false,
    nonMemberWork: () => installing,
    onActivitySettled: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prompt: async () => "later",
    askMembersWorking: async () => { questions += 1; return "restart-now"; },
    quitAndInstall: () => { quits += 1; },
    log: () => undefined,
    recheckIntervalMs: 60_000
  });
  gate.onDownloaded(v1);
  await tick();
  assert.equal(await gate.requestRestart(), "waiting-for-members");
  assert.equal(questions, 0);
  installing = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(quits, 1);
});

test("a newer release downloaded during an unanswered button question is asked about at the next quiet moment", async () => {
  let gateRef: ReturnType<typeof createUpdateRestartGate> | undefined;
  let working = true;
  const listeners = new Set<() => void>();
  let prompts = 0;
  const gate = createUpdateRestartGate({
    isBusy: async () => working,
    onActivitySettled: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prompt: async () => { prompts += 1; return "later"; },
    askMembersWorking: async () => { gateRef?.onDownloaded(v2); return "unanswered"; },
    quitAndInstall: () => undefined,
    log: () => undefined,
    recheckIntervalMs: 60_000
  });
  gateRef = gate;
  gate.onDownloaded(v1);
  await tick();
  assert.equal(await gate.requestRestart(), "unanswered");
  assert.ok(listeners.size > 0, "watching for a quiet moment");
  working = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(prompts, 1, "the newer release is offered");
  gate.dispose();
});

test("a Restart now held by a machine install asks again before stopping members once the install ends", async () => {
  let installing = true;
  const answers: MembersWorkingAnswer[] = ["restart-now", "when-finished"];
  const listeners = new Set<() => void>();
  let quits = 0;
  let questions = 0;
  let working = true;
  const gate = createUpdateRestartGate({
    isBusy: async () => installing || working,
    membersWorking: async () => working,
    nonMemberWork: () => installing,
    onActivitySettled: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prompt: async () => "later",
    confirmRestart: async () => true,
    askMembersWorking: async () => { questions += 1; return answers.shift() ?? "unanswered"; },
    quitAndInstall: () => { quits += 1; },
    log: () => undefined,
    recheckIntervalMs: 60_000
  });
  gate.onDownloaded(v1);
  await tick();
  assert.equal(await gate.requestRestart(), "waiting-for-members");
  installing = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(questions, 2, "asked again: the turns running now are not the ones she answered about");
  assert.equal(quits, 0, "she chose to wait this time");
  working = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(quits, 1);
  assert.equal(questions, 2);
});
