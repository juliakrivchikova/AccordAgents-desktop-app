import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { TurnQueue } from "./chat/turns/turnQueue";
import type { ParticipantTurnReservation } from "./chat/types";

/** One member's turns as the chat queues them: each label is written when its
 *  turn starts, and the turn runs until the test releases it. */
function queueOf(): { queue: TurnQueue; started: string[]; run: (label: string, reservation: ParticipantTurnReservation) => { release: () => void; started: Promise<void> } } {
  const queue = new TurnQueue({ host: { runsHere: () => true } } as never);
  const started: string[] = [];
  const run = (label: string, reservation: ParticipantTurnReservation) => {
    const begun = reservation.wait().then(() => { started.push(label); });
    return { release: () => reservation.release(), started: begun };
  };
  return { queue, started, run };
}

const reserve = (queue: TurnQueue, mode: "exclusive" | "shared" | "following" = "exclusive", options: Parameters<TurnQueue["reserveParticipantTurn"]>[3] = {}) =>
  queue.reserveParticipantTurn("chat", "member", mode, options);

test("a turn put next runs right after the running turn, before the turns that waited", async () => {
  const { queue, started, run } = queueOf();
  const running = run("running", reserve(queue));
  await running.started;
  const waiting = run("waiting", reserve(queue));
  const next = run("next", reserve(queue, "exclusive", { priority: "next" }));
  await delay(10);
  assert.deepEqual(started, ["running"]);
  running.release();
  await next.started;
  await delay(10);
  assert.deepEqual(started, ["running", "next"], "the turn that waited still waits");
  next.release();
  await waiting.started;
  assert.deepEqual(started, ["running", "next", "waiting"]);
  waiting.release();
});

test("a message delivered into a live CLI runs with the running turn, waits for an operation, and goes before the turns that waited", async () => {
  const { queue, started, run } = queueOf();
  const running = run("running", reserve(queue));
  await running.started;
  const waiting = run("waiting", reserve(queue));
  const live = run("live", reserve(queue, "shared", { priority: "live" }));
  await live.started;
  assert.deepEqual(started, ["running", "live"]);
  running.release();
  await delay(10);
  assert.deepEqual(started, ["running", "live"], "the turn that waited waits for the delivered one");
  live.release();
  await waiting.started;
  waiting.release();

  const operation = run("operation", reserve(queue, "exclusive", { operation: true }));
  await operation.started;
  const afterOperation = run("live after operation", reserve(queue, "shared", { priority: "live" }));
  await delay(10);
  assert.equal(started.includes("live after operation"), false, "a compaction, restart or move runs first");
  operation.release();
  await afterOperation.started;
  afterOperation.release();
});

test("a compaction and the turn that goes on after it run before a request that waited; the User's message keeps its place behind that request", async () => {
  const { queue, started, run } = queueOf();
  const asking = run("asking", reserve(queue));
  await asking.started;
  const request = run("request", reserve(queue));
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  asking.release();
  await compaction.started;
  const user = run("user", reserve(queue, "exclusive", { byUser: true }));
  compaction.release();
  await goOn.started;
  goOn.release();
  await request.started;
  request.release();
  await user.started;
  user.release();
  assert.deepEqual(started, ["asking", "compaction", "go on", "request", "user"]);
});

test("the User's message sent while a member compacts goes before the turn it goes on in, as her words come first", async () => {
  const { queue, started, run } = queueOf();
  const asking = run("asking", reserve(queue));
  await asking.started;
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  asking.release();
  await compaction.started;
  const user = run("user", reserve(queue, "exclusive", { byUser: true }));
  // Released at once: her message counts as ready though its wait has not run.
  compaction.release();
  await user.started;
  await delay(10);
  assert.deepEqual(started, ["asking", "compaction", "user"]);
  user.release();
  await goOn.started;
  goOn.release();
  assert.deepEqual(started, ["asking", "compaction", "user", "go on"]);
});

test("the User's message ready before a go-on turn is not held by a turn put next behind it (no deadlock)", async () => {
  const { queue, started, run } = queueOf();
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  await compaction.started;
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  const user = run("user", reserve(queue, "exclusive", { byUser: true }));
  const forced = run("forced", reserve(queue, "exclusive", { priority: "next" }));
  compaction.release();
  await user.started;
  user.release();
  await goOn.started;
  goOn.release();
  await forced.started;
  forced.release();
  assert.deepEqual(started, ["compaction", "user", "go on", "forced"]);
});

test("a reply the member's CLI began on its own counts as running: a compaction waits for it", async () => {
  const { queue, started, run } = queueOf();
  const own = reserve(queue, "shared", { startsNow: true });
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  await delay(10);
  assert.deepEqual(started, []);
  assert.deepEqual(queue.memberActivity("chat", "member"), { running: "turn", waiting: 1, compacting: true });
  own.release();
  await compaction.started;
  assert.deepEqual(queue.memberActivity("chat", "member"), { running: "operation", waiting: 0, compacting: true });
  compaction.release();
  assert.deepEqual(queue.memberActivity("chat", "member"), { running: "none", waiting: 0, compacting: false });
});

test("a turn stopped while it waits behind a turn put next gives up its place", async () => {
  const { queue, started, run } = queueOf();
  const running = run("running", reserve(queue));
  await running.started;
  const next = reserve(queue, "exclusive", { priority: "next" });
  const waiting = run("waiting", reserve(queue));
  assert.equal(queue.hasWaitingTurns("chat", "member", next), true);
  next.release();
  running.release();
  await waiting.started;
  assert.deepEqual(started, ["running", "waiting"]);
  waiting.release();
  assert.equal(queue.hasWaitingTurns("chat", "member"), false);
});

test("a turn put first that is waited for again by whoever it was handed to does not wait for the User's message that waits for it", async () => {
  const { queue, started, run } = queueOf();
  const goOn = reserve(queue, "exclusive", { priority: "next", userFirst: true });
  await goOn.wait();
  // Her message, sent while the go-on turn runs, waits for it.
  const user = run("user", reserve(queue, "exclusive", { byUser: true }));
  await delay(10);
  const again = await Promise.race([goOn.wait().then(() => "resolved"), delay(200).then(() => "stuck")]);
  assert.equal(again, "resolved");
  assert.deepEqual(started, []);
  goOn.release();
  await user.started;
  assert.deepEqual(started, ["user"]);
});


const live = { priority: "live", deliveredNow: true } as const;
const forced = { priority: "next", deliveredNow: true } as const;

test("a member's own compaction asked after a request delivered now that has not begun runs before it; the request runs right after it, before the turn the member goes on in (seen live 2026-12-01)", async () => {
  const { queue, started, run } = queueOf();
  const asking = run("asking", reserve(queue));
  await asking.started;
  // Something put next that the message delivered now waits for (a request
  // taken into another's turn that runs on its own).
  const next = run("next", reserve(queue, "exclusive", { priority: "next" }));
  const request = run("request", reserve(queue, "shared", live));
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  asking.release();
  await next.started;
  next.release();
  await compaction.started;
  await delay(10);
  assert.deepEqual(started, ["asking", "next", "compaction"], "the request waits for the compaction asked after it");
  assert.equal(queue.memberActivity("chat", "member").compacting, true);
  compaction.release();
  await request.started;
  await delay(10);
  assert.deepEqual(started, ["asking", "next", "compaction", "request"], "the turn the member goes on in waits for the request");
  assert.deepEqual(queue.memberActivity("chat", "member"), { running: "turn", waiting: 1, compacting: false });
  request.release();
  await goOn.started;
  goOn.release();
});

test("a request delivered now during a member's own compaction runs right after it, before the User's message and the turn the member goes on in (a CLI that cannot take it mid-turn)", async () => {
  const { queue, started, run } = queueOf();
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  await compaction.started;
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  const user = run("user", reserve(queue, "exclusive", { byUser: true }));
  const request = run("request", reserve(queue, "exclusive", forced));
  compaction.release();
  await request.started;
  await delay(10);
  assert.deepEqual(started, ["compaction", "request"]);
  request.release();
  await user.started;
  user.release();
  await goOn.started;
  goOn.release();
  assert.deepEqual(started, ["compaction", "request", "user", "go on"]);
});

test("a request delivered into a live CLI behind an operation, the member's own compaction asked meanwhile and the User's message that waits for both never wait for each other (Codex /goal)", async () => {
  const { queue, started, run } = queueOf();
  // A native goal runs as an operation; the main session delivers a request
  // now (Codex: an exclusive turn into its live CLI), which waits for it.
  const goal = run("goal", reserve(queue, "exclusive", { operation: true }));
  await goal.started;
  const request = run("request", reserve(queue, "exclusive", live));
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  const user = run("user", reserve(queue, "exclusive", { byUser: true }));
  goal.release();
  await compaction.started;
  compaction.release();
  await request.started;
  request.release();
  await user.started;
  user.release();
  await goOn.started;
  goOn.release();
  assert.deepEqual(started, ["goal", "compaction", "request", "user", "go on"]);
});

test("the turn a member goes on in does not wait for a request that waits for it, through a turn put next in between", async () => {
  const { queue, started, run } = queueOf();
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  await compaction.started;
  const goOn = run("go on", reserve(queue, "exclusive", { priority: "next", userFirst: true }));
  // A turn put next asked behind the go-on turn waits for it, and the
  // request delivered now after that waits for that turn.
  const next = run("next", reserve(queue, "exclusive", { priority: "next" }));
  const request = run("request", reserve(queue, "exclusive", live));
  compaction.release();
  await goOn.started;
  goOn.release();
  await next.started;
  next.release();
  await request.started;
  request.release();
  assert.deepEqual(started, ["compaction", "go on", "next", "request"]);
});

test("a message delivered now while the member goes on after its own compaction goes into that turn at once", async () => {
  const { queue, started, run } = queueOf();
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  await compaction.started;
  const goOn = run("go on", reserve(queue, "following", { priority: "next", userFirst: true }));
  compaction.release();
  await goOn.started;
  assert.deepEqual(queue.memberActivity("chat", "member"), { running: "turn", waiting: 0, compacting: false });
  const request = run("request", reserve(queue, "shared", live));
  await request.started;
  assert.deepEqual(started, ["compaction", "go on", "request"], "nothing waits for the go-on turn to end");
  // A turn that waited in the line still waits for both.
  const queued = run("queued", reserve(queue));
  await delay(10);
  assert.equal(started.includes("queued"), false);
  goOn.release();
  request.release();
  await queued.started;
  queued.release();
});

test("the turn a member goes on in takes its place only as it runs: a request delivered now while it decides goes first", async () => {
  const { queue, started, run } = queueOf();
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  await compaction.started;
  const goOn = reserve(queue, "following", { priority: "next", userFirst: true });
  compaction.release();
  await goOn.place!();
  // Its place has come; it is not running yet (it decides whether it goes on).
  assert.deepEqual(queue.memberActivity("chat", "member"), { running: "none", waiting: 1, compacting: false });
  const request = run("request", reserve(queue, "exclusive", forced));
  await request.started;
  const goingOn = run("go on", goOn);
  await delay(10);
  assert.deepEqual(started, ["compaction", "request"], "it waits for the request");
  request.release();
  await goingOn.started;
  goingOn.release();
  assert.deepEqual(started, ["compaction", "request", "go on"]);
});

test("a comment under a task to a Claude Code member goes into its running turn, and with nothing running waits for the member's own compaction that has not begun, as a message delivered now does", async () => {
  const { queue, started, run } = queueOf();
  const member = { id: "member", handle: "m", roleConfigId: "software-engineer", kind: "claude-code" };
  const conversation = { id: "chat", metadata: { participants: [member] } };
  const notice = (id: string) => ({
    id, role: "system", content: "User commented on task", createdAt: "2026-12-02T00:00:00.000Z", status: "done",
    metadata: { serverWriter: "server", taskNotice: { kind: "comment", taskId: "t1", project: "/p", taskTitle: "Ship", column: "Backlog", participantId: "member", reason: "assignee", by: "User", body: "Hold." } }
  });
  // Into the running turn at once, the member's own compaction waiting behind it.
  const asking = run("asking", reserve(queue));
  await asking.started;
  const compaction = run("compaction", reserve(queue, "exclusive", { operation: true, priority: "next" }));
  const intoTurn = run("notice in turn", queue.reserveTurnFor(conversation as never, member as never, notice("n1") as never));
  await intoTurn.started;
  assert.deepEqual(started, ["asking", "notice in turn"], "it goes into the running turn");
  asking.release();
  intoTurn.release();
  await compaction.started;
  compaction.release();
  // With nothing running: the member's own compaction asked and not begun yet
  // (its place not taken: its claim on the server is retried) goes first.
  const held = reserve(queue, "exclusive", { operation: true, priority: "next" });
  const told = run("notice", queue.reserveTurnFor(conversation as never, member as never, notice("n2") as never));
  await delay(20);
  assert.deepEqual(started, ["asking", "notice in turn", "compaction"], "it waits for the compaction");
  const second = run("second compaction", held);
  await second.started;
  await delay(10);
  assert.deepEqual(started.slice(3), ["second compaction"]);
  second.release();
  await told.started;
  assert.deepEqual(started.slice(3), ["second compaction", "notice"]);
  told.release();
});

const userLive = { userLive: true, byUser: true } as const;

test("the User's message to a Claude Code member goes into the running turn at once; the turns that waited go after it (the User, 2026-12-13)", async () => {
  const { queue, started, run } = queueOf();
  const running = run("running", reserve(queue));
  await running.started;
  const post = run("scheduled post", reserve(queue));
  const userReservation = reserve(queue, "shared", userLive);
  assert.equal(userReservation.behindMemberTurn, true, "it waits in the CLI behind the running step");
  const user = run("user", userReservation);
  await user.started;
  assert.deepEqual(started, ["running", "user"]);
  running.release();
  await delay(10);
  assert.deepEqual(started, ["running", "user"], "the post waits for her message");
  user.release();
  await post.started;
  post.release();
  assert.deepEqual(started, ["running", "user", "scheduled post"]);
});

test("the User's message to a Claude Code member waits for an operation on its session asked before it, not for the turns behind that operation", async () => {
  const { queue, started, run } = queueOf();
  const operation = run("restart", reserve(queue, "exclusive", { operation: true }));
  await operation.started;
  const post = run("scheduled post", reserve(queue));
  const user = run("user", reserve(queue, "shared", userLive));
  await delay(10);
  assert.deepEqual(started, ["restart"]);
  operation.release();
  await user.started;
  await delay(10);
  assert.deepEqual(started, ["restart", "user"]);
  user.release();
  await post.started;
  post.release();
});

test("an operation asked before the User's message, waiting behind a turn queued before it, never waits for her message (no deadlock)", async () => {
  const { queue, started, run } = queueOf();
  const running = run("running", reserve(queue));
  await running.started;
  const post = run("scheduled post", reserve(queue));
  const operation = run("restart", reserve(queue, "exclusive", { operation: true }));
  const user = run("user", reserve(queue, "shared", userLive));
  running.release();
  await post.started;
  post.release();
  await operation.started;
  operation.release();
  await user.started;
  user.release();
  assert.deepEqual(started, ["running", "scheduled post", "restart", "user"]);
});

test("Send now takes the User's message past an operation it waits for, into the running turn", async () => {
  const { queue, started, run } = queueOf();
  const running = run("running", reserve(queue));
  await running.started;
  const operation = run("restart", reserve(queue, "exclusive", { operation: true }));
  const userReservation = reserve(queue, "shared", userLive);
  const internals = queue as unknown as { heldOf: WeakMap<object, unknown>; heldRuns: Map<string, unknown> };
  internals.heldRuns.set("run-user", { held: internals.heldOf.get(userReservation), conversationId: "chat", participantId: "member", sendable: true, takeable: true });
  const user = run("user", userReservation);
  await delay(10);
  assert.deepEqual(started, ["running"]);
  assert.deepEqual(queue.joinRunningTurn("chat", "member"), ["run-user"]);
  await user.started;
  assert.deepEqual(started, ["running", "user"]);
  user.release();
  running.release();
  await operation.started;
  operation.release();
});

test("a scheduled task's post sent now joins a running turn; one whose turn ended before its place came does not jump ahead of the message reserved before it", async () => {
  const { queue, started, run } = queueOf();
  const member = { id: "member", handle: "m", roleConfigId: "software-engineer", kind: "codex-cli" };
  const conversation = { id: "chat", metadata: { participants: [member] } };
  const post = (id: string) => ({ id, role: "script", content: "Watcher: 1 new comment", createdAt: "2026-12-14T00:00:00.000Z", status: "done", metadata: {} });
  const long = run("long", reserve(queue));
  await long.started;
  const joined = run("post joins", queue.reserveTurnFor(conversation as never, member as never, post("p1") as never, true));
  await joined.started;
  assert.deepEqual(started, ["long", "post joins"], "into the running turn");
  long.release();
  joined.release();
  // Reserved beside a running turn that ends before the post's wait begins
  // (a chat write in between), behind her message reserved before it.
  const second = run("second", reserve(queue));
  await second.started;
  const herMessage = reserve(queue);
  const late = queue.reserveTurnFor(conversation as never, member as never, post("p2") as never, true);
  second.release();
  const lateRun = run("late post", late);
  await delay(20);
  assert.deepEqual(started.slice(2), ["second"], "nothing to join: it waits in line");
  const plain = run("her message", herMessage);
  await plain.started;
  plain.release();
  await lateRun.started;
  assert.deepEqual(started.slice(2), ["second", "her message", "late post"]);
  lateRun.release();
});

test("a scheduled task's post to a member on another device is asked of that device at once: whether it joins the running turn is decided there", async () => {
  const queue = new TurnQueue({ host: { runsHere: () => false } } as never);
  const started: string[] = [];
  const run = (label: string, reservation: ParticipantTurnReservation) => ({ reservation, started: reservation.wait().then(() => { started.push(label); }) });
  const member = { id: "member", handle: "m", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "m1" };
  const conversation = { id: "chat", metadata: { participants: [member] } };
  const long = run("long", queue.reserveParticipantTurn("chat", "member", "exclusive"));
  await long.started;
  const post = run("post", queue.reserveTurnFor(conversation as never, member as never,
    { id: "p", role: "script", content: "Watcher", createdAt: "2026-12-14T00:00:00.000Z", status: "done", metadata: {} } as never, true));
  await post.started;
  assert.deepEqual(started, ["long", "post"], "it never waits in line here");
  const request = run("request", queue.reserveParticipantTurn("chat", "member", "exclusive"));
  long.reservation.release();
  await delay(20);
  assert.deepEqual(started, ["long", "post"], "and what is asked after it still waits for it");
  post.reservation.release();
  await request.started;
  request.reservation.release();
});
