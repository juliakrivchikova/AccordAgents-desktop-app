import {
  TASK_PLAN_MAX_STEPS, TASK_PLAN_STEP_MAX_CHARS, taskProgress, type TaskPlanStep, type TaskPlanStepStatus, type TaskPlanWritten, type TaskResult
} from "../shared/tasks";
import type { TaskCommentActor } from "./hubTaskComments";
import { quote } from "./memoryRows";
import {
  TASK_BUMP_SQL, TASK_SEQ_SQL, checkedPlan, membersJson, oneLine, rowMembers, storedPlan, type StoredAgentPlan, type StoredMember, type TaskRow
} from "./taskRows";

/**
 * A member's own plan of steps (the User, 2026-12-03): a CLI without a list
 * of its own (Claude Code on 5.x models, Antigravity) writes its working
 * steps with app_tasks_plan, into its task as its assignee or into its own
 * part of a split one, shown where a CLI's list is (the Plan block, "2/6").
 *
 * One plan shows on a task or a part, whichever wrote last: a member's
 * write takes the place of its CLI's list, its CLI's next list (synced by
 * the computer) takes the place of the member's. Members whose CLI keeps a
 * list are told to keep that one, so normally only one source writes. A
 * sync's clearing takes only a CLI's list: the member's own plan names its
 * writer. Either goes when the task is given to another member or to none
 * (assigneesPlan, chatChanged), or moves to its writer's part when the task
 * is split (memberAdded). Like a sync, never
 * a new version or a history line, and it never holds the task back from
 * Done.
 */

const STATUSES: readonly TaskPlanStepStatus[] = ["pending", "in_progress", "completed"];

/** The steps as a member gave them, or why they are refused. */
function checkedSteps(raw: unknown): TaskPlanStep[] | string {
  if (!Array.isArray(raw)) return "steps is the whole plan: a list of { text, status } (pending, in_progress or completed); [] clears it.";
  if (raw.length > TASK_PLAN_MAX_STEPS) return `A plan has at most ${TASK_PLAN_MAX_STEPS} steps.`;
  const steps: TaskPlanStep[] = [];
  for (const item of raw) {
    const step = item as Partial<TaskPlanStep> | null;
    if (!step || typeof step.text !== "string" || !step.text.trim()) return "Each step has a text.";
    if (!STATUSES.includes(step.status as TaskPlanStepStatus)) return `A step's status is pending, in_progress or completed, not "${oneLine(String(step.status), 40)}".`;
    steps.push({ text: oneLine(step.text, TASK_PLAN_STEP_MAX_CHARS), status: step.status as TaskPlanStepStatus });
  }
  return steps;
}

/** A sync's plan for a task over what plan_json keeps: its CLI's list
 *  replaces any plan; its clearing (null) leaves a member's own. */
export function syncedPlan(stored: string | null, synced: unknown): string | null {
  if (synced === undefined) return stored;
  if (synced === null) return storedPlan(stored) && !Array.isArray(storedPlan(stored)) ? stored : null;
  return JSON.stringify(checkedPlan(synced) ?? []);
}

/** plan_json once the task's assignee may have changed: a plan is its
 *  assignee's (its CLI's list or its own), so a task given to another member,
 *  or to none (chatChanged), keeps none of it, whether or not the computer
 *  that synced the list is on. */
export function assigneesPlan(before: TaskRow["assigneeId"], row: Pick<TaskRow, "planJson" | "assigneeId">): string | null {
  if (before !== row.assigneeId) return null;
  const plan = storedPlan(row.planJson);
  return plan && !Array.isArray(plan) && plan.participantId !== row.assigneeId ? null : row.planJson;
}

/** A member's app_tasks_plan on a task it may see (HubTasks.handle,
 *  serialized with the other changes). */
export async function planWritten(io: { run: (sql: string) => Promise<void> }, actor: TaskCommentActor, found: TaskRow, raw: unknown,
  log: (event: string, payload: Record<string, unknown>) => void): Promise<TaskResult<TaskPlanWritten>> {
  const refuse = (message: string): TaskResult<TaskPlanWritten> => ({ ok: false, error: { code: "invalid_request", message } });
  if (actor.kind !== "member") return refuse("A plan of steps is its member's own: only the member working on the task writes it.");
  const steps = checkedSteps(raw);
  if (typeof steps === "string") return refuse(steps);
  const members = rowMembers(found);
  const part = actor.participantId === found.assigneeId ? undefined : members.find((member) => member.participantId === actor.participantId);
  if (!part && actor.participantId !== found.assigneeId) {
    return refuse(`Only the task's assignee writes its plan${members.length ? ", and each of its members its own part's" : ""}; you are neither.`);
  }
  if (!part && members.length) return refuse("This task is split among members: each keeps its own part's plan, and the task has none of its own while you lead it.");
  let replacedCli: boolean;
  let set: string;
  if (part) {
    replacedCli = Boolean(part.plan?.length) && !part.planBy;
    const { plan: _plan, planBy: _by, ...rest } = part;
    const written: StoredMember = steps.length ? { ...rest, plan: steps, planBy: "agent" } : rest;
    set = `members_json = ${nullableJson(membersJson(members.map((member) => member === part ? written : member)))}`;
  } else {
    const before = storedPlan(found.planJson);
    replacedCli = Array.isArray(before) && before.length > 0;
    const own: StoredAgentPlan = { by: "agent", participantId: actor.participantId, steps };
    set = `plan_json = ${steps.length ? quote(JSON.stringify(own)) : "null"}`;
  }
  await io.run(`begin immediate; ${TASK_BUMP_SQL} update hub_tasks set ${set}, change_seq = ${TASK_SEQ_SQL} where id = ${quote(found.id)}; commit;`);
  log("hub.tasks.plan", { taskId: found.id, steps: steps.length, part: Boolean(part), replacedCli, deviceId: actor.deviceId });
  const progress = taskProgress(steps);
  return { ok: true, value: { taskId: found.id, plan: steps, ...(progress ? { progress } : {}), part: Boolean(part), ...(replacedCli ? { replacedCli } : {}) } };
}

function nullableJson(value: string | null): string {
  return value === null ? "null" : quote(value);
}
