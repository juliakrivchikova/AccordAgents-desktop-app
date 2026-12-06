import { TASK_PLAN_MAX_STEPS, TASK_PLAN_STEP_MAX_CHARS, type TaskPlanStep, type TaskPlanStepStatus } from "./tasks";

/**
 * A member's own plan, as its CLI keeps it (parity 1: nothing is invented):
 * Claude Code's task list (TaskCreate/TaskUpdate, or TodoWrite where it still
 * offers it), Codex's turn plan (turn/plan/updated), Grok's ACP plan,
 * Antigravity's step list (its update_steps tool). Each
 * CLI says what changed; the step list is kept where the CLI runs and goes
 * with the member's live progress and its reply.
 */
export type PlanOp =
  | { replace: PlanStep[] }
  | { add: { id: string; text: string } }
  | { update: { id: string; status?: TaskPlanStepStatus | "deleted"; text?: string } };

/** A step with the CLI's own id when it has one (Claude Code's task #). */
export interface PlanStep extends TaskPlanStep {
  id?: string;
}

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > TASK_PLAN_STEP_MAX_CHARS ? `${flat.slice(0, TASK_PLAN_STEP_MAX_CHARS - 1)}…` : flat;
}

function status(value: unknown): TaskPlanStepStatus {
  if (value === "completed" || value === "done") return "completed";
  if (value === "in_progress" || value === "inProgress" || value === "in-progress") return "in_progress";
  return "pending";
}

/** A plan with one change made. */
export function applyPlanOp(plan: readonly PlanStep[], op: PlanOp): PlanStep[] {
  if ("replace" in op) return op.replace.slice(0, TASK_PLAN_MAX_STEPS);
  if ("add" in op) {
    if (plan.some((step) => step.id === op.add.id)) return [...plan];
    return [...plan, { id: op.add.id, text: cut(op.add.text), status: "pending" as const }].slice(0, TASK_PLAN_MAX_STEPS);
  }
  const { id, status: next, text } = op.update;
  if (next === "deleted") return plan.filter((step) => step.id !== id);
  return plan.map((step) => step.id === id ? { ...step, ...(next ? { status: next } : {}), ...(text ? { text: cut(text) } : {}) } : step);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Claude Code: a tool call of the member's own (not a subagent's). */
export function claudeToolPlanOp(toolName: string, input: unknown): PlanOp | undefined {
  const args = record(input);
  if (!args) return undefined;
  if (toolName === "TodoWrite" && Array.isArray(args.todos)) {
    return {
      replace: args.todos.flatMap((todo) => {
        const item = record(todo);
        const text = typeof item?.content === "string" ? item.content : typeof item?.subject === "string" ? item.subject : "";
        return text.trim() ? [{ text: cut(text), status: status(item?.status) }] : [];
      })
    };
  }
  // The task's id comes as `id` (Claude Code 2.1.333) or `taskId` (earlier).
  const taskId = args.taskId ?? args.id;
  if (toolName === "TaskUpdate" && (typeof taskId === "string" || typeof taskId === "number")) {
    const next = args.status === "deleted" ? "deleted" as const : args.status === undefined ? undefined : status(args.status);
    return { update: { id: String(taskId), ...(next ? { status: next } : {}), ...(typeof args.subject === "string" && args.subject.trim() ? { text: args.subject } : {}) } };
  }
  return undefined;
}

const CLAUDE_TASK_CREATED = /^Task #(\S+) created successfully: ([^\n]+)/;

/** Claude Code: TaskCreate's answer names the new task's id ("Task #3 created successfully: …"). */
export function claudeToolResultPlanOp(content: unknown): PlanOp | undefined {
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.map((part) => typeof record(part)?.text === "string" ? record(part)!.text as string : "").join("") : "";
  const match = CLAUDE_TASK_CREATED.exec(text.trim());
  return match ? { add: { id: match[1], text: match[2] } } : undefined;
}

/** Codex app-server `turn/plan/updated`: the turn's whole plan. */
export function codexPlanOp(params: unknown): PlanOp | undefined {
  const plan = record(params)?.plan;
  if (!Array.isArray(plan)) return undefined;
  return {
    replace: plan.flatMap((entry) => {
      const item = record(entry);
      const text = typeof item?.step === "string" ? item.step : "";
      return text.trim() ? [{ text: cut(text), status: status(item?.status) }] : [];
    })
  };
}

/** ACP `session/update` with `sessionUpdate: "plan"` (Grok): the whole plan. */
export function acpPlanOp(update: unknown): PlanOp | undefined {
  const value = record(update);
  if (value?.sessionUpdate !== "plan" || !Array.isArray(value.entries)) return undefined;
  return {
    replace: value.entries.flatMap((entry) => {
      const item = record(entry);
      const text = typeof item?.content === "string" ? item.content : "";
      return text.trim() ? [{ text: cut(text), status: status(item?.status) }] : [];
    })
  };
}

/** Antigravity's own step list tool (agy 1.5.16+). */
export const ANTIGRAVITY_STEPS_TOOL = "update_steps";

/** Antigravity's own step list: its `update_steps` call, the
 *  whole list (`steps`: `title`, `status` pending, in_progress or done), over
 *  ACP a `tool_call` and in print mode a transcript tool call, whose
 *  arguments agy writes as JSON text. */
export function antigravityStepsPlanOp(toolName: string, input: unknown): PlanOp | undefined {
  const raw = toolName === ANTIGRAVITY_STEPS_TOOL ? record(input)?.steps : undefined;
  let steps: unknown = raw;
  if (typeof raw === "string") {
    try {
      steps = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(steps)) return undefined;
  const replace = steps.flatMap((entry) => {
    const item = record(entry);
    const text = typeof item?.title === "string" ? item.title : "";
    return text.trim() ? [{ text: cut(text), status: status(item?.status) }] : [];
  });
  // A list with steps none of which reads is not an empty plan.
  return steps.length > 0 && replace.length === 0 ? undefined : { replace };
}

/** The plan as a task keeps it (no CLI ids). */
export function planSteps(plan: readonly PlanStep[]): TaskPlanStep[] {
  return plan.map((step) => ({ text: step.text, status: step.status }));
}
