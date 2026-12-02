import assert from "node:assert/strict";
import test from "node:test";
import type { HubTasksRequest, TaskResult, TaskSummary } from "../../shared/tasks";
import type { Conversation } from "../../shared/types";
import { TaskSync } from "./taskSync";

function task(patch: Partial<TaskSummary>): TaskSummary {
  return {
    id: "task-0001", project: "", title: "Fix", column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 1,
    createdAt: "", updatedAt: "", createdBy: "@main", updatedBy: "@main", columnAt: "", columnSeq: 1, movedBy: "@main",
    assignee: { participantId: "nora-id", handle: "nora" }, labels: {}, ...patch
  };
}

function chat(patch: Record<string, unknown> = {}, messages: unknown[] = []): Conversation {
  return { id: "chat-1", messages, metadata: { participants: [{ id: "nora-id", handle: "nora" }], ...patch } } as unknown as Conversation;
}

test("an open task gets its assignee's plan and live state, each sent once, and nothing for others' members", async () => {
  const sent: HubTasksRequest[] = [];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: [task({}), task({ id: "task-0002", assignee: undefined })] } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as HubTasksRequest);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z") });
  await sync.refresh();
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Running npm test",
    plan: [{ text: "Repro", status: "completed" }, { text: "Fix", status: "in_progress" }] } });
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "other-id", participantLabel: "@other", state: "running", plan: [{ text: "X", status: "pending" }] } });
  sync.noteChat(chat({ activeRunIds: ["run-1"], participantRunIds: { "nora-id": ["run-1"] } }));
  await sync.settle();
  const first = sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>;
  assert.equal(first.entries.length, 1);
  assert.deepEqual(first.entries[0].plan, [{ text: "Repro", status: "completed" }, { text: "Fix", status: "in_progress" }]);
  assert.ok(first.entries[0].live, "live state sent");
  const count = sent.length;
  // The same again: nothing sent.
  sync.noteChat(chat({ activeRunIds: ["run-1"], participantRunIds: { "nora-id": ["run-1"] } }));
  await sync.settle();
  assert.equal(sent.length, count);
  // Removed from the chat, then the chat archived.
  sync.noteChat(chat({ participants: [] }));
  await sync.settle();
  assert.equal((sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>).entries[0].live?.state, "removed");
  sync.noteChat(chat({ archived: true }));
  await sync.settle();
  assert.equal((sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>).entries[0].live?.state, "archived");
  // Another chat's snapshot touches nothing.
  sync.noteChat({ ...chat({ participants: [] }), id: "chat-9" });
  await sync.settle();
  assert.equal((sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>).entries[0].live?.state, "archived");
});

test("a task closed while its assignee is still at it keeps its plan current until that turn ends, then is let go", async () => {
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  let open = [task({})];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: open } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z") });
  const running = chat({ activeRunIds: ["run-1"] }, [{ id: "m", role: "participant", participantId: "nora-id", status: "pending", content: "", createdAt: "", metadata: { runId: "run-1" } }]);
  const progress = (plan: Array<{ text: string; status: "completed" | "in_progress" | "pending" }>) => sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "",
    agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Writing", plan } });
  await sync.refresh();
  progress([{ text: "Write", status: "in_progress" }, { text: "Check", status: "pending" }]);
  sync.noteChat(running);
  await sync.settle();
  assert.equal(sent.at(-1)?.entries[0].live?.state, "running");
  // Nora moves her own task to Done and goes on checking.
  open = [];
  await sync.refresh();
  progress([{ text: "Write", status: "completed" }, { text: "Check", status: "completed" }]);
  sync.noteChat(running);
  await sync.settle();
  assert.deepEqual(sent.at(-1)?.entries[0].plan, [{ text: "Write", status: "completed" }, { text: "Check", status: "completed" }]);
  // Her turn ends: its last state goes, and the task is let go.
  sync.noteChat(chat());
  await sync.settle();
  assert.equal(sent.at(-1)?.entries[0].live?.state, "idle");
  const count = sent.length;
  progress([{ text: "Other work", status: "in_progress" }]);
  sync.noteChat(running);
  await sync.settle();
  assert.equal(sent.length, count, "a closed task is not written again");
});
