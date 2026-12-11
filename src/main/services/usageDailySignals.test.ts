import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChatMessage, ChatParticipant, Conversation } from "../../shared/types";
import { scrubUsageLog } from "../../shared/crashReportPrivacy";
import type { UsageDailyActivity, UsageSignalAttributes, UsageSignalName } from "../../shared/usageSignals";
import { USAGE_INTERRUPTED_REPLY_TEXT } from "../../shared/usageTurns";
import { INTERRUPTED_REPLY_TEXT } from "./chat/runs/interruptions";
import { StorageService } from "./storage";
import { USAGE_SWEPT_TURN_GRACE_MS, usageDailyActivity } from "./usageDailyActivity";
import { USAGE_DAILY_RETRY_MS } from "./usageDailySignals";
import { firstTurnWaitingMarksMs, usageProgressShowsOutput, usageTurnWaitingFor } from "./usageFirstTurnLive";
import { USAGE_MILESTONES_FILE, UsageMilestones, type UsageMilestonesOptions } from "./usageMilestones";

interface Sent {
  name: UsageSignalName;
  attributes: UsageSignalAttributes;
}

const FACTS = { os: "win" as const, appVersion: "1.11.19", locale: "en-IN", teamDevice: false };
const EMPTY_DAILY: UsageDailyActivity = {
  user_messages: "0", chats_active: "0", replies: "0", turns_failed: "0", turns_stopped: "0", turns_interrupted: "0",
  failure_kinds: "none", providers_replied: "none", failures_by_provider: "none"
};
const INSTALL = "2026-12-04T12:59:57.000Z";

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "accord-usage-daily-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function harness(dir: string, clock: { now: Date }, overrides: Partial<UsageMilestonesOptions> = {}) {
  const dailies: Sent[] = [];
  const turns: Sent[] = [];
  const waits: Sent[] = [];
  const reads: Array<{ since: string; until: string }> = [];
  let reportsOn = true;
  let quitting = false;
  let delivered = true;
  let inFront = false;
  const flushes: number[] = [];
  const milestones = new UsageMilestones({
    userDataDir: dir,
    profileUsedBefore: false,
    send: (name, attributes) => {
      if (!reportsOn) return false;
      // Every signal goes out only as the privacy rules let it.
      const scrubbed = scrubUsageLog({ level: "info", message: name, attributes });
      assert.ok(scrubbed, `${name} passes the privacy rules`);
      assert.deepEqual(scrubbed.attributes, attributes, `${name}: nothing it carries is dropped by the privacy rules`);
      if (name === "daily_active") dailies.push({ name, attributes });
      if (name === "first_turn_outcome") turns.push({ name, attributes });
      if (name === "first_turn_waiting") waits.push({ name, attributes });
      return true;
    },
    flush: async (timeoutMs) => {
      flushes.push(timeoutMs);
      return delivered;
    },
    windowInFront: () => inFront,
    installFacts: () => FACTS,
    readHistory: async () => ({ hasChat: false, families: [], mixedFamilies: false, accordStarted: false, accordSigned: false, hasMachine: false }),
    readFeatureHistory: async () => { throw new Error("a new installation has no feature history to read"); },
    readDocuments: async () => ({ started: false, signed: false, plain: false }),
    readWeeklySnapshot: async (week) => ({
      week, members_total: "0", max_members_in_chat: "0", chats_with_2plus_members: "0", distinct_roles_in_use: 0,
      custom_roles_count: 0, builtin_roles_in_use: "none", chats_sessions_view_active: "0", chats_classic_view_active: "0"
    }),
    readDailyActivity: async (since, until) => {
      reads.push({ since, until });
      return EMPTY_DAILY;
    },
    quitting: () => quitting,
    now: () => clock.now,
    ...overrides
  });
  return {
    milestones, dailies, turns, waits, reads, flushes,
    setReportsOn: (on: boolean) => { reportsOn = on; },
    setQuitting: (on: boolean) => { quitting = on; },
    setDelivered: (on: boolean) => { delivered = on; },
    setInFront: (on: boolean) => { inFront = on; }
  };
}

const MAIN = { id: "main-1", handle: "main", roleConfigId: "main-session", kind: "claude-code" } as ChatParticipant;
const ASSISTANT = { id: "assistant-1", handle: "assistant", roleConfigId: "administrator", kind: "claude-code" } as ChatParticipant;
const ON_MACHINE = { id: "cloud-1", handle: "cloud", roleConfigId: "generic-participant", kind: "codex-cli", homeMachineId: "m-1" } as ChatParticipant;

function chat(messages: ChatMessage[], participants: ChatParticipant[] = [MAIN], metadata: Record<string, unknown> = {}): Conversation {
  return {
    id: "chat-1", kind: "chat", title: "t", createdAt: "2026-12-04T13:21:44.000Z", updatedAt: "2026-12-04T13:21:44.000Z",
    findings: [], metadata: { participants, ...metadata } as Conversation["metadata"], messages
  };
}

function userMessage(id: string, createdAt: string): ChatMessage {
  return { id, role: "user", content: "hello", createdAt, status: "done" };
}

function reply(id: string, source: string, patch: Partial<ChatMessage> = {}, metadata: Record<string, unknown> = {}): ChatMessage {
  return {
    id, role: "participant", participantId: "main-1", content: "", createdAt: "2026-12-04T13:21:45.000Z", status: "pending",
    ...patch, metadata: { sourceMessageId: source, ...metadata } as ChatMessage["metadata"]
  };
}

/** One update of a chat: its messages as the window carries them. */
function observe(milestones: UsageMilestones, messages: ChatMessage[], participants?: ChatParticipant[], metadata?: Record<string, unknown>): void {
  const conversation = chat(messages, participants, metadata);
  milestones.observeConversation(conversation, messages);
}

/** A card of a member's waiting for the User. */
function card(id: string, participantId: string, createdAt: string, request: Record<string, unknown>, patch: Record<string, unknown> = {}) {
  return { id, conversationId: "chat-1", requesterParticipantId: participantId, toolName: "app_tool_permission", status: "pending", createdAt, request, ...patch };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the interrupted reply's text is the chat's own", () => {
  assert.equal(USAGE_INTERRUPTED_REPLY_TEXT, INTERRUPTED_REPLY_TEXT);
});

test("daily: one signal per UTC day of use, counting what happened since the one before", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date(INSTALL) };
    const { milestones, dailies, reads } = harness(dir, clock);
    await milestones.start();
    assert.equal(dailies.length, 1, "the launch is the day's use");
    assert.equal(dailies[0].attributes.day, "2026-12-04");
    assert.equal(dailies[0].attributes.days_since_last_active, "0", "none before");
    assert.equal(dailies[0].attributes.team_device, false);
    assert.equal(dailies[0].attributes.app_version, "1.11.19");

    clock.now = new Date("2026-12-04T22:00:00.000Z");
    await milestones.noteUse();
    assert.equal(dailies.length, 1, "the same day: nothing more");

    // The window comes to the front after midnight UTC, the app never closed.
    clock.now = new Date("2026-12-05T08:00:00.000Z");
    await milestones.noteUse();
    assert.equal(dailies.length, 2);
    assert.equal(dailies[1].attributes.day, "2026-12-05");
    assert.equal(dailies[1].attributes.days_since_last_active, "1");
    // The first counted nothing (it ended before counting began): from where
    // counting began (a minute before the first launch), to a little before now.
    assert.deepEqual(reads[1], { since: "2026-12-04T12:58:57.000Z", until: "2026-12-05T07:50:00.000Z" });

    // Back after a week, in a new launch: the record says when the last went.
    clock.now = new Date("2026-12-12T10:00:00.000Z");
    const again = harness(dir, clock);
    await again.milestones.start();
    assert.equal(again.dailies.length, 1);
    assert.equal(again.dailies[0].attributes.days_since_last_active, "6-10");
    assert.equal(again.reads[0].since, "2026-12-05T07:50:00.000Z", "where the one before stopped counting");
    const record = JSON.parse(await readFile(path.join(dir, USAGE_MILESTONES_FILE), "utf8"));
    assert.equal(record.dailyDay, "2026-12-12");
  });
});

test("daily: a User message on a new day counts as use, even with the window behind", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date(INSTALL) };
    const { milestones, dailies } = harness(dir, clock);
    await milestones.start();
    clock.now = new Date("2026-12-05T09:00:00.000Z");
    // An old message in the update window says nothing about today.
    observe(milestones, [userMessage("old", "2026-12-04T20:00:00.000Z")]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(dailies.length, 1);
    observe(milestones, [userMessage("today", "2026-12-05T08:59:00.000Z")]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(dailies.length, 2);
    assert.equal(dailies[1].attributes.day, "2026-12-05");
  });
});

test("daily: with reports off nothing is sent or recorded, and nothing from while they were off is counted", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date(INSTALL) };
    const first = harness(dir, clock);
    first.setReportsOn(false);
    await first.milestones.start();
    assert.equal(first.dailies.length, 0, "first_launch never went: no state, nothing at all");

    first.setReportsOn(true);
    const second = harness(dir, clock);
    await second.milestones.start();
    assert.equal(second.dailies.length, 1);
    // The User turns reports off; back on two days later.
    second.milestones.pause();
    clock.now = new Date("2026-12-06T10:00:00.000Z");
    await second.milestones.noteUse();
    assert.equal(second.dailies.length, 1, "paused: nothing");
    const third = harness(dir, clock);
    await third.milestones.start();
    assert.equal(third.dailies.length, 1);
    assert.equal(third.reads[0].since, "2026-12-06T10:00:00.000Z", "counted from when reports came back on");
  });
});

test("daily: a period that cannot be read is tried again after a pause, not on every chat update", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date(INSTALL) };
    let reads = 0;
    let failing = true;
    const { milestones, dailies } = harness(dir, clock, {
      readDailyActivity: async () => {
        reads += 1;
        if (failing) throw new Error("sqlite3 timed out after 10000ms");
        return EMPTY_DAILY;
      }
    });
    await milestones.start();
    assert.equal(reads, 1);
    assert.equal(dailies.length, 0);
    // A member streams its reply: an update every moment, each with the
    // User's message of today.
    for (let second = 1; second <= 20; second += 1) {
      clock.now = new Date(Date.parse(INSTALL) + second * 1000);
      observe(milestones, [userMessage("u-1", INSTALL)]);
      await milestones.noteUse();
    }
    assert.equal(reads, 1, "no read again during the pause");
    failing = false;
    clock.now = new Date(Date.parse(INSTALL) + USAGE_DAILY_RETRY_MS);
    await milestones.noteUse();
    assert.equal(reads, 2);
    assert.equal(dailies.length, 1);
  });
});

test("first turns: a failure says its class and the turn's length, up to three before the first reply", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const { milestones, turns } = harness(dir, clock);
    await milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(milestones, [hello, reply("r-1", "u-1")]);
    assert.equal(turns.length, 0, "running: nothing yet");
    clock.now = new Date("2026-12-04T13:21:47.000Z");
    observe(milestones, [hello, reply("r-1", "u-1", { status: "error", content: "@main stopped before it returned a response: The command line is too long." }, { workedMs: 2_500 })]);
    assert.equal(turns.length, 1);
    assert.deepEqual(
      { outcome: turns[0].attributes.turn_outcome, kind: turns[0].attributes.failure_kind, duration: turns[0].attributes.turn_duration, attempt: turns[0].attributes.attempt, family: turns[0].attributes.provider_family },
      { outcome: "failed", kind: "cli_exit", duration: "<10s", attempt: 1, family: "claude-code" }
    );
    // The same reply again in a later window: once.
    observe(milestones, [hello, reply("r-1", "u-1", { status: "error", content: "x" })]);
    assert.equal(turns.length, 1);

    // Tried again: stopped, then failed for sign-in, then a fourth that is not told.
    observe(milestones, [userMessage("u-2", "2026-12-04T13:22:00.000Z"), reply("r-2", "u-2", { status: "error", content: "@main stopped by user.", createdAt: "2026-12-04T13:22:00.000Z" }, { terminalReason: "user-stopped" })]);
    observe(milestones, [userMessage("u-3", "2026-12-04T13:23:00.000Z"), reply("r-3", "u-3", { status: "error", content: "Invalid API key · Please run /login", createdAt: "2026-12-04T13:23:00.000Z" })]);
    observe(milestones, [userMessage("u-4", "2026-12-04T13:24:00.000Z"), reply("r-4", "u-4", { status: "error", content: "timed out after 1000ms", createdAt: "2026-12-04T13:24:00.000Z" })]);
    assert.deepEqual(turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome, turn.attributes.failure_kind]), [
      [1, "failed", "cli_exit"], [2, "stopped", undefined], [3, "failed", "sign_in"]
    ]);
  });
});

test("first turns: the first reply is told and ends them; replies to members and copied history are not turns", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const { milestones, turns } = harness(dir, clock);
    await milestones.start();
    // A reply from before this installation (copied from the User's server).
    observe(milestones, [userMessage("old-u", "2026-11-01T10:00:00.000Z"), reply("old-r", "old-u", { status: "error", content: "x", createdAt: "2026-11-01T10:00:01.000Z" })]);
    // A reply to the Assistant's request, posted on its own (a watch woke it).
    const request = { id: "req", role: "participant", participantId: "assistant-1", content: "@main look", createdAt: "2026-12-04T13:21:50.000Z", status: "done" } as ChatMessage;
    observe(milestones, [request, reply("to-member", "req", { status: "error", content: "x", createdAt: "2026-12-04T13:21:51.000Z" })], [MAIN, ASSISTANT]);
    assert.equal(turns.length, 0);

    clock.now = new Date("2026-12-04T13:25:00.000Z");
    observe(milestones, [userMessage("u-1", "2026-12-04T13:22:00.000Z"), reply("r-1", "u-1", { status: "done", content: "Hi!", createdAt: "2026-12-04T13:22:00.000Z" })]);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].attributes.turn_outcome, "replied");
    assert.equal(turns[0].attributes.turn_duration, "1-5m");
    assert.equal(turns[0].attributes.failure_kind, undefined);

    observe(milestones, [userMessage("u-2", "2026-12-04T13:26:00.000Z"), reply("r-2", "u-2", { status: "error", content: "x", createdAt: "2026-12-04T13:26:00.000Z" })]);
    assert.equal(turns.length, 1, "after the first reply nothing more");
  });
});

test("first turns: the app closed under a turn is told at the next start, with how long it had run", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const first = harness(dir, clock);
    await first.milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    first.milestones.observeConversation(chat([hello, reply("r-1", "u-1"), reply("m-1", "u-1", { participantId: "cloud-1" })], [MAIN, ON_MACHINE]),
      [hello, reply("r-1", "u-1"), reply("m-1", "u-1", { participantId: "cloud-1" })]);
    clock.now = new Date("2026-12-04T13:24:00.000Z");
    first.milestones.noteTurnsAlive();
    // The User quits: the quit ends the turn, saying it was interrupted,
    // with what the member had written.
    first.setQuitting(true);
    clock.now = new Date("2026-12-04T13:30:00.000Z");
    observe(first.milestones, [hello, reply("r-1", "u-1", { status: "error", content: "Half an answer" }, { terminalReason: "user-stopped" })]);
    assert.equal(first.turns.length, 0, "nothing goes while the app quits");

    clock.now = new Date("2026-12-07T09:00:00.000Z");
    const second = harness(dir, clock);
    await second.milestones.start();
    assert.equal(second.turns.length, 1, "the machine member's turn goes on without the app: not told");
    assert.deepEqual(
      [second.turns[0].attributes.turn_outcome, second.turns[0].attributes.turn_duration, second.turns[0].attributes.attempt],
      ["interrupted", "5-30m", 1],
      "from its start to the quit"
    );
    // The chat shows the same reply again: told once.
    observe(second.milestones, [hello, reply("r-1", "u-1", { status: "error", content: "Half an answer" }, { terminalReason: "user-stopped" })]);
    assert.equal(second.turns.length, 1);
    // The machine's reply comes later.
    observe(second.milestones, [hello, reply("m-1", "u-1", { participantId: "cloud-1", status: "error", content: "rate limit" })], [MAIN, ON_MACHINE]);
    assert.deepEqual(second.turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome, turn.attributes.provider_family]), [
      [1, "interrupted", "claude-code"], [2, "failed", "codex"]
    ]);
  });
});

test("first turns: a crash leaves only the last moment the app was seen running", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const first = harness(dir, clock);
    await first.milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(first.milestones, [hello, reply("r-1", "u-1")]);
    clock.now = new Date("2026-12-04T13:21:50.000Z");
    first.milestones.noteTurnsAlive();
    // No quit: the process went away.
    const second = harness(dir, { now: new Date("2026-12-04T15:00:00.000Z") });
    await second.milestones.start();
    assert.deepEqual([second.turns[0]?.attributes.turn_outcome, second.turns[0]?.attributes.turn_duration], ["interrupted", "<10s"]);
    // The next start's sweep marks the reply: already told.
    observe(second.milestones, [hello, reply("r-1", "u-1", { status: "error", content: "Interrupted before completion." }, { staleRunRecovery: { at: "2026-12-04T15:00:01.000Z" } })]);
    assert.equal(second.turns.length, 1);
  });
});

test("first turns: a reply swept as still running waits for its run's own result", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const { milestones, turns } = harness(dir, clock);
    await milestones.start();
    const members = [MAIN, ON_MACHINE];
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    const swept = (id: string, at: string) => reply(id, "u-1", { participantId: "cloud-1", status: "error", content: "Interrupted before completion." }, { staleRunRecovery: { at } });
    // Swept, and its run's own result never comes.
    observe(milestones, [hello, swept("m-1", "2026-12-04T13:22:00.000Z")], members);
    clock.now = new Date("2026-12-04T13:25:00.000Z");
    milestones.noteTurnsAlive();
    assert.equal(turns.length, 0, "its result may still come");
    clock.now = new Date(Date.parse("2026-12-04T13:22:00.000Z") + USAGE_SWEPT_TURN_GRACE_MS);
    milestones.noteTurnsAlive();
    assert.deepEqual([turns[0]?.attributes.turn_outcome, turns[0]?.attributes.turn_duration, turns[0]?.attributes.provider_family], ["interrupted", "10-60s", "codex"]);

    // Swept, then its run's reply replaces the sweep.
    observe(milestones, [hello, swept("m-2", "2026-12-04T13:40:00.000Z")], members);
    clock.now = new Date("2026-12-04T13:41:00.000Z");
    observe(milestones, [hello, reply("m-2", "u-1", { participantId: "cloud-1", status: "done", content: "Done." }, { workedMs: 90_000 })], members);
    clock.now = new Date("2026-12-04T14:41:00.000Z");
    milestones.noteTurnsAlive();
    assert.deepEqual(turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome]), [[1, "interrupted"], [2, "replied"]], "told once, as it ended");
  });
});

test("first turns: a turn that ends as the app quits is told at the next start as it ended", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const first = harness(dir, clock);
    await first.milestones.start();
    const members = [ASSISTANT, MAIN];
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    const assistant = (patch: Partial<ChatMessage> = {}, metadata: Record<string, unknown> = {}) => reply("a-1", "u-1", { participantId: "assistant-1", ...patch }, metadata);
    observe(first.milestones, [hello, assistant(), reply("r-1", "u-1")], members);
    first.setQuitting(true);
    clock.now = new Date("2026-12-04T13:25:00.000Z");
    // The quit sweeps both; the main session's run ends with its reply after all.
    const sweep = { staleRunRecovery: { at: "2026-12-04T13:25:00.000Z" }, terminalReason: "user-stopped" };
    observe(first.milestones, [hello, assistant({ status: "error", content: "Interrupted before completion." }, sweep), reply("r-1", "u-1", { status: "error", content: "Interrupted before completion." }, sweep)], members);
    observe(first.milestones, [hello, reply("r-1", "u-1", { status: "done", content: "Here it is." }, { workedMs: 3 * 60_000 })], members);
    assert.equal(first.turns.length, 0, "nothing goes while the app quits");

    clock.now = new Date("2026-12-05T09:00:00.000Z");
    const second = harness(dir, clock);
    await second.milestones.start();
    assert.deepEqual(second.turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome, turn.attributes.turn_duration]), [
      [1, "interrupted", "1-5m"], [2, "replied", "1-5m"]
    ]);
  });
});

test("first turns: the first reply ends the list, and turns still running then are dropped", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const { milestones, turns } = harness(dir, clock);
    await milestones.start();
    const members = [MAIN, ASSISTANT];
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    const other = (patch: Partial<ChatMessage> = {}) => reply("a-1", "u-1", { participantId: "assistant-1", ...patch });
    const third = (patch: Partial<ChatMessage> = {}) => reply("r-2", "u-1", { createdAt: "2026-12-04T13:21:46.000Z", ...patch });
    observe(milestones, [hello, reply("r-1", "u-1"), other(), third()], members);
    clock.now = new Date("2026-12-04T13:22:00.000Z");
    // Two end in one update (copied from the server): the first reply ends it.
    observe(milestones, [hello, reply("r-1", "u-1", { status: "done", content: "Hi!" }), other({ status: "error", content: "rate limit" })], members);
    assert.deepEqual(turns.map((turn) => turn.attributes.turn_outcome), ["replied"]);
    const record = async () => JSON.parse(await readFile(path.join(dir, USAGE_MILESTONES_FILE), "utf8"));
    assert.deepEqual((await record()).firstTurns.pending, [], "the one still running is no first turn");
    const before = await record();
    clock.now = new Date("2026-12-04T15:00:00.000Z");
    milestones.noteTurnsAlive();
    assert.deepEqual(await record(), before, "nothing is written while the app stays open");
  });
});

test("first turns: an installation that had replies before sends none", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:44.000Z") };
    const { milestones, turns } = harness(dir, clock, {
      profileUsedBefore: true,
      readHistory: async () => ({ hasChat: true, families: ["claude-code"], mixedFamilies: false, accordStarted: false, accordSigned: false, hasMachine: false }),
      readFeatureHistory: async () => ({
        customRole: false, memberRoleChanged: false, multiRoleChat: false, behaviorRule: false, document: false,
        scheduledTask: false, memoryNote: false, phonePaired: false, urgentAlerts: false
      })
    });
    await milestones.start();
    observe(milestones, [userMessage("u-1", "2026-12-04T13:22:00.000Z"), reply("r-1", "u-1", { status: "error", content: "x", createdAt: "2026-12-04T13:22:00.000Z" })]);
    assert.equal(turns.length, 0);
  });
});

const MARKS = { "2m": 40, "10m": 160 };

test("first turns still running: told at their 2 and 10 minutes with what holds them, twice at most", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const { milestones, waits, turns, setInFront } = harness(dir, clock, { firstTurnWaitingMarksMs: MARKS });
    await milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(milestones, [hello, reply("r-1", "u-1", {}, { runId: "run-1" })]);
    // Its CLI asks leave for a tool; the app's own note is not its output,
    // its text is.
    const asked = { pendingAppToolApprovals: [card("c-1", "main-1", "2026-12-04T13:21:50.000Z", { kind: "toolPermission", toolName: "Bash" })] };
    observe(milestones, [hello], [MAIN], asked);
    milestones.observeProgress({ agentProgress: { messageId: "r-1", participantLabel: "@main", state: "running", activityEvents: [{ id: "e", sequence: 1, kind: "status", label: "Waiting", createdAt: "x" }] } });
    await sleep(80);
    assert.deepEqual(waits.map((wait) => wait.attributes), [{
      milestone: "first_turn_waiting", install_cohort: "new", os: "win", app_version: "1.11.19", locale: "en-IN", team_device: false,
      provider_family: "claude-code", elapsed: "2m", turn_state: "waiting_for_user", waiting_for: "permission", output_seen: false, window_in_front: false
    }]);
    // She answers in front of the window; the member writes.
    setInFront(true);
    observe(milestones, [hello], [MAIN], { pendingAppToolApprovals: [{ ...asked.pendingAppToolApprovals[0], status: "approved" }] });
    milestones.observeProgress({ agentProgress: { messageId: "r-1", participantLabel: "@main", state: "running", partialContent: "Looking at hello.py" } });
    await sleep(140);
    assert.deepEqual(waits.slice(1).map((wait) => [wait.attributes.elapsed, wait.attributes.turn_state, wait.attributes.waiting_for, wait.attributes.output_seen, wait.attributes.window_in_front]), [
      ["10m", "working", "none", true, true]
    ]);
    await sleep(60);
    assert.equal(waits.length, 2, "two at most");
    clock.now = new Date("2026-12-04T13:35:00.000Z");
    observe(milestones, [hello, reply("r-1", "u-1", { status: "done", content: "Done." })]);
    assert.equal(turns[0]?.attributes.turn_outcome, "replied");
    assert.equal(turns[0]?.attributes.waiting_for, undefined, "only an interrupted turn says what it waited for");
  });
});

test("first turns still running: a turn that ends before its mark, or a turn after the first reply, sends none", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const { milestones, waits, turns } = harness(dir, clock, { firstTurnWaitingMarksMs: MARKS });
    await milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(milestones, [hello, reply("r-1", "u-1")]);
    observe(milestones, [hello, reply("r-1", "u-1", { status: "error", content: "rate limit" })]);
    await sleep(80);
    assert.equal(waits.length, 0);
    assert.equal(turns.length, 1);
    observe(milestones, [userMessage("u-2", "2026-12-04T13:21:45.000Z"), reply("r-2", "u-2"), reply("a-2", "u-2", { participantId: "assistant-1" })], [MAIN, ASSISTANT]);
    observe(milestones, [userMessage("u-2", "2026-12-04T13:21:45.000Z"), reply("a-2", "u-2", { participantId: "assistant-1", status: "done", content: "Hi" })], [MAIN, ASSISTANT]);
    await sleep(200);
    assert.equal(waits.length, 0, "after the first reply the turn still running is no first turn");
  });
});

test("first turns still running: once three are told, the turns still running send none", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const { milestones, waits, turns } = harness(dir, clock, { firstTurnWaitingMarksMs: MARKS });
    await milestones.start();
    const asked = (n: number) => userMessage(`u-${n}`, "2026-12-04T13:21:45.000Z");
    observe(milestones, [asked(1), reply("r-1", "u-1", { status: "error", content: "rate limit" })]);
    observe(milestones, [asked(2), reply("r-2", "u-2", { status: "error", content: "rate limit" })]);
    // Three more start together; the first of them ends as the third told.
    observe(milestones, [asked(3), reply("r-3", "u-3"), asked(4), reply("r-4", "u-4"), asked(5), reply("r-5", "u-5")]);
    observe(milestones, [asked(3), reply("r-3", "u-3", { status: "error", content: "rate limit" }), asked(4), reply("r-4", "u-4"), asked(5), reply("r-5", "u-5")]);
    assert.equal(turns.length, 3);
    await sleep(220);
    assert.equal(waits.length, 0, "turns four and five are no first turns");
  });
});

test("first turns still running: a mark the computer's sleep held back says the time the turn has really run, once", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const { milestones, waits } = harness(dir, clock, { firstTurnWaitingMarksMs: MARKS });
    await milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(milestones, [hello, reply("r-1", "u-1")]);
    // The lid closes before the 2m mark and opens three hours later.
    clock.now = new Date("2026-12-04T16:21:45.000Z");
    await sleep(220);
    assert.deepEqual(waits.map((wait) => wait.attributes.elapsed), ["10m"]);
  });
});

test("what a first turn waits for: a question is a choice, any other card that holds it is permission", () => {
  const turn = { participantId: "main-1", startedAt: "2026-12-04T13:21:45.000Z", runId: "run-1" };
  const at = "2026-12-04T13:22:00.000Z";
  assert.equal(usageTurnWaitingFor(turn, [], []), "none");
  assert.equal(usageTurnWaitingFor(turn, [card("q", "main-1", at, { kind: "toolPermission", toolName: "AskUserQuestion", userQuestion: { questions: [] } })], []), "choice");
  assert.equal(usageTurnWaitingFor(turn, [card("p", "main-1", at, { kind: "toolPermission", toolName: "ExitPlanMode", planApproval: {} })], []), "permission");
  assert.equal(usageTurnWaitingFor(turn, [card("x", "main-1", at, { kind: "codexApproval", action: "command" }, { toolName: "codex_approval", resumeContext: { runId: "run-1", triggerMessageId: "u-1" } })], []), "permission");
  assert.equal(usageTurnWaitingFor(turn, [card("y", "main-1", at, { kind: "codexApproval", action: "question" }, { toolName: "codex_approval", resumeContext: { runId: "run-1", triggerMessageId: "u-1" } })], []), "choice");
  assert.equal(usageTurnWaitingFor(turn, [card("a", "main-1", at, { kind: "userQuestion", via: "app" }, { toolName: "app_chat_ask_user" })], []), "choice");
  // Not this turn's: another member's, an earlier turn's, answered, or one
  // that does not stop the turn (a script to approve later).
  assert.equal(usageTurnWaitingFor(turn, [card("o", "codex-1", at, { kind: "toolPermission", toolName: "Bash" })], []), "none");
  assert.equal(usageTurnWaitingFor(turn, [card("e", "main-1", "2026-12-04T13:00:00.000Z", { kind: "toolPermission", toolName: "Bash" })], []), "none");
  assert.equal(usageTurnWaitingFor(turn, [card("d", "main-1", at, { kind: "toolPermission", toolName: "Bash" }, { status: "denied" })], []), "none");
  assert.equal(usageTurnWaitingFor(turn, [card("s", "main-1", at, { type: "script" }, { toolName: "app_scripts_request_change" })], []), "none");
  const mention = { id: "m", role: "participant", participantId: "main-1", content: "@codex", createdAt: at, status: "done", metadata: { pendingMentions: [{ status: "pending" }] } } as unknown as ChatMessage;
  assert.equal(usageTurnWaitingFor(turn, [], [mention]), "permission");
  assert.equal(usageProgressShowsOutput({ agentProgress: { participantLabel: "@main", state: "running", activityEvents: [{ id: "e", sequence: 1, kind: "approval", label: "Bash", createdAt: at }] } }), false);
  assert.equal(usageProgressShowsOutput({ agentProgress: { participantLabel: "@main", state: "running", activityEvents: [{ id: "e", sequence: 1, kind: "command", label: "ls", createdAt: at }] } }), true);
});

test("first turns still running: QA shortens the marks only in a build that is not a release", () => {
  assert.deepEqual(firstTurnWaitingMarksMs(false, "0.1"), { "2m": 12_000, "10m": 60_000 });
  assert.equal(firstTurnWaitingMarksMs(true, "0.1"), undefined);
  assert.equal(firstTurnWaitingMarksMs(false, undefined), undefined);
  assert.equal(firstTurnWaitingMarksMs(false, "5"), undefined);
  assert.equal(firstTurnWaitingMarksMs(false, "abc"), undefined);
});

test("first turns: the quit tells the turn it ended at once, with what it waited for, and the next start does not again", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const first = harness(dir, clock, { firstTurnWaitingMarksMs: MARKS });
    await first.milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(first.milestones, [hello, reply("r-1", "u-1", {}, { runId: "run-1" })]);
    observe(first.milestones, [hello], [MAIN], { pendingAppToolApprovals: [card("c-1", "main-1", "2026-12-04T13:21:50.000Z", { kind: "toolPermission", toolName: "Bash" })] });
    // The User quits: its card goes with the turn, which ends interrupted.
    first.setQuitting(true);
    clock.now = new Date("2026-12-04T13:30:00.000Z");
    observe(first.milestones, [hello], [MAIN], { pendingAppToolApprovals: [] });
    observe(first.milestones, [hello, reply("r-1", "u-1", { status: "error", content: "Interrupted before completion." }, { terminalReason: "user-stopped" })]);
    assert.equal(first.turns.length, 0, "the quit sends once its turns have all ended");
    const delivery = await first.milestones.deliverQuitSignals(1500);
    assert.deepEqual({ sent: delivery.sent, delivered: delivery.delivered }, { sent: 1, delivered: true });
    assert.deepEqual(first.flushes, [1500]);
    assert.deepEqual(first.turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome, turn.attributes.waiting_for, turn.attributes.turn_duration]), [
      [1, "interrupted", "permission", "5-30m"]
    ]);
    await sleep(200);
    assert.equal(first.waits.length, 0, "nothing more while the app quits");
    const record = JSON.parse(await readFile(path.join(dir, USAGE_MILESTONES_FILE), "utf8"));
    assert.deepEqual(record.firstTurns, { reported: ["r-1"], pending: [] });

    clock.now = new Date("2026-12-05T09:00:00.000Z");
    const second = harness(dir, clock);
    await second.milestones.start();
    assert.equal(second.turns.length, 0, "no second record of it");
    // A quit with no first turn ended does not wait.
    second.setQuitting(true);
    assert.deepEqual((await second.milestones.deliverQuitSignals(1500)).sent, 0);
    assert.deepEqual(second.flushes, []);
  });
});

test("first turns: a quit that cannot tell its record left leaves it for the next start, as the same attempt", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const first = harness(dir, clock);
    await first.milestones.start();
    const hello = userMessage("u-1", "2026-12-04T13:21:44.000Z");
    observe(first.milestones, [hello, reply("r-1", "u-1")]);
    first.setQuitting(true);
    first.setDelivered(false);
    clock.now = new Date("2026-12-04T13:22:30.000Z");
    observe(first.milestones, [hello, reply("r-1", "u-1", { status: "error", content: "Interrupted before completion." }, { terminalReason: "user-stopped" })]);
    assert.deepEqual((await first.milestones.deliverQuitSignals(1500)).delivered, false);
    assert.equal(first.turns.length, 1);
    // The quit was cancelled: the app runs on and does not send it again.
    first.setQuitting(false);
    clock.now = new Date("2026-12-04T13:40:00.000Z");
    first.milestones.noteTurnsAlive();
    assert.equal(first.turns.length, 1);

    clock.now = new Date("2026-12-05T09:00:00.000Z");
    const second = harness(dir, clock);
    await second.milestones.start();
    assert.deepEqual(second.turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome, turn.attributes.waiting_for, turn.attributes.turn_duration]), [
      [1, "interrupted", "none", "10-60s"]
    ]);
    observe(second.milestones, [userMessage("u-2", "2026-12-05T09:01:00.000Z"), reply("r-2", "u-2", { status: "error", content: "rate limit", createdAt: "2026-12-05T09:01:00.000Z" })]);
    assert.deepEqual(second.turns.map((turn) => turn.attributes.attempt), [1, 2]);
    const third = harness(dir, clock);
    await third.milestones.start();
    assert.equal(third.turns.length, 0);
  });
});

test("first turns: a first message that could not be sent, its empty chat put away, did not start", async () => {
  await withDir(async (dir) => {
    const clock = { now: new Date("2026-12-04T13:21:45.000Z") };
    const { milestones, turns } = harness(dir, clock);
    await milestones.start();
    const made = chat([], [MAIN], { mainSessionParticipantId: "main-1" });
    // Put away with no failed send before it (a board task's chat that could
    // not be linked): nothing.
    milestones.noteEmptyChatArchived(made);
    assert.equal(turns.length, 0);
    milestones.noteSendFailed("chat-1", new Error("Claude Code cannot start on this computer: it is not signed in."));
    milestones.noteEmptyChatArchived(made);
    milestones.noteEmptyChatArchived(made);
    assert.deepEqual(turns.map((turn) => turn.attributes), [{
      milestone: "first_turn_outcome", install_cohort: "new", os: "win", app_version: "1.11.19", locale: "en-IN", team_device: false,
      provider_family: "claude-code", turn_outcome: "not_started", failure_kind: "not_ready", attempt: 1
    }], "once, without a length");
    // Put away long after its send failed: not this.
    milestones.noteSendFailed("chat-2", new Error("boom"));
    clock.now = new Date("2026-12-04T13:24:00.000Z");
    milestones.noteEmptyChatArchived({ ...made, id: "chat-2" });
    assert.equal(turns.length, 1);
    observe(milestones, [userMessage("u-1", "2026-12-04T13:24:00.000Z"), reply("r-1", "u-1", { status: "done", content: "Hi", createdAt: "2026-12-04T13:24:01.000Z" })]);
    assert.deepEqual(turns.map((turn) => [turn.attributes.attempt, turn.attributes.turn_outcome]), [[1, "not_started"], [2, "replied"]]);
    milestones.noteSendFailed("chat-3", new Error("boom"));
    milestones.noteEmptyChatArchived({ ...made, id: "chat-3" });
    assert.equal(turns.length, 2, "after the first reply: nothing");
  });
});

test("the period's activity is read from the chats, each turn counted in the period it ended", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "accordagents-usage-activity-"));
  const storage = new StorageService({ dbPath: path.join(directory, "accordagents.sqlite3") });
  const since = "2026-12-05T08:00:00.000Z";
  const until = "2026-12-06T08:00:00.000Z";
  const at = (time: string) => `2026-12-05T${time}.000Z`;
  const codex = { id: "codex-1", handle: "codex", roleConfigId: "generic-participant", kind: "codex-cli" } as ChatParticipant;
  try {
    await storage.saveConversation({
      ...chat([
        userMessage("before", "2026-12-04T20:00:00.000Z"),
        userMessage("u-1", at("09:00:00")),
        userMessage("u-2", at("10:00:00")),
        // Started the day before, ended inside the period.
        reply("long", "before", { status: "done", content: "Done.", createdAt: "2026-12-04T20:00:01.000Z" }, { workedMs: 13 * 60 * 60_000 }),
        reply("ok", "u-1", { status: "done", content: "Sure.", createdAt: at("09:00:01") }, { workedMs: 5_000 }),
        reply("codex-ok", "u-1", { participantId: "codex-1", status: "done", content: "Also.", createdAt: at("09:00:02") }, { workedMs: 5_000 }),
        reply("failed", "u-2", { status: "error", content: "@main stopped before it returned a response: The command line is too long.", createdAt: at("10:00:01") }, { workedMs: 1_000 }),
        reply("timeout", "u-2", { participantId: "codex-1", status: "error", content: "@codex timed out after 1 hour.", createdAt: at("10:00:02") }, { workedMs: 1_000 }),
        reply("stopped", "u-2", { status: "error", content: "@main stopped by user.", createdAt: at("10:01:00") }, { terminalReason: "user-stopped", workedMs: 1_000 }),
        reply("swept", "u-2", { status: "error", content: "Interrupted before completion.", createdAt: at("10:02:00") }, { staleRunRecovery: { at: at("11:00:00") } }),
        // Swept before the period, and its run's own result could still come
        // then: interrupted in this period.
        reply("swept-early", "before", { status: "error", content: "Interrupted before completion.", createdAt: "2026-12-04T20:00:02.000Z" }, { staleRunRecovery: { at: "2026-12-05T07:55:00.000Z" } }),
        // Not counted: still running, a request, hidden, ended after the period.
        reply("running", "u-2", { createdAt: at("10:03:00") }),
        reply("request", "u-2", { status: "done", content: "@codex look", createdAt: at("10:04:00") }, { participantRequest: { id: "b", items: [] } }),
        reply("hidden", "u-2", { status: "done", content: "note", createdAt: at("10:05:00") }, { hiddenFromTimeline: true }),
        reply("late", "u-2", { status: "done", content: "Late.", createdAt: at("23:00:00") }, { workedMs: 10 * 60 * 60_000 })
      ], [MAIN, codex]),
      updatedAt: at("23:00:00")
    });
    await storage.saveConversation({
      ...chat([userMessage("q-1", at("12:00:00"))]),
      id: "chat-2",
      updatedAt: at("12:00:00")
    });
    const rows = await storage.listChatActivitySince("2026-11-28T08:00:00.000Z");
    assert.ok(rows.every((row) => row.role === "user" || row.status !== "done" || row.content === null || row.content === undefined), "a reply's text is read only when it failed");
    assert.deepEqual(usageDailyActivity(rows, since, until), {
      user_messages: "3-5",
      chats_active: "2",
      replies: "3-5",
      turns_failed: "2",
      turns_stopped: "1",
      turns_interrupted: "2",
      failure_kinds: "cli_exit,timeout",
      providers_replied: "claude-code,codex",
      failures_by_provider: "claude-code:cli_exit:1,codex:timeout:1"
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
