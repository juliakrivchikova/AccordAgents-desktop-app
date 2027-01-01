import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { claudeBegunToolActivity, type ClaudeToolActivityContext } from "../../cliToolActivity";
import { emitClaudeToolRows } from "../../cliAgents/claude/replies";
import { noteGrokBegunCalls, type GrokBegunCalls } from "../../cliAgents/grok/grokAcpEvents";
import type { CliAgentOutputCallback } from "../../cliAgents/types";
import { chatLiveReplyPieces } from "../../../../shared/liveReplyOrder";
import type { ChatAgentActivityEvent, ReviewProgress } from "../../../../shared/types";
import { chatParts } from "../test/chatParts";
import { chatParticipant, testService } from "../test/permissionFixtures";

const STARTED = Date.parse("2027-01-01T08:00:00.000Z");

type Step = [at: number, run: (out: CliAgentOutputCallback) => void];

/** The live line over time ("500 Write"; "-" without one), and what the reply keeps. */
function play(t: TestContext, steps: Step[], until: number): { line: string[]; kept: ChatAgentActivityEvent[]; shown: ReviewProgress[] } {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: STARTED });
  const line: string[] = [];
  const shown: ReviewProgress[] = [];
  const sink = chatParts(testService().service as any).pendingReplies.createAgentProgressSink("run-1", (progress: ReviewProgress) => {
    shown.push(progress);
    const agent = progress.agentProgress;
    if (agent?.state !== "running") return;
    const last = chatLiveReplyPieces(agent.partialContent ?? "", agent.activityEvents ?? [], []).at(-1);
    const words = last?.kind === "steps" && last.live ? last.events.at(-1)!.label : "-";
    if (line.at(-1)?.replace(/^\d+ /, "") !== words) line.push(`${Date.now() - STARTED} ${words}`);
  }, chatParticipant("claude-code"), "message-1");
  for (let now = 0; now <= until; now += 1) {
    for (const [at, run] of steps) if (at === now) run(sink.emit);
    t.mock.timers.tick(1);
  }
  const kept = sink.withActivity(undefined)?.activityEvents ?? [];
  sink.finish();
  return { line, kept, shown };
}

const context = (): ClaudeToolActivityContext => ({ cwd: "/repo", mcpServerNames: new Map() });
const stream = (event: Record<string, unknown>, extra = {}) => ({ type: "stream_event", event, ...extra });
const message = (id: string) => stream({ type: "message_start", message: { id } });
const begins = (id: string, name: string, extra = {}) => stream({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name, input: {} } }, extra);
const call = (messageId: string, id: string, name: string, input: Record<string, unknown>) => ({ type: "assistant", message: { id: messageId, content: [{ type: "tool_use", id, name, input }] } });
const words = (text: string): Step[1] => (out) => out({ kind: "text", text, cumulative: text });

/** Claude Code's records, each at its time. */
function claude(records: Array<[number, unknown]>): Step[] {
  const tools = context();
  return records.map(([at, record]) => [at, (out) => emitClaudeToolRows(out, record, tools)]);
}

test("a call the member writes is the live line from its start, and its row takes the same place with its full words", (t) => {
  const { line, kept, shown } = play(t, [[0, words("Now the file.")], ...claude([
    [10, message("m1")], [20, begins("t1", "Write")], [9_000, call("m1", "t1", "Write", { file_path: "/repo/big.md" })]
  ])], 9_500);
  assert.deepEqual(line, ["0 -", "520 Write", "9000 Write(big.md)"]);
  // One row all along, and the reply keeps it as if it had come whole: its time is the call's.
  assert.deepEqual([...new Set(shown.flatMap((progress) => progress.agentProgress?.activityEvents ?? []).map((event) => event.id))], ["run-1:activity:1"]);
  assert.deepEqual(kept.map(({ sequence, label, status, createdAt }) => ({ sequence, label, status, createdAt })), [
    { sequence: 1, label: "Write(big.md)", status: "started", createdAt: "2027-01-01T08:00:09.000Z" }
  ]);
  // Nothing is sent while the arguments are written: the words, the line, the call.
  assert.equal(shown.filter((progress) => progress.agentProgress?.state === "running").length, 3);
});

test("no flicker: a short call has its own words only, and the words of a longer one stay long enough to be read", (t) => {
  const bash = (writtenIn: number) => claude([[0, message("m1")], [0, begins("t1", "Bash")], [writtenIn, call("m1", "t1", "Bash", { command: "ls" })]]);
  assert.deepEqual(play(t, bash(400), 2_000).line, ["400 Running ls"]);
  t.mock.timers.reset();
  assert.deepEqual(play(t, bash(600), 2_000).line, ["500 Running 1 shell command…", "1200 Running ls"]);
  t.mock.timers.reset();
  assert.deepEqual(play(t, bash(1_600), 2_000).line, ["500 Running 1 shell command…", "1600 Running ls"]);
  t.mock.timers.reset();
  // Two calls of one message: the first one's own words are not a flash between the two.
  const two = play(t, claude([
    [0, message("m1")], [0, begins("t1", "Read")], [900, begins("t2", "Read")], [905, call("m1", "t1", "Read", { file_path: "/repo/a" })],
    [3_000, call("m1", "t2", "Read", { file_path: "/repo/b" })]
  ]), 4_000);
  assert.deepEqual(two.line, ["500 Reading 1 file…", "1200 Reading a", "1900 Reading 1 file…", "3000 Reading b"]);
  assert.deepEqual(two.kept.map((event) => event.label), ["Reading a", "Reading b"]);
});

test("a call that is never made leaves no row and no step: its request made again, another answer, Stop", (t) => {
  const begun = (after: Array<[number, unknown]>) => claude([[0, message("m1")], [0, begins("t1", "Write")], ...after]);
  for (const after of [{ type: "system", subtype: "api_retry", attempt: 1 }, message("m2"), { type: "assistant", message: { id: "m9", content: [{ type: "text", text: "Hi" }] } }]) {
    const { line, kept } = play(t, begun([[2_000, after]]), 3_000);
    assert.deepEqual([line, kept], [["500 Write", "2000 -"], []]);
    t.mock.timers.reset();
  }
  const stopped = play(t, begun([]), 3_000);
  assert.deepEqual(stopped.kept, []);
  assert.deepEqual(stopped.shown.at(-2)?.agentProgress?.activityEvents, [], "the last steps a machine hands over have none either");
});

test("a call with no row of its own has none while it is written; a subagent's is not the member's", (t) => {
  const { line } = play(t, claude([
    [0, message("m1")], [0, begins("t1", "ExitPlanMode")], [1_000, begins("t2", "TaskCreate")], [2_000, begins("t3", "Bash", { parent_tool_use_id: "agent" })]
  ]), 4_000);
  assert.deepEqual(line, []);
  assert.deepEqual(["Bash", "Grep", "Edit", "mcp__papers__revise_paper", "ToolSearch"].map((name) => claudeBegunToolActivity(name, context()).label),
    ["Running 1 shell command…", "Searching for 1 pattern…", "Update", "papers - revise_paper (MCP)", "ToolSearch"]);
});

test("Grok: a call it writes shows in its terminal's words until the call comes, and goes when it never does", (t) => {
  const begun: GrokBegunCalls = { ids: new Set() };
  const says = (at: number, update: Record<string, unknown>): Step => [at, (out) => noteGrokBegunCalls(begun, update, out)];
  const chunk = (id: string, name: string) => ({ sessionUpdate: "tool_call_delta_chunk", tool_call_id: id, tool_index: 0, name, arguments_delta: "" });
  const made = (at: number, id: string, text: string): Step => [at, (out) => {
    noteGrokBegunCalls(begun, { sessionUpdate: "tool_call", toolCallId: id }, out);
    out({ kind: "tool", text, activityItemId: id });
  }];
  const { line, kept } = play(t, [
    says(0, chunk("c1", "write")), says(100, { sessionUpdate: "tool_call_delta_chunk", tool_index: 0, arguments_delta: "{" }),
    // Its answer is asked for again.
    says(2_000, { sessionUpdate: "retry_state", type: "retrying", attempt: 1 }), says(3_000, chunk("c2", "read_file")), says(4_000, chunk("c3", "grep")),
    says(5_000, { sessionUpdate: "response_completed" }), made(5_001, "c2", "Read `a.txt`"),
    // Its next answer begins, c3 was never made.
    says(7_000, { sessionUpdate: "agent_message_chunk" })
  ], 8_000);
  assert.deepEqual(line, ["500 Writing file…", "2000 -", "3500 Preparing read_file…", "4500 Preparing grep…", "7000 Read `a.txt`"]);
  assert.deepEqual(kept.map((event) => event.label), ["Read `a.txt`"]);
});
