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

test("with members working the button makes sure of the newest, then asks; Restart now stops them", async () => {
  const harness = makeGate({ busy: () => true, answer: async () => "restart-now" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(harness.prompts(), 0, "the window prompt waits for the members");
  assert.equal(await harness.gate.requestRestart(), "restarting");
  // Asked after the (possibly long) download of a newer release, so Restart
  // now stops the members she was told about, not ones that started during
  // it (review, 2026-11-30).
  assert.deepEqual(harness.order, ["latest", "members", "confirm", "quit"]);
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
  // The newest again when they finish: a newer release may have come out.
  assert.deepEqual(harness.order, ["latest", "members", "latest", "confirm", "quit"]);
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
  assert.deepEqual(harness.order, ["latest", "members"]);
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

test("a click while a machine is being installed never quits under the install: it restarts, unasked, once nothing runs", async () => {
  let installing = true;
  let working = true;
  const listeners = new Set<() => void>();
  let quits = 0;
  let questions = 0;
  const gate = createUpdateRestartGate({
    isBusy: async () => installing || working,
    membersWorking: async () => working,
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
  assert.equal(quits, 0, "the install goes on");
  installing = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(quits, 0, "a member still works");
  working = false;
  for (const listener of [...listeners]) listener();
  await tick();
  assert.equal(quits, 1);
  assert.equal(questions, 0, "Restart now could not stop the install, so it is not offered");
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

test("while a Beta updates switch waits, nothing is offered, asked or installed; undone, all is as it was", async () => {
  let working = true;
  let release!: (answer: MembersWorkingAnswer) => void;
  const harness = makeGate({ busy: () => working, answer: () => new Promise<MembersWorkingAnswer>((resolve) => { release = resolve; }) });
  harness.gate.onDownloaded(v1);
  await tick();
  const asked = harness.gate.requestRestart();
  await tick();
  harness.gate.suspend();
  assert.equal(harness.gate.downloaded(), undefined, "the button hides");
  release("when-finished");
  assert.equal(await asked, "nothing-downloaded", "an answer given meanwhile arms nothing");
  assert.equal(await harness.gate.requestRestart(), "nothing-downloaded");
  working = false;
  await harness.settle();
  assert.equal(harness.quits(), 0);
  assert.equal(harness.prompts(), 0);
  harness.gate.resume();
  await tick();
  assert.deepEqual(harness.gate.downloaded(), v1);
  assert.equal(harness.prompts(), 1, "the pending update is asked about again");
});

test("a switch that takes effect drops the old download and any When they finish", async () => {
  let working = true;
  const harness = makeGate({ busy: () => working, answer: async () => "when-finished" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(await harness.gate.requestRestart(), "waiting-for-members");
  harness.gate.suspend();
  harness.gate.forget();
  working = false;
  await harness.settle();
  harness.gate.onDownloaded(v2);
  await tick();
  assert.equal(harness.quits(), 1, "the new channel's release goes through the prompt");
  assert.equal(harness.prompts(), 1);
});

test("a restart held by a machine install goes ahead within moments of it ending, also after a switch was undone", async () => {
  let installing = true;
  let quits = 0;
  const gate = createUpdateRestartGate({
    isBusy: async () => installing,
    membersWorking: async () => false,
    nonMemberWork: () => installing,
    onActivitySettled: () => () => undefined,
    prompt: async () => "later",
    quitAndInstall: () => { quits += 1; },
    log: () => undefined,
    recheckIntervalMs: 60_000,
    installWatchMs: 10
  });
  gate.onDownloaded(v1);
  await tick();
  assert.equal(await gate.requestRestart(), "waiting-for-members");
  gate.suspend();
  gate.resume();
  installing = false;
  await tick(50);
  assert.equal(quits, 1, "no activity event needed");
});

test("a download deleted from disk hides the update until the next one lands, and a When they finish still holds", async () => {
  let working = true;
  const harness = makeGate({ busy: () => working, answer: async () => "when-finished" });
  harness.gate.onDownloaded(v1);
  await tick();
  assert.equal(await harness.gate.requestRestart(), "waiting-for-members");
  harness.gate.downloadGone();
  assert.equal(harness.gate.downloaded(), undefined, "the button hides");
  working = false;
  await harness.settle();
  assert.equal(harness.quits(), 0, "nothing to install");
  assert.equal(await harness.gate.requestRestart(), "nothing-downloaded");
  harness.gate.onDownloaded(v2);
  await tick(20);
  assert.equal(harness.quits(), 1, "the newer one installs as she asked, when they finished");
  assert.equal(harness.prompts(), 0, "not asked again");
});
