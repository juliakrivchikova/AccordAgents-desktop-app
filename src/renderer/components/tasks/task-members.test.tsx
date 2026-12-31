import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { memberLiveKey } from "../../../shared/taskLive";
import { defaultTaskBoard, type TaskChatTarget, type TaskLive, type TaskMember, type TaskRecord, type TaskSummary } from "../../../shared/tasks";
import type { ConversationSummary } from "../../../shared/types";
import { BoardColumns } from "./board/board-columns";
import { boardLanes } from "./board/board-lanes";
import { joinProjectLists } from "./board/board-projects";
import { DEFAULT_VIEW } from "./board/board-view";
import { ChatTasksSection, type ChatTasksSectionProps } from "./chat-tasks-section";
import { TaskView } from "./task-view";
import { useChatTaskLives, type ChatTaskLiveInputs } from "./use-chat-task-lives";
import { useTaskChatFocus, useTaskChatOpens } from "./use-task-chat-opens";

/**
 * A task several members work on (mockup v7, 13 and 14; the User,
 * 2026-12-03): the task's Members block, its card on the board, its rows in
 * the chat's side panel, and the side panel's Tasks fold.
 */

const board = defaultTaskBoard("/repo");
const main = { participantId: "p-main", handle: "main" };
const since = "2026-12-02T11:00:00.000Z";

function part(participantId: string, handle: string, patch: Partial<TaskMember> = {}): TaskMember {
  return { participantId, handle, column: "in-progress", columnName: "In progress", columnKind: "working", ...patch };
}

const taylor = part("p-taylor", "taylor", { progress: { done: 2, total: 4, current: "Store members" },
  plan: [{ text: "Read", status: "completed" }, { text: "Plan", status: "completed" }, { text: "Store members", status: "in_progress" }, { text: "Test", status: "pending" }] });
const drew = part("p-drew", "drew", { column: "backlog", columnName: "Backlog", columnKind: "backlog", plan: [{ text: "Wait", status: "pending" }] });

function splitTask(patch: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: "task-s", project: "/repo", title: "Tasks with members", column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 3,
    createdAt: since, updatedAt: since, createdBy: "@main", updatedBy: "@main", columnAt: since, columnSeq: 1, movedBy: "@main",
    labels: { column: "In progress", columnKind: "working", type: "Feature" }, assignee: main, members: [taylor, drew],
    progress: { done: 1, total: 3 }, ...patch
  };
}

function mount(element: JSX.Element): { host: HTMLDivElement; render: (next: JSX.Element) => void; done: () => void } {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (next: JSX.Element): void => domAct(() => root.render(<TooltipProvider>{next}</TooltipProvider>));
  render(element);
  return { host, render, done: () => { domAct(() => root.unmount()); host.remove(); } };
}

const click = (element: Element | null | undefined): void => {
  assert.ok(element, "the element is there");
  domAct(() => (element as HTMLElement).click());
};

const running: TaskLive = { state: "running", step: "Writing hubTasks", since };

test("the task's Members block: a row each with its status and plan count, the running member's plan open, its session opened from the handle or the arrow", () => {
  const record: TaskRecord = { ...splitTask(), notes: "What and why.", history: [] };
  const opened: string[] = [];
  const lives = new Map([[taylor.participantId, running]]);
  const view = mount(<TaskView task={record} board={board} live={{ state: "running", since }} update={async () => undefined} rewrite={async () => undefined} reload={() => undefined}
    members={{ liveOf: (id) => lives.get(id), kindOf: (id) => id === "p-taylor" ? "claude-code" : "codex-cli", onOpenMember: (id) => opened.push(id) }} />);
  const block = view.host.querySelector("[data-testid=task-members]");
  assert.match(block?.textContent ?? "", /^Members2/);
  const rows = [...view.host.querySelectorAll("[data-testid=task-member]")];
  assert.deepEqual(rows.map((row) => row.getAttribute("data-participant-id")), ["p-taylor", "p-drew"]);
  const [first, second] = rows;
  // Its part's column, grey, then Running in purple (mockup v7, 16).
  assert.equal(first!.querySelector(".chat-task-status")?.textContent, "In progress");
  assert.equal(first!.querySelector("[data-testid=task-session-state]")?.className, "chat-task-status is-run");
  assert.equal(first!.querySelector("[data-testid=task-session-state]")?.textContent, "Running");
  assert.equal(first!.querySelector(".chat-agent-dot")?.className, "chat-agent-dot is-running");
  assert.equal(first!.querySelector(".task-member-progress")?.textContent, "2/4");
  // Running: its plan is open and its step shows there, not twice.
  assert.ok(first!.querySelector(".task-member-plan"));
  assert.equal(first!.querySelector(".task-member-row .chat-task-detail"), null);
  assert.equal(second!.querySelector(".chat-task-status")?.textContent, "Backlog");
  assert.equal(second!.querySelector(".task-member-plan"), null, "an idle member's plan is folded");
  click(second!.querySelector(".task-member-caret"));
  assert.ok(view.host.querySelectorAll("[data-testid=task-member]")[1]!.querySelector(".task-member-plan"), "opened by the User");
  click(first!.querySelector("[data-testid=task-member-handle]"));
  click(second!.querySelector("[data-testid=task-member-open]"));
  assert.deepEqual(opened, ["p-taylor", "p-drew"]);
  assert.equal(second!.querySelector("[data-testid=task-member-open]")?.getAttribute("aria-label"), "Open @drew's session");
  // The task's own plan is its members': no Plan section of the assignee's, no word after the assignee.
  assert.equal(view.host.querySelector("[data-testid=task-assignee] .task-assignee-state"), null);
  // Its assignee with its provider's mark, as its members (mockup v7, 13).
  assert.ok(view.host.querySelector("[data-testid=task-assignee] .chat-provider-icon"), "the assignee's mark");
  assert.ok(![...view.host.querySelectorAll(".task-section-title, h3")].some((node) => node.textContent === "Plan"));
  assert.ok([...view.host.querySelectorAll("*")].some((node) => node.childElementCount === 0 && node.textContent === "Description"));
  view.done();

  // Where its chat is not open here (the board, another device): no way to open a session.
  const elsewhere = mount(<TaskView task={record} board={board} update={async () => undefined} rewrite={async () => undefined} reload={() => undefined}
    members={{ liveOf: () => undefined, kindOf: () => undefined }} />);
  assert.equal(elsewhere.host.querySelector("[data-testid=task-member-open]"), null);
  assert.equal(elsewhere.host.querySelector("[data-testid=task-member-handle]"), null);
  assert.equal(elsewhere.host.querySelector("[data-testid=task-assignee] .chat-provider-icon"), null, "no mark for a provider not known here");
  elsewhere.done();

  // Its main session leads it: no assignee picker, even where the chat's members could be picked (the User, 2026-12-03).
  const picked = mount(<TaskView task={record} board={board} update={async () => undefined} rewrite={async () => undefined} reload={() => undefined}
    assignees={[{ id: "p-main", handle: "main" }, { id: "p-taylor", handle: "taylor" }]}
    members={{ liveOf: () => undefined, kindOf: () => "claude-code" }} />);
  assert.equal(picked.host.querySelector("[data-testid=task-assignee] [role=combobox]"), null);
  assert.equal(picked.host.querySelector("[data-testid=task-assignee]")?.textContent, "Assigneemain");
  picked.done();
  const plain = mount(<TaskView task={{ ...record, members: undefined }} board={board} update={async () => undefined} rewrite={async () => undefined} reload={() => undefined}
    assignees={[{ id: "p-main", handle: "main" }, { id: "p-taylor", handle: "taylor" }]} />);
  assert.ok(plain.host.querySelector("[data-testid=task-assignee] [role=combobox]"), "a task of one keeps its picker");
  plain.done();
});

test("the board card of a split task says how many members and not a plan count; a task of one keeps its count; no card counts comments", () => {
  const tasks = [splitTask({ commentCount: 3, live: running }),
    splitTask({ id: "task-one", members: undefined, assignee: { participantId: "p-taylor", handle: "taylor" }, commentCount: 1, live: running })];
  const joined = joinProjectLists([{ project: board.project, value: { board, tasks, doneTotals: {} } }]);
  const summaries = new Map([["chat-1", { id: "chat-1", title: "Chat", running: true } as ConversationSummary]]);
  const view = mount(<BoardColumns lanes={boardLanes({ joined, tasks, columns: board.columns, summaries, view: DEFAULT_VIEW, doneLimit: 9, now: Date.now() })} view={DEFAULT_VIEW}
    onOpenTask={() => undefined} onShowMore={() => undefined} moveTo={() => ({})} onMove={() => undefined} />);
  const [split, one] = ["task-s", "task-one"].map((id) => view.host.querySelector(`[data-testid=tasks-board-card][data-task-id=${id}]`));
  const members = split!.querySelector("[data-testid=tasks-board-card-members]");
  assert.deepEqual([members?.textContent, members?.getAttribute("aria-label")], ["2", "2 members: @taylor, @drew"]);
  assert.equal(split!.querySelector("[aria-label^=Plan]"), null);
  assert.doesNotMatch(split!.textContent ?? "", /1\/3/);
  assert.match(split!.querySelector("[data-tone=run]")?.textContent ?? "", /^Running/);
  assert.equal(one!.querySelector("[data-testid=tasks-board-card-members]"), null);
  assert.equal(one!.querySelector("[aria-label='Plan: 1 of 3 steps done']")?.textContent, "1/3");
  // Comments are counted only in the task (the User, 2026-12-03): neither in words nor in a mark's label.
  for (const card of [split!, one!]) assert.doesNotMatch(card.outerHTML, /comment/i);
  assert.equal(split!.querySelector(".tasks-board-card-chat")?.textContent, "Chat");
  view.done();
});

test("the side panel lists a split task's members under its row; a click opens the session; the Tasks section folds, the board icon opens the board", () => {
  const opened: string[] = [];
  let boards = 0;
  const lives = new Map<string, TaskLive>([["task-s", running], [memberLiveKey("task-s", "p-taylor"), running]]);
  const Section = (props: Partial<ChatTasksSectionProps>): JSX.Element => {
    const [open, setOpen] = useState(true);
    return (
      <ChatTasksSection tasks={[splitTask({ commentCount: 3 })]} board={board} closedTotal={0} lives={lives} onOpenTask={() => undefined} onOpenBoard={() => { boards += 1; }}
        memberKind={(id) => id === "p-taylor" ? "claude-code" : undefined} onOpenMember={(id) => opened.push(id)}
        fold={{ open, toggle: () => setOpen((value) => !value) }} {...props} />
    );
  };
  const view = mount(<Section />);
  const row = view.host.querySelector("[data-testid=chat-task-row]");
  assert.match(row?.querySelector(".chat-task-meta")?.textContent ?? "", /2 members/);
  assert.doesNotMatch(row?.querySelector(".chat-task-meta")?.textContent ?? "", /1\/3|comment/);
  const members = [...view.host.querySelectorAll("[data-testid=chat-task-member]")];
  assert.deepEqual(members.map((item) => item.querySelector(".chat-task-member-handle")?.textContent), ["taylor", "drew"]);
  assert.deepEqual(
    [...members[0]!.querySelectorAll(".chat-task-meta > *")].map((node) => node.textContent),
    ["In progress", "Running", "2/4", "Writing hubTasks"]
  );
  assert.equal(members[0]!.querySelector(".chat-agent-dot")?.className, "chat-agent-dot is-running");
  assert.equal(members[1]!.querySelector(".chat-task-meta")?.textContent, "Backlog");
  click(members[1]);
  assert.deepEqual(opened, ["p-drew"]);
  click(view.host.querySelector("[data-testid=chat-tasks-open-board]"));
  assert.equal(boards, 1);
  assert.equal(view.host.querySelector("[data-testid=chat-tasks-open-board]")?.getAttribute("aria-label"), "Open board");

  // Folded: the list goes, the open tasks' count stays in the header.
  click(view.host.querySelector("[data-testid=chat-tasks-fold]"));
  assert.equal(view.host.querySelector("[data-testid=chat-task-row]"), null);
  assert.equal(view.host.querySelector("[data-testid=chat-tasks-fold]")?.getAttribute("aria-expanded"), "false");
  assert.equal(view.host.querySelector("[data-testid=chat-tasks-fold] .chat-side-fold-count")?.textContent, "1");
  click(view.host.querySelector("[data-testid=chat-tasks-fold]"));
  assert.ok(view.host.querySelector("[data-testid=chat-task-row]"));

  // Where a session cannot be opened, the member rows are not buttons.
  view.render(<Section onOpenMember={undefined} />);
  assert.ok([...view.host.querySelectorAll("[data-testid=chat-task-member]")].every((item) => item.tagName === "DIV"));
  view.done();
});

test("in the open chat a split task's members are read each on its own, and the task's state is theirs together", () => {
  const read = (statuses: Record<string, "running" | "idle">, task = splitTask()): ReadonlyMap<string, TaskLive> => {
    const inputs: ChatTaskLiveInputs = {
      archived: false, memberIds: new Set(["p-main", "p-taylor", "p-drew"]), statusById: new Map(Object.entries(statuses)), waitingSince: new Map(),
      currentStep: (id) => id === "p-taylor" ? "Writing hubTasks" : undefined
    };
    let value: ReadonlyMap<string, TaskLive> | undefined;
    const Probe = (): null => { value = useChatTaskLives([task], "chat-1", inputs); return null; };
    const host = document.createElement("div");
    const root = createRoot(host);
    domAct(() => root.render(<Probe />));
    domAct(() => root.unmount());
    return value!;
  };
  // The main session's own turn is not the task's work: its members' are.
  const lives = read({ "p-main": "running", "p-taylor": "idle", "p-drew": "idle" });
  assert.equal(lives.get("task-s")?.state, "idle");
  const working = read({ "p-main": "idle", "p-taylor": "running", "p-drew": "idle" });
  assert.deepEqual([working.get(memberLiveKey("task-s", "p-taylor"))?.state, working.get(memberLiveKey("task-s", "p-taylor"))?.step], ["running", "Writing hubTasks"]);
  assert.equal(working.get(memberLiveKey("task-s", "p-drew"))?.state, "idle");
  assert.equal(working.get("task-s")?.state, "running");
  // A task of another chat: what the server says of each.
  const other = read({ "p-taylor": "running" }, splitTask({ conversationId: "chat-2", live: { state: "idle", since },
    members: [{ ...taylor, live: { state: "background", backgroundTasks: 1, since } }, drew] }));
  assert.equal(other.get(memberLiveKey("task-s", "p-taylor"))?.state, "background");
  assert.equal(other.get(memberLiveKey("task-s", "p-drew")), undefined);
  assert.equal(other.get("task-s")?.state, "idle");
});

test("the assignee's session opens from its handle or the grey arrow, as a member's; the task view has no blue links", () => {
  const record: TaskRecord = { ...splitTask({ members: undefined, assignee: { participantId: "p-taylor", handle: "taylor" } }), notes: "What and why.", history: [] };
  let opened = 0;
  const view = mount(<TaskView task={record} board={board} update={async () => undefined} rewrite={async () => undefined} reload={() => undefined} onOpenSession={() => { opened += 1; }} />);
  try {
    assert.equal(view.host.querySelector(".message-link"), null);
    const arrow = view.host.querySelector("[data-testid=task-open-session]");
    assert.equal(arrow?.getAttribute("aria-label"), "Open @taylor's session");
    click(view.host.querySelector("[data-testid=task-assignee-handle]"));
    click(arrow);
    assert.equal(opened, 2);
  } finally {
    view.done();
  }
});

const paperCard = { id: "asks", status: "pending", request: { kind: "userQuestion", userQuestion: { questions: [] }, blocksTask: { taskId: "t", title: "T", participantId: "p-taylor", handle: "taylor", paper: { artifactId: "plan" } } } };

test("a member's session the board asked for opens beside its chat; the main session's is the chat itself", () => {
  let fire: ((target: TaskChatTarget) => void) | undefined;
  const consensus = { onTaskChatOpen: (callback: (target: TaskChatTarget) => void) => { fire = callback; return () => undefined; } };
  Object.assign(window, { consensus });
  const shown: string[] = [];
  const metadata = { mainSessionParticipantId: "p-main", participants: [{ id: "p-main", handle: "main" }, { id: "p-taylor", handle: "taylor" }], pendingAppToolApprovals: [paperCard] };
  const Host = (): null => {
    useTaskChatOpens({ openChat: () => undefined, openChatMessage: () => undefined });
    useTaskChatFocus({ id: "chat-1", messages: [], metadata }, {
      approval: (id) => { shown.push(id); }, member: (participantId) => { shown.push(participantId); }, paper: () => undefined, askedPaper: ({ artifactId }) => { shown.push(artifactId); }
    });
    return null;
  };
  const view = mount(<Host />);
  try {
    domAct(() => fire!({ conversationId: "chat-1", participantId: "p-main" }));
    domAct(() => fire!({ conversationId: "chat-1", participantId: "p-taylor" }));
    assert.deepEqual(shown, ["p-taylor"]);
    domAct(() => fire!({ conversationId: "chat-1", approvalId: "asks", participantId: "p-taylor" }));
    assert.deepEqual(shown, ["p-taylor", "plan"], "a question of a paper is answered there, not in the member's session");
  } finally {
    view.done();
    Reflect.deleteProperty(window, "consensus");
  }
});
