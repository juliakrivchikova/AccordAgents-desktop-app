import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import test from "node:test";
import { cliParts } from "./cliAgents/test/cliParts";
import { makeRunner, testProcessExists } from "./cliAgents/test/runnerFixtures";
import type { WarmAgentEntry } from "./cliAgents/types";
import { readPosixProcessTableAsync } from "./processTermination";

/** A member's CLI process with a shell under it that ignores SIGTERM and a
 *  background command of its own, as a member's process carries them. */
function memberProcess(): ChildProcessWithoutNullStreams {
  return spawn("/bin/sh", ["-c", "sh -c 'trap \"\" TERM; sleep 300' & sleep 300 & wait"], { stdio: "pipe" }) as ChildProcessWithoutNullStreams;
}

async function descendantsOf(pid: number): Promise<number[]> {
  const rows = (await readPosixProcessTableAsync())!;
  const found: number[] = [];
  const pending = [pid];
  while (pending.length) {
    const parent = pending.pop()!;
    for (const row of rows.values()) if (row.ppid === parent) { found.push(row.pid); pending.push(row.pid); }
  }
  return found;
}

test("the main session's force stop kills the member's own process tree by its pids, SIGTERM then SIGKILL, and nothing else", { skip: process.platform === "win32" }, async () => {
  const runner = makeRunner();
  const child = memberProcess();
  const other = spawn("/bin/sh", ["-c", "sleep 300"], { stdio: "ignore" });
  try {
    let tree: number[] = [];
    for (let tries = 0; tries < 50 && tree.length < 3; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      tree = await descendantsOf(child.pid!);
    }
    assert.ok(tree.length >= 3, `the member's tree is up: ${tree.join(",")}`);
    const entry = {
      key: JSON.stringify({ conversationId: "c-kill", participantId: "p-kill" }), scopeKey: "c-kill:p-kill", providerKind: "claude-code",
      process: child, run: async () => { throw new Error("unused"); }, queue: Promise.resolve(), closed: false
    } as unknown as WarmAgentEntry;
    cliParts(runner).warmAgents.entries.set(entry.key, entry);
    const killed = await runner.killMemberProcesses("c-kill", "p-kill", "test-kill");
    assert.ok(killed.processes >= 4, `the shell and everything under it: ${killed.processes}`);
    assert.equal(killed.survivors, 0, "the shell that ignored SIGTERM is gone too (SIGKILL)");
    assert.equal(testProcessExists(child.pid!), false);
    for (const pid of tree) assert.equal(testProcessExists(pid), false, `pid ${pid} of the member is gone`);
    assert.equal(testProcessExists(other.pid!), true, "a process outside the member's tree is not touched");
    assert.equal(cliParts(runner).warmAgents.entries.size, 0, "its next turn starts a new process");
  } finally {
    other.kill("SIGKILL");
    child.kill("SIGKILL");
  }
});

test("a force stop of a member whose process exited never takes a process that reuses its pid, nor its children", { skip: process.platform === "win32" }, async () => {
  const runner = makeRunner();
  // Holds the pid the member's exited process had, with a child of its own.
  const stranger = memberProcess();
  try {
    let tree: number[] = [];
    for (let tries = 0; tries < 50 && tree.length < 3; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      tree = await descendantsOf(stranger.pid!);
    }
    assert.ok(tree.length >= 3, `the other process's tree is up: ${tree.join(",")}`);
    // An ACP member's process as its handle keeps it once it exited: its pid,
    // and no identity of its own recorded.
    const exited = { pid: stranger.pid, exitCode: 0, signalCode: null, once: () => undefined, on: () => undefined };
    const entry = {
      key: JSON.stringify({ conversationId: "c-reused", participantId: "p-reused" }), scopeKey: "c-reused:p-reused", providerKind: "grok-cli",
      process: exited, run: async () => { throw new Error("unused"); }, queue: Promise.resolve(), closed: false
    } as unknown as WarmAgentEntry;
    cliParts(runner).warmAgents.entries.set(entry.key, entry);
    const killed = await runner.killMemberProcesses("c-reused", "p-reused", "test-kill");
    assert.equal(killed.processes, 0, "nothing of its own runs");
    assert.equal(testProcessExists(stranger.pid!), true);
    for (const pid of tree) assert.equal(testProcessExists(pid), true, `pid ${pid} under the other process runs on`);
  } finally {
    for (const pid of await descendantsOf(stranger.pid!)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    stranger.kill("SIGKILL");
  }
});
