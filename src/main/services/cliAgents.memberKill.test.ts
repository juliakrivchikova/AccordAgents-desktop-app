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
