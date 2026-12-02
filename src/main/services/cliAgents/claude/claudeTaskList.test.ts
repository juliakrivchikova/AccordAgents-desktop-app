import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeTaskListPlan } from "./claudeTaskList";

test("Claude Code's task list on disk is the plan a member's next turn goes on from", async () => {
  const configDir = await mkdtemp(path.join(tmpdir(), "aa-claude-tasks-"));
  try {
    const env = { CLAUDE_CONFIG_DIR: configDir };
    assert.equal(await claudeTaskListPlan("s-1", env), undefined, "no list: none");
    const dir = path.join(configDir, "tasks", "s-1");
    await mkdir(dir, { recursive: true });
    const write = (id: number, subject: string, status: string) => writeFile(path.join(dir, `${id}.json`), JSON.stringify({ id: String(id), subject, description: "", status, blocks: [], blockedBy: [] }));
    await write(10, "Ask the User", "completed");
    await write(2, "Fix the stop path", "in_progress");
    await write(1, "Repro", "completed");
    await write(3, "Dropped", "deleted");
    await writeFile(path.join(dir, "4.json"), "{ half written");
    await writeFile(path.join(dir, ".lock"), "");
    assert.deepEqual(await claudeTaskListPlan("s-1", env), [
      { id: "1", text: "Repro", status: "completed" },
      { id: "2", text: "Fix the stop path", status: "in_progress" },
      { id: "10", text: "Ask the User", status: "completed" }
    ]);
    assert.equal(await claudeTaskListPlan("../s-1", env), undefined, "only a session id");
    assert.equal(await claudeTaskListPlan(undefined, env), undefined);
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
});
