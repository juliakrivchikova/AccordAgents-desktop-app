import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CliAgentRunner } from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";
import { writeCodexAppServerFixture } from "./cliAgents/test/runnerFixtures";

/** Runs a turn in which a server first asks something of its own, then Codex
 *  asks to run its tool. The turn ends once the tool's request is answered, or
 *  Codex takes it back (`withdrawn`); what Codex got is in `answers`. */
async function askedTurn(
  answer: (request: { method: string; signal: AbortSignal }, stop: () => void) => Promise<unknown>,
  options: { withdrawn?: boolean; timeoutMs?: number } = {}
) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-codex-mcp-approval-"));
  const log = path.join(dir, "answers.jsonl");
  const codex = await writeCodexAppServerFixture(dir, `#!/usr/bin/env node
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const ask = (id, rest) => send({ id, method: "mcpServer/elicitation/request", params: {
  threadId: "thread-mcp", turnId: "turn-mcp", serverName: "docs", mode: "form", message: "Allow?", _meta: null, requestedSchema: { type: "object", properties: {} }, ...rest
} });
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: { userAgent: "fake-codex", platformFamily: "unix", platformOsName: "macos", platformArch: "arm64" } });
  else if (message.method === "thread/start") send({ id: message.id, result: { thread: { id: "thread-mcp" }, model: "gpt-5" } });
  else if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "turn-mcp" } } });
    send({ method: "turn/started", params: { threadId: "thread-mcp", turn: { id: "turn-mcp" } } });
    ask("own-form", { requestedSchema: { type: "object", properties: { name: { type: "string" } } } });
  } else if (message.id === "own-form" || message.id === "tool") {
    require("node:fs").appendFileSync(${JSON.stringify(log)}, line + "\\n");
    if (message.id === "own-form") ask("tool", { _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "create_note" } });
    if (message.id === "own-form" && !${Boolean(options.withdrawn)}) return;
    send({ method: "serverRequest/resolved", params: { threadId: "thread-mcp", requestId: "tool" } });
    send({ method: "turn/completed", params: { threadId: "thread-mcp", turn: { id: "turn-mcp", status: "completed" } } });
  }
});
`);
  const runner = new CliAgentRunner(undefined, undefined, codex) as any;
  const stop = new AbortController();
  const asked: string[] = [];
  try {
    const result = await cliParts(runner).codexRuns.runCodexAppServerWarmOrOneShot({ participant: { id: "codex-mcp", kind: "codex-cli", label: "Codex" }, prompt: "Go.", repoPath: dir, diffMode: undefined, kind: "chat", signal: stop.signal, options: {
      agentMode: "default",
      timeoutMs: options.timeoutMs,
      warm: { conversationId: "mcp", participantId: "codex-mcp", contextKey: "mcp", idleTimeoutMs: 60_000 },
      onCodexServerRequest: (request: { method: string; signal: AbortSignal }) => {
        asked.push(request.method);
        return answer(request, () => stop.abort(new Error("Stopped by user.")));
      }
    } });
    const answers = (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
    return { result, asked, answers };
  } finally {
    await runner.shutdownWarmAgents();
    await rm(dir, { recursive: true, force: true });
  }
}

test("Codex's approval of an MCP tool call is asked and its answer reaches Codex in the same turn; a server's own form is refused as before", async () => {
  const allowed = { action: "accept", content: null, _meta: null };
  const { result, asked, answers } = await askedTurn(async () => allowed);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(asked, ["mcpServer/elicitation/request"], "the server's form asks nobody");
  assert.equal(answers[0].error.code, -32601);
  assert.deepEqual(answers[1], { id: "tool", result: allowed });
});

test("Stop while an MCP tool call waits for its approval tells Codex the call was interrupted", async () => {
  const { result, answers } = await askedTurn((request, stop) => new Promise((_resolve, reject) => {
    request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
    setTimeout(stop, 20);
  }));
  assert.equal(result.ok, false);
  assert.deepEqual(answers[1], { id: "tool", result: { action: "cancel", content: null, _meta: { codex_approval_cancellation_reason: "interrupted" } } });
});

test("Codex taking its request back closes the card, and the turn goes on", async () => {
  let closed = "";
  const { result, answers } = await askedTurn((request) => new Promise((_resolve, reject) => {
    request.signal.addEventListener("abort", () => { closed = String(request.signal.reason); reject(request.signal.reason); }, { once: true });
  }), { withdrawn: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(closed, /resolved this approval request/);
  assert.equal(answers.length, 1, "nothing is answered to a request taken back");
});

test("a message that waits behind an MCP tool's approval goes into the same turn once the call is cancelled, and runs after the turn when it is allowed", { timeout: 30_000 }, async () => {
  for (const action of ["cancel", "accept"]) {
    const dir = await mkdtemp(path.join(tmpdir(), "accord-codex-mcp-steer-"));
    const codex = await writeCodexAppServerFixture(dir, `#!/usr/bin/env node
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const say = (turn, text) => send({ method: "item/completed", params: { threadId: "thread-mcp", turnId: turn, item: { id: "said-" + text, type: "agentMessage", text } } });
const end = (turn) => send({ method: "turn/completed", params: { threadId: "thread-mcp", turn: { id: turn, status: "completed" } } });
let turns = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: { userAgent: "fake-codex", platformFamily: "unix", platformOsName: "macos", platformArch: "arm64" } });
  else if (message.method === "thread/start") send({ id: message.id, result: { thread: { id: "thread-mcp" }, model: "gpt-5" } });
  else if (message.method === "turn/start") {
    const turn = "turn-" + (turns += 1);
    send({ id: message.id, result: { turn: { id: turn } } });
    send({ method: "turn/started", params: { threadId: "thread-mcp", turn: { id: turn } } });
    if (turns > 1) { say(turn, "Ran after the turn."); end(turn); return; }
    send({ id: "tool", method: "mcpServer/elicitation/request", params: { threadId: "thread-mcp", turnId: turn, serverName: "docs", mode: "form", message: "Allow?",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "create_note" }, requestedSchema: { type: "object", properties: {} } } });
  } else if (message.id === "tool" && message.result.action === "accept") { say("turn-1", "Called it."); end("turn-1"); }
  else if (message.method === "turn/steer") { send({ id: message.id, result: { turnId: "turn-1" } }); say("turn-1", "Joined the turn."); end("turn-1"); }
});
`);
    const runner = new CliAgentRunner(undefined, undefined, codex) as any;
    const run = (prompt: string, extra: Record<string, unknown>) => cliParts(runner).codexRuns.runCodexAppServerWarmOrOneShot({
      participant: { id: "codex-mcp", kind: "codex-cli", label: "Codex" }, prompt, repoPath: dir, diffMode: undefined, kind: "chat", signal: undefined,
      options: { agentMode: "default", warm: { conversationId: "mcp", participantId: "codex-mcp", contextKey: "mcp", idleTimeoutMs: 60_000 }, ...extra }
    });
    try {
      const outcomes: string[] = [];
      let second!: Promise<{ content?: string }>;
      const first = await run("Go.", { onCodexServerRequest: () => new Promise((resolve) => {
        second = run("Do it otherwise.", { steerIntoRunningTurn: (outcome: string) => {
          outcomes.push(outcome);
          if (outcome === "after-turn") resolve({ action, content: null, _meta: null });
        } });
      }) });
      const reply = await second;
      assert.deepEqual(outcomes, action === "cancel" ? ["after-turn", "steered"] : ["after-turn"], action);
      assert.equal(Boolean(first.turnContinues), action === "cancel", action);
      assert.equal(reply.content?.trim(), action === "cancel" ? "Joined the turn." : "Ran after the turn.", action);
    } finally {
      await runner.shutdownWarmAgents();
      await rm(dir, { recursive: true, force: true });
    }
  }
});
