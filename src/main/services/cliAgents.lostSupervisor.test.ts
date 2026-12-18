import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ParticipantConfig } from "../../shared/types";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { applyChatAccessOptionById } from "../../shared/chatAccessModes";
import { CliAgentRunner } from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";
import type { CliAgentRunOptions } from "./cliAgents/types";
import { NativeProcessRegistry } from "./nativeProcessRegistry";
import type { ParticipantRunResult } from "./providers";

// A member's supervisor dies while its CLI idles (the app runs on): the CLI
// counts as exited, and the member's next message starts a new one instead
// of going to the dead process. Codex and the ACP CLIs (Grok here) kept the
// dead process before, and that message failed.

const FAKE_CODEX = `#!/usr/bin/env node
const readline = require("node:readline");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: { userAgent: "fake-codex", platformFamily: "unix", platformOsName: "macos", platformArch: "arm64" } });
  else if (message.method === "thread/start" || message.method === "thread/resume") send({ id: message.id, result: { thread: { id: "thread-fixture" }, model: "gpt-fixture" } });
  else if (message.method === "turn/start") {
    send({ id: message.id, result: { turn: { id: "turn-fixture" } } });
    const text = "pid " + process.pid;
    send({ method: "item/completed", params: { threadId: "thread-fixture", turnId: "turn-fixture", item: { id: "agent-fixture", type: "agentMessage", text } } });
    send({ method: "turn/completed", params: { threadId: "thread-fixture", turn: { id: "turn-fixture", status: "completed" } } });
  }
});
`;

const FAKE_ACP = `
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: 1 } });
    else if (message.method === "session/new") send({ id: message.id, result: { sessionId: "new-session" } });
    else if (message.method === "session/resume") send({ id: message.id, result: {} });
    else if (message.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: message.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "pid " + process.pid } } } });
      send({ id: message.id, result: { stopReason: "end_turn" } });
    } else if (message.id !== undefined && message.method) send({ id: message.id, result: {} });
  }
});
`;

async function nativeRunner(directory: string, codexExecutable?: string): Promise<{ runner: CliAgentRunner; registry: NativeProcessRegistry; dbPath: string }> {
  const dbPath = path.join(directory, "native-processes.sqlite3");
  const runner = new CliAgentRunner(undefined, undefined, { ...(codexExecutable ? { codexExecutable } : {}), nativeProcessDbPath: dbPath });
  const registry = new NativeProcessRegistry(dbPath);
  return { runner, registry, dbPath };
}

/** The member's supervisor is killed; its process goes with it. */
async function loseSupervisor(runner: CliAgentRunner, registry: NativeProcessRegistry, scope: string): Promise<number> {
  await registry.init();
  const lease = (await registry.get(scope))!;
  assert.equal(lease.phase, "running");
  const entry = [...cliParts(runner).warmAgents.entries.values()][0]!;
  const closed = new Promise<void>((resolve) => entry.process.once("close", () => resolve()));
  process.kill(lease.supervisor.pid, "SIGKILL");
  await closed;
  return lease.generation;
}

function replyPid(result: ParticipantRunResult): number {
  assert.equal(result.ok, true, JSON.stringify(result));
  return Number(/pid (\d+)/.exec(result.content)?.[1]);
}

test("a Codex member whose supervisor died while it idled answers its next message from a new process", { skip: process.platform === "win32", timeout: 30_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accord-lost-supervisor-codex-"));
  await writeFile(path.join(directory, "app-server"), FAKE_CODEX, "utf8");
  const { runner, registry } = await nativeRunner(directory, process.execPath);
  const member: ParticipantConfig = { id: "codex-1", kind: "codex-cli", label: "Codex", enabled: true } as ParticipantConfig;
  const options: CliAgentRunOptions = {
    agentMode: "default",
    warm: { conversationId: "c-lost", participantId: "codex-1", contextKey: "k", idleTimeoutMs: 60_000 }
  };
  const run = () => cliParts(runner).codexRuns.runCodexAppServerWarmOrOneShot({ participant: member, prompt: "Say your pid.", repoPath: directory, diffMode: undefined, kind: "chat", signal: undefined, options });
  try {
    const first = replyPid(await run());
    const generation = await loseSupervisor(runner, registry, "c-lost:codex-1");
    const second = replyPid(await run());
    assert.notEqual(second, first, "a new CLI process answered");
    assert.equal((await registry.get("c-lost:codex-1"))?.generation, generation + 1);
  } finally {
    await runner.shutdownWarmAgents();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a Grok (ACP) member whose supervisor died while it idled answers its next message from a new process", { skip: process.platform === "win32", timeout: 30_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accord-lost-supervisor-acp-"));
  const agent = path.join(directory, "fake-acp.js");
  const executable = path.join(directory, "grok");
  await writeFile(agent, FAKE_ACP, "utf8");
  await writeFile(executable, `#!/bin/sh\nexec "${process.execPath}" "${agent}"\n`, "utf8");
  await chmod(executable, 0o755);
  const { runner, registry } = await nativeRunner(directory);
  cliParts(runner).cliRuns.providerExecutableForRun = async () => executable;
  const member: ParticipantConfig = { id: "grok-1", kind: "grok-cli", label: "Grok", enabled: true } as ParticipantConfig;
  const applied = applyChatAccessOptionById("grok-cli", "default", defaultChatAgentPermissions());
  const options: CliAgentRunOptions = {
    agentMode: applied.agentMode, permissions: applied.permissions,
    warm: { conversationId: "c-lost", participantId: "grok-1", contextKey: "k", idleTimeoutMs: 60_000 }
  };
  const run = () => cliParts(runner).grokRuns.runGrok({ participant: member, prompt: "Say your pid.", repoPath: directory, kind: "chat", signal: undefined, options });
  try {
    const first = replyPid(await run());
    const generation = await loseSupervisor(runner, registry, "c-lost:grok-1");
    const second = replyPid(await run());
    assert.notEqual(second, first, "a new CLI process answered");
    assert.equal((await registry.get("c-lost:grok-1"))?.generation, generation + 1);
  } finally {
    await runner.shutdownWarmAgents();
    await rm(directory, { recursive: true, force: true });
  }
});
