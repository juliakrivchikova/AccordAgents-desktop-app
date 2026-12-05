import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { applyPlanOp, type PlanStep } from "../../../../shared/taskPlan";
import { TASK_PLAN_MAX_STEPS, type TaskPlanStepStatus } from "../../../../shared/tasks";

/**
 * Claude Code's own task list for a session, as the CLI keeps it on disk
 * (`<config dir>/tasks/<session id>/<n>.json`, Claude Code 2.1.333): the
 * plan a member's next turn goes on from (parity 1). A turn cut by a quit
 * never stored its steps on its reply, but the CLI did; none when the
 * session has no list here (a fresh session, a CLI on another machine).
 */
export async function claudeTaskListPlan(sessionId: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<PlanStep[] | undefined> {
  if (!sessionId || !/^[A-Za-z0-9-]+$/.test(sessionId)) return undefined;
  const dir = path.join(env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir(), ".claude"), "tasks", sessionId);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /^\d+\.json$/.test(name));
  } catch {
    return undefined;
  }
  const entries: Array<{ id: string; subject: string; status: TaskPlanStepStatus | "deleted" }> = [];
  for (const name of names.sort((left, right) => Number.parseInt(left, 10) - Number.parseInt(right, 10)).slice(0, TASK_PLAN_MAX_STEPS * 2)) {
    try {
      const value = JSON.parse(await readFile(path.join(dir, name), "utf8")) as { id?: unknown; subject?: unknown; status?: unknown };
      const id = typeof value.id === "string" || typeof value.id === "number" ? String(value.id) : name.replace(/\.json$/, "");
      if (typeof value.subject !== "string" || !value.subject.trim()) continue;
      const status = value.status === "deleted" ? "deleted" : value.status === "completed" ? "completed" : value.status === "in_progress" ? "in_progress" : "pending";
      entries.push({ id, subject: value.subject, status });
    } catch {
      // A file the CLI is writing now: the step comes with its tool call.
    }
  }
  let plan: PlanStep[] = [];
  for (const entry of entries) {
    if (entry.status === "deleted") continue;
    plan = applyPlanOp(plan, { add: { id: entry.id, text: entry.subject } });
    plan = applyPlanOp(plan, { update: { id: entry.id, status: entry.status } });
  }
  return plan.length > 0 ? plan : undefined;
}
