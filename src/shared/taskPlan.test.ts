import assert from "node:assert/strict";
import test from "node:test";
import { acpPlanOp, antigravityStepsPlanOp, applyPlanOp, claudeToolPlanOp, claudeToolResultPlanOp, codexPlanOp, planSteps, type PlanStep } from "./taskPlan";

test("Claude Code's task list: TaskCreate's answer adds a step by its id, TaskUpdate moves or drops it, TodoWrite gives the whole list", () => {
  let plan: PlanStep[] = [];
  plan = applyPlanOp(plan, claudeToolResultPlanOp([{ type: "text", text: "Task #1 created successfully: Reproduce the hang" }])!);
  plan = applyPlanOp(plan, claudeToolResultPlanOp("Task #2 created successfully: Fix the storage call")!);
  plan = applyPlanOp(plan, claudeToolResultPlanOp("Task #3 created successfully: Drop me")!);
  plan = applyPlanOp(plan, claudeToolPlanOp("TaskUpdate", { id: "1", status: "completed" })!); // Claude Code 2.1.333 says `id`
  plan = applyPlanOp(plan, claudeToolPlanOp("TaskUpdate", { taskId: "2", status: "in_progress", subject: "Fix the storage call (cap at 2 MB)" })!);
  plan = applyPlanOp(plan, claudeToolPlanOp("TaskUpdate", { taskId: "3", status: "deleted" })!);
  assert.deepEqual(planSteps(plan), [
    { text: "Reproduce the hang", status: "completed" },
    { text: "Fix the storage call (cap at 2 MB)", status: "in_progress" }
  ]);
  // The same task created twice (a retried answer) is one step; an unknown id changes nothing.
  assert.equal(applyPlanOp(plan, { add: { id: "1", text: "Again" } }).length, 2);
  assert.deepEqual(applyPlanOp(plan, { update: { id: "9", status: "completed" } }), plan);
  const todos = claudeToolPlanOp("TodoWrite", { todos: [{ content: "A", status: "completed", activeForm: "Doing A" }, { content: "B", status: "in_progress" }, { content: " " }] })!;
  assert.deepEqual(applyPlanOp(plan, todos), [{ text: "A", status: "completed" }, { text: "B", status: "in_progress" }]);
  assert.equal(claudeToolPlanOp("Bash", { command: "ls" }), undefined);
  assert.equal(claudeToolResultPlanOp("Updated task #2 status"), undefined);
});

test("Codex's turn plan and Grok's ACP plan are whole lists, in their own status words", () => {
  assert.deepEqual(codexPlanOp({ threadId: "t", turnId: "u", plan: [{ step: "Read", status: "completed" }, { step: "Write", status: "inProgress" }, { step: "Test", status: "pending" }] }), {
    replace: [{ text: "Read", status: "completed" }, { text: "Write", status: "in_progress" }, { text: "Test", status: "pending" }]
  });
  assert.deepEqual(acpPlanOp({ sessionUpdate: "plan", entries: [{ content: "Probe", priority: "high", status: "in_progress" }] }), { replace: [{ text: "Probe", status: "in_progress" }] });
  assert.equal(acpPlanOp({ sessionUpdate: "agent_message_chunk" }), undefined);
  // At most 100 steps of 500 characters.
  const long = codexPlanOp({ plan: Array.from({ length: 150 }, (_, index) => ({ step: `${"x".repeat(600)}${index}`, status: "pending" })) })!;
  const kept = applyPlanOp([], long);
  assert.equal(kept.length, 100);
  assert.equal(kept[0].text.length, 500);
});

test("Antigravity's update_steps is its whole step list: over ACP as JSON, in its transcript as JSON text", () => {
  // agy 1.5.25 over ACP (probed 2026-12-06): the tool_call's rawInput.
  const acp = { steps: [{ status: "done", title: "Write a.txt with one" }, { status: "in_progress", title: "Write b.txt with two" }, { status: "pending", title: "Say done" }] };
  assert.deepEqual(antigravityStepsPlanOp("update_steps", acp), {
    replace: [{ text: "Write a.txt with one", status: "completed" }, { text: "Write b.txt with two", status: "in_progress" }, { text: "Say done", status: "pending" }]
  });
  // Its transcript (print mode) keeps the arguments as JSON text.
  assert.deepEqual(antigravityStepsPlanOp("update_steps", { steps: JSON.stringify(acp.steps) }), antigravityStepsPlanOp("update_steps", acp));
  // A skipped or failed step is not done, as agy's own "N/M steps" counts it; a step with no title is left out.
  assert.deepEqual(antigravityStepsPlanOp("update_steps", { steps: [{ status: "skipped", title: "A" }, { status: "failed", title: "B" }, { status: "done", title: " " }] }), {
    replace: [{ text: "A", status: "pending" }, { text: "B", status: "pending" }]
  });
  assert.equal(antigravityStepsPlanOp("run_command", acp), undefined);
  // An empty list clears the plan; a list none of whose steps reads is not an empty plan.
  assert.deepEqual(antigravityStepsPlanOp("update_steps", { steps: [] }), { replace: [] });
  assert.equal(antigravityStepsPlanOp("update_steps", { steps: [{ description: "x", status: "pending" }] }), undefined);
  assert.equal(antigravityStepsPlanOp("update_steps", { steps: "not json" }), undefined);
  assert.equal(antigravityStepsPlanOp("update_steps", undefined), undefined);
});
