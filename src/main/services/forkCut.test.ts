import assert from "node:assert/strict";
import test from "node:test";
import {
  antigravityForkCut, claudeForkCut, codexForkCut, FORK_CUT_COMPACTED, FORK_CUT_NO_TURN_BY_THEN, FORK_CUT_NOT_IN_SESSION,
  FORK_CUT_TRANSCRIPT_UNREADABLE, isForkCutMissingError, readAntigravityForkCut, uuidV7Ms
} from "./forkCut";

// Fork to new chat: the copy ends with the turn of the reply the User saw
// last (docs/main-session.md). Transcript lines are shaped as Claude Code
// 2.1.329 writes them (checked on a throwaway session, 2026-11-21).

function line(entry: Record<string, unknown>): string {
  return JSON.stringify(entry);
}

const user = (uuid: string, timestamp: string, text: string, extra: Record<string, unknown> = {}) =>
  line({ parentUuid: null, isSidechain: false, type: "user", message: { role: "user", content: text }, uuid, timestamp, ...extra });
const assistant = (uuid: string, timestamp: string, text: string, extra: Record<string, unknown> = {}) =>
  line({ parentUuid: "p", isSidechain: false, type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, uuid, timestamp, ...extra });
const attachment = (uuid: string, timestamp: string) => line({ parentUuid: "p", isSidechain: false, type: "attachment", uuid, timestamp });
const compact = (uuid: string, timestamp: string) => line({ parentUuid: null, type: "system", subtype: "compact_boundary", uuid, timestamp });

/** Two turns: "remember APPLE" (its assistant message a1), then "remember BANANA" (a2). */
function twoTurns(): string[] {
  return [
    line({ type: "queue-operation", timestamp: "2026-11-21T16:23:41.166Z" }),
    user("u1", "2026-11-21T16:23:41.220Z", "Remember the code word APPLE."),
    attachment("x1", "2026-11-21T16:23:41.241Z"),
    line({ type: "api-request", timestamp: "2026-11-21T16:23:41.279Z" }),
    assistant("a1", "2026-11-21T16:23:42.531Z", "OK"),
    attachment("x2", "2026-11-21T16:23:42.542Z"),
    line({ type: "last-prompt" }),
    user("u2", "2026-11-21T16:23:48.684Z", "Also remember the code word BANANA."),
    assistant("a2", "2026-11-21T16:23:49.905Z", "OK"),
    line({ type: "cost-state" })
  ];
}

test("claude: the copy ends at the reply's recorded assistant message when the member went on after it", () => {
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { at: "a1" }), { kind: "cut", at: "a1" });
});

test("claude: nothing of the conversation after that message: the point is given all the same (the copy is all of it, and a turn started meanwhile stays out)", () => {
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { at: "a2" }), { kind: "cut", at: "a2" });
  // Trailing bookkeeping (attachments, costs) is not the conversation.
  assert.deepEqual(claudeForkCut([...twoTurns(), attachment("x3", "2026-11-21T16:23:50.000Z")].join("\n"), { at: "a2" }), { kind: "cut", at: "a2" });
});

test("claude: a reply from before the point was recorded is matched by its finish on the same clock", () => {
  // The first reply finished just after a1 was written; the second turn started later.
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { finishedBy: "2026-11-21T16:23:42.700Z" }), { kind: "cut", at: "a1" });
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { finishedBy: "2026-11-21T16:23:50.000Z" }), { kind: "cut", at: "a2" });
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { finishedBy: "2026-11-21T16:23:40.000Z" }), { kind: "missed", reason: FORK_CUT_NO_TURN_BY_THEN });
});

test("claude: a compaction after the reply cannot be cut before (the CLI does not load it): the whole session, said", () => {
  const compacted = [...twoTurns(), compact("c1", "2026-11-21T16:30:00.000Z"), user("u3", "2026-11-21T16:30:00.100Z", "This session is being continued…")];
  assert.deepEqual(claudeForkCut(compacted.join("\n"), { at: "a1" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  // A compaction before the reply is no obstacle.
  const before = [compact("c0", "2026-11-21T16:00:00.000Z"), ...twoTurns()];
  assert.deepEqual(claudeForkCut(before.join("\n"), { at: "a1" }), { kind: "cut", at: "a1" });
});

/** A `/compact` after the last turn, as Claude Code 2.1.329 wrote it on a
 *  throwaway session (2026-11-21): the boundary, keeping `kept` as they
 *  were, then its summary and the command's own lines. */
function compactedAfter(kept: string[], at = "2026-11-21T16:30:00.000Z"): string[] {
  return [
    line({ type: "system", subtype: "compact_boundary", uuid: `c-${at}`, timestamp: at, logicalParentUuid: "a2",
      compactMetadata: { trigger: "manual", preservedSegment: { headUuid: kept[0], tailUuid: kept[kept.length - 1] }, preservedMessages: { uuids: kept, allUuids: kept } } }),
    user(`s-${at}`, at, "This session is being continued from a previous conversation…", { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    user(`v-${at}`, at, "<local-command-caveat>The command below was run directly in the CLI.</local-command-caveat>", { isMeta: true }),
    user(`k-${at}`, at, "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>"),
    user(`o-${at}`, at, "<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>"),
    attachment(`x-${at}`, at)
  ];
}

test("claude: when nothing but a compaction came after the reply, and that compaction kept it, the copy ends at it with no word (checked on Claude Code 2.1.329)", () => {
  // Checked 2026-11-21: `--resume-session-at` the kept message forks the
  // compacted session (its summary, then that message), the command lines after it dropped.
  assert.deepEqual(claudeForkCut([...twoTurns(), ...compactedAfter(["a2"])].join("\n"), { at: "a2" }), { kind: "cut", at: "a2", afterCompaction: true });
  // By the reply's finish too, and through two compactions with nothing between.
  assert.deepEqual(claudeForkCut([...twoTurns(), ...compactedAfter(["a2"])].join("\n"), { finishedBy: "2026-11-21T16:23:50.000Z" }), { kind: "cut", at: "a2", afterCompaction: true });
  assert.deepEqual(claudeForkCut([...twoTurns(), ...compactedAfter(["a2"]), ...compactedAfter(["a2"], "2026-11-21T16:40:00.000Z")].join("\n"), { at: "a2" }),
    { kind: "cut", at: "a2", afterCompaction: true });
  // What the member did after that compaction is left out by the cut, as without one.
  const later = [...twoTurns(), ...compactedAfter(["a2"]), user("u3", "2026-11-21T16:31:00.000Z", "Now refactor."), assistant("a3", "2026-11-21T16:31:05.000Z", "Done.")];
  assert.deepEqual(claudeForkCut(later.join("\n"), { at: "a2" }), { kind: "cut", at: "a2", afterCompaction: true });
  // The rows as the transcript has them (a summary is a user row; so are the command's lines).
  assert.equal(claudeForkCut([...twoTurns(), ...compactedAfter(["a2"])].join("\n"), { at: "a1" }).kind, "missed", "a1 was not kept");
});

test("claude: a compaction that did not keep the reply, or anything but compactions between them, is the whole session, said", () => {
  // Not kept (an older CLI says nothing of what it kept, or it kept another).
  assert.deepEqual(claudeForkCut([...twoTurns(), ...compactedAfter([])].join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  assert.deepEqual(claudeForkCut([...twoTurns(), ...compactedAfter(["a1"])].join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  // The member worked between the reply and the compaction: what the summary holds may be more.
  assert.deepEqual(claudeForkCut([...twoTurns(), ...compactedAfter(["a1", "u2", "a2"])].join("\n"), { at: "a1" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  // Another command than /compact between them.
  const model = [...twoTurns(),
    user("m0", "2026-11-21T16:25:00.000Z", "<local-command-caveat>The command below was run directly in the CLI.</local-command-caveat>", { isMeta: true }),
    user("m1", "2026-11-21T16:25:00.000Z", "<command-name>/model</command-name>"),
    user("m2", "2026-11-21T16:25:00.000Z", "<local-command-stdout>Set model to opus</local-command-stdout>"),
    ...compactedAfter(["a2"])];
  assert.deepEqual(claudeForkCut(model.join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  // A prompt between two compactions: the second did not keep the reply as she saw it.
  const between = [...twoTurns(), ...compactedAfter(["a2"]), user("u3", "2026-11-21T16:31:00.000Z", "Hello?"), ...compactedAfter(["a2"], "2026-11-21T16:40:00.000Z")];
  assert.deepEqual(claudeForkCut(between.join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  // A command's output with no /compact before it.
  const stray = [...twoTurns(), user("o0", "2026-11-21T16:25:00.000Z", "<local-command-stdout>Done</local-command-stdout>"), ...compactedAfter(["a2"])];
  assert.deepEqual(claudeForkCut(stray.join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
});

/** A compaction the CLI made itself during a turn, keeping `kept`: the
 *  boundary (as 2.1.321 writes one, naming the turn it ran in) and its
 *  summary, no command lines. */
function autoCompacted(kept: string[], extra: Record<string, unknown> = {}, at = "2026-11-21T16:30:00.000Z"): string[] {
  return [
    line({ type: "system", subtype: "compact_boundary", uuid: `c-${at}`, timestamp: at,
      compactMetadata: { trigger: "auto", preservedMessages: { uuids: kept, allUuids: kept }, ...extra } }),
    user(`s-${at}`, at, "This session is being continued from a previous conversation…", { isCompactSummary: true })
  ];
}

test("claude: a compaction the CLI made itself never counts as nothing but a compaction: it ran during a turn whose prompt it may sum up", () => {
  assert.deepEqual(claudeForkCut([...twoTurns(), ...autoCompacted(["a2"])].join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
  // Nor a manual one that names the turn it ran in.
  const running = [...twoTurns(), ...compactedAfter(["a2"])];
  running[twoTurns().length] = line({ type: "system", subtype: "compact_boundary", uuid: "c-run", timestamp: "2026-11-21T16:30:00.000Z",
    compactMetadata: { trigger: "manual", runningTurnPrompt: "Now refactor.", preservedMessages: { uuids: ["a2"], allUuids: ["a2"] } } });
  assert.deepEqual(claudeForkCut(running.join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
});

test("claude: what a /compact kept is read from either of its lists; only the last compaction's list counts", () => {
  const withKept = (preservedMessages: Record<string, unknown>) => {
    const rows = [...twoTurns(), ...compactedAfter(["a2"])];
    rows[twoTurns().length] = line({ type: "system", subtype: "compact_boundary", uuid: "c-1", timestamp: "2026-11-21T16:30:00.000Z",
      compactMetadata: { trigger: "manual", preservedMessages } });
    return rows.join("\n");
  };
  assert.deepEqual(claudeForkCut(withKept({ uuids: ["a2"] }), { at: "a2" }), { kind: "cut", at: "a2", afterCompaction: true });
  assert.deepEqual(claudeForkCut(withKept({ allUuids: ["x", "a2"] }), { at: "a2" }), { kind: "cut", at: "a2", afterCompaction: true });
  assert.deepEqual(claudeForkCut(withKept({ anchorUuid: "a2" }), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED }, "no list");
  // The CLI loads from the last compaction on: its list decides.
  const twice = [...twoTurns(), ...compactedAfter([]), ...compactedAfter(["a2"], "2026-11-21T16:40:00.000Z")];
  assert.deepEqual(claudeForkCut(twice.join("\n"), { at: "a2" }), { kind: "cut", at: "a2", afterCompaction: true });
  const lastDropped = [...twoTurns(), ...compactedAfter(["a2"]), ...compactedAfter([], "2026-11-21T16:40:00.000Z")];
  assert.deepEqual(claudeForkCut(lastDropped.join("\n"), { at: "a2" }), { kind: "missed", reason: FORK_CUT_COMPACTED });
});

test("claude: a point not in the session here, or nothing to go by, is said, never guessed", () => {
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { at: "elsewhere" }), { kind: "missed", reason: FORK_CUT_NOT_IN_SESSION });
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), {}), { kind: "missed", reason: FORK_CUT_NO_TURN_BY_THEN });
  // A user message's uuid is not a point (the flag takes an assistant message).
  assert.deepEqual(claudeForkCut(twoTurns().join("\n"), { at: "u2" }), { kind: "missed", reason: FORK_CUT_NOT_IN_SESSION });
});

test("claude: a subagent's messages are not the conversation's", () => {
  const withSubagent = [...twoTurns(), assistant("sub", "2026-11-21T16:24:00.000Z", "sub work", { isSidechain: true })];
  assert.deepEqual(claudeForkCut(withSubagent.join("\n"), { at: "a2" }), { kind: "cut", at: "a2" });
  assert.deepEqual(claudeForkCut(withSubagent.join("\n"), { at: "sub" }), { kind: "missed", reason: FORK_CUT_NOT_IN_SESSION });
});

test("claude: lines that are not JSON are skipped", () => {
  assert.deepEqual(claudeForkCut(["{\"type\":\"user\" broken", ...twoTurns()].join("\n"), { at: "a1" }), { kind: "cut", at: "a1" });
});

// Turn ids as Codex 0.155.1 made them on a throwaway thread (2026-11-21):
// UUIDv7, made when the turn started.
const TURN_1 = "01a1feed-3311-7760-8525-235aaa841192"; // started 16:25:20.401Z, completed 16:25:25
const TURN_2 = "01a1feed-46a3-71b1-91a2-bdb954f85164"; // started 16:25:25.411Z, completed 16:25:27

test("codex: a turn id says when it started", () => {
  assert.equal(new Date(uuidV7Ms(TURN_1)!).toISOString(), "2026-11-21T16:25:20.401Z");
  assert.equal(uuidV7Ms("8c1f0a6e-5c1b-4a8e-9f00-1b2c3d4e5f60"), undefined, "a UUIDv4 does not");
  assert.equal(uuidV7Ms("turn-1"), undefined);
});

test("codex: a reply from before its turn was recorded ends with the last turn that started before it finished", () => {
  const turns = [
    { id: TURN_2, status: "completed", startedAt: 1795278325, completedAt: 1795278327 },
    { id: TURN_1, status: "completed", startedAt: 1795278320, completedAt: 1795278325 }
  ];
  // The first reply was written at 16:25:25.409, between turn 1's end and turn 2's start.
  assert.deepEqual(codexForkCut(turns, "2026-11-21T16:25:25.409Z", true), { kind: "cut", at: TURN_1 });
  assert.deepEqual(codexForkCut(turns, "2026-11-21T16:25:27.900Z", true), { kind: "cut", at: TURN_2 }, "the newest: given all the same, so a turn started meanwhile stays out");
  assert.deepEqual(codexForkCut(turns, "2026-11-21T16:25:00.000Z", true), { kind: "missed", reason: FORK_CUT_NO_TURN_BY_THEN });
  assert.equal(codexForkCut(turns, "2026-11-21T16:25:00.000Z", false), undefined, "older turns may still be listed");
});

test("codex: a turn still running is never the point, and ids that do not say when go by their completion", () => {
  const running = [{ id: "01a1fef0-0000-7000-8000-000000000000", status: "inProgress", startedAt: 1795278400, completedAt: null },
    { id: TURN_2, status: "completed", startedAt: 1795278325, completedAt: 1795278327 }];
  assert.deepEqual(codexForkCut(running, "2026-11-21T16:30:00.000Z", true), { kind: "cut", at: TURN_2 });
  const plain = [{ id: "t-2", status: "completed", startedAt: 1795278325, completedAt: 1795278327 },
    { id: "t-1", status: "failed", startedAt: 1795278320, completedAt: 1795278325 }];
  assert.deepEqual(codexForkCut(plain, "2026-11-21T16:25:25.409Z", true), { kind: "cut", at: "t-1" });
});

test("the CLIs refuse an unknown point in their own words, and only those count", () => {
  assert.equal(isForkCutMissingError("claude warm process exited with code 1: No message found with message.uuid of: 00000000-0000-4000-8000-000000000000"), true);
  assert.equal(isForkCutMissingError("{\"code\":-32600,\"message\":\"turn not found: 019a0000-0000-7000-8000-000000000000\"}"), true);
  assert.equal(isForkCutMissingError("Failed to fork session abc: invalid_argument: conversation abc has no step 99999 to fork at"), true);
  assert.equal(isForkCutMissingError('fork point message "bad" is not a message of this agent'), true);
  for (const other of ["No conversation found with session ID: x", "Session not found: abc", "Model not found", "step 5 failed", undefined]) {
    assert.equal(isForkCutMissingError(other), false, String(other));
  }
});

test("antigravity: finishedBy picks the highest PLANNER_RESPONSE step_index written by then, and unreadable files report missed", async () => {
  const transcript = [
    JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-12-18T10:00:00Z" }),
    JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", created_at: "2026-12-18T10:00:05Z" }),
    JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-18T10:00:02Z" }),
    JSON.stringify({ step_index: 5, type: "PLANNER_RESPONSE", created_at: "2026-12-18T10:00:10Z" }),
    "{broken"
  ].join("\n");
  assert.deepEqual(antigravityForkCut(transcript, "2026-12-18T10:00:06.000Z"), { kind: "cut", at: "step-3" });
  assert.deepEqual(antigravityForkCut(transcript, "2026-12-18T09:59:59.000Z"), { kind: "missed", reason: FORK_CUT_NO_TURN_BY_THEN });
  assert.deepEqual(await readAntigravityForkCut("/nonexistent/agy-transcript.jsonl", "2026-12-18T10:00:06.000Z"), { kind: "missed", reason: FORK_CUT_TRANSCRIPT_UNREADABLE });
});
