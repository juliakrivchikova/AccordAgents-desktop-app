import assert from "node:assert/strict";
import test from "node:test";

import { chatAwaitingItems, openAwaitingIds, withFoldPressed, type CardFoldChoice } from "./awaitingItems";
import type { TaskCard } from "./taskCards";
import { taskMemberStatus, taskStatus } from "./taskView";
import type { TaskLive, TaskSummary } from "./tasks";
import type { ArtifactSummary, ChatAppToolApproval, ChatMessage, ChatTaskBlock } from "./types";
import { proposalParts } from "./userQuestions";

/** Cards that block a task, as the windows show them (the User, 2026-12-26). */

const at = (minute: number): string => `2026-12-26T10:${String(minute).padStart(2, "0")}:00.000Z`;
const says = (id: string, role: ChatMessage["role"], minute: number): ChatMessage => ({ id, role, content: id, status: "done", createdAt: at(minute) });
const card = (id: string, minute: number, afterMessageId?: string): ChatAppToolApproval => ({
  id, status: "pending", createdAt: at(minute), toolName: "app_chat_ask_user",
  request: { kind: "userQuestion", userQuestion: { questions: [] }, ...(afterMessageId ? { blocksTask: { taskId: "t", title: "T", participantId: "p", handle: "nora", batchId: "b", afterMessageId } } : {}) }
} as unknown as ChatAppToolApproval);

test("of the cards that wait one stands open; a message without an answer folds those that block a task, and only those", () => {
  const items = chatAwaitingItems([], [card("one", 2, "asks"), card("two", 3, "asks"), card("plain", 4)]);
  const before = [says("asks", "participant", 1)];
  const none = new Map<string, CardFoldChoice>();
  const open = (messages: ChatMessage[], choices: ReadonlyMap<string, CardFoldChoice> = none): string[] => [...openAwaitingIds(items, messages, choices)];
  assert.deepEqual(open(before), ["one"]);
  assert.deepEqual(open([...before, says("reply", "participant", 5)]), ["one"], "a member's words fold nothing");
  const wrote = [...before, says("hers", "user", 5)];
  assert.deepEqual(open(wrote), ["plain"]);
  // Its first page may begin after the message it was raised at.
  assert.deepEqual([...openAwaitingIds(items.slice(0, 1), [says("later", "participant", 9)], none)], [], "unknown: folded");

  // Pressed on one: the others stay as they are.
  const folded = withFoldPressed("one", items, before, none);
  assert.deepEqual(open(before, folded), []);
  const again = withFoldPressed("two", items, before, folded);
  assert.deepEqual(open(before, again), ["two"]);
  assert.deepEqual(open(wrote, again), [], "her message folds one opened by hand, too");
  assert.deepEqual(open(wrote, withFoldPressed("two", items, wrote, again)), ["two"], "opened after it, it stays");
});

test("a request to sign a paper is one card, the one its task raised for it as well, and folds with a task or without", () => {
  const paper = (id: string, requestId: string, minute: number): ArtifactSummary => ({ id, name: id, paper: { status: "published", signable: true, signRequest: { id: requestId, version: 2, versionEventId: "e", by: "nora", at: at(minute) } } }) as unknown as ArtifactSummary;
  const raised = card("raised", 2, "asks");
  (raised.request as { blocksTask?: ChatTaskBlock }).blocksTask!.signs = { artifactId: "plan", name: "plan", version: 2, requestId: "r1" };
  const items = chatAwaitingItems([], [raised], [paper("plan", "r1", 2), paper("report", "r2", 3)]);
  assert.deepEqual(items.map((item) => item.kind === "sign" && [item.sign.artifactId, item.sign.taskId]), [["plan", "t"], ["report", undefined]]);
  assert.deepEqual(chatAwaitingItems([], [raised]).map(({ id }) => id), [items[0]!.id], "the paper is another chat's");
  const asks = says("asks", "participant", 1);
  assert.deepEqual([...openAwaitingIds(items, [asks], new Map())], [items[0]!.id]);
  assert.deepEqual([...openAwaitingIds(items, [asks, says("hers", "user", 5)], new Map())], []);
});

test("a proposal's question is its last sentence or line that asks, else its last one", () => {
  for (const [text, about, ask] of [
    ["The run costs $12.50. Start it?", "The run costs $12.50.", "Start it?"],
    ["Start it?", undefined, "Start it?"],
    ["Add a license? It says how others may use it.", "It says how others may use it.", "Add a license?"],
    ["Two ways:\n- a\n- b\nSign in to bo.example.com", "Two ways:\n- a\n- b", "Sign in to bo.example.com"],
    ["试运行已通过。要开始吗？", "试运行已通过。", "要开始吗？"]
  ] as const) assert.deepEqual(proposalParts(text), { ...(about ? { about } : {}), ask }, text);
});

test("a task with cards says what it waits for and that its member works meanwhile, and once all are answered that it has not gone on", () => {
  const now = Date.parse(at(30));
  const taskCard = (question: string, minute: number, state: TaskCard["state"] = "open"): TaskCard =>
    ({ id: question, kind: "question", question, askedAt: at(minute), byId: "p", by: "nora", toId: "p", to: "nora", state });
  const live = (state: TaskLive["state"]): TaskLive => ({ state, since: at(20) });
  const held = (cards: TaskCard[]) => ({ labels: { column: "Blocked", columnKind: "blocked" }, column: "blocked", assignee: { participantId: "p", handle: "nora" }, columnAt: at(10), cards }) as TaskSummary;
  const waits = held([taskCard("Which?", 10), taskCard("Where?", 12), taskCard("When?", 9, "answered")]);
  assert.deepEqual(taskStatus(waits, undefined, now, "board"), { tone: "wait", label: "Waits for answer", detail: "20m", question: "Which? (+1 more)" });
  assert.deepEqual(taskStatus(waits, live("running"), now, "board"), { tone: "wait", label: "Waits for answer", detail: "20m", question: "Which? (+1 more)", working: true });
  assert.deepEqual(taskStatus(waits, live("running"), now, "panel"), { tone: "wait", label: "Blocked", state: "Waits for answer", detail: "20m · Running" });
  // A paper's questions are one wait, in the words of its row on the task.
  const inPaper = (decisionId: string, artifactId = "plan", state: TaskCard["state"] = "open"): TaskCard => ({ ...taskCard(`${artifactId} ${decisionId}?`, 10, state),
    paper: { kind: "decision", artifactId, name: artifactId === "plan" ? "Meeting plan" : "Draft", version: 1, decisionId, question: "?" } });
  const signature = { ...inPaper("sign"), paper: { ...inPaper("sign").paper!, sign: { requestId: "r", version: 2, by: "taylor" } } };
  for (const [cards, says] of [
    [[inPaper("day"), inPaper("place"), inPaper("size")], "Meeting plan: 3 decisions needed"],
    [[inPaper("day"), inPaper("place", "plan", "answered"), inPaper("size", "draft")], "Meeting plan: 1 decision needed (+1 more)"],
    [[taskCard("Which?", 10), inPaper("day"), inPaper("place")], "Which? (+1 more)"],
    [[signature], "Meeting plan v2"]
  ] as const) assert.equal(taskStatus(held([...cards]), undefined, now, "board").question, says);
  assert.equal(taskStatus(held([inPaper("day", "plan", "answered")]), undefined, now, "board").question, "Meeting plan");
  const answered = held([taskCard("Which?", 10, "answered")]);
  assert.deepEqual(taskStatus(answered, undefined, now, "board"), { tone: "quiet", label: "Answered", detail: "not taken yet" });
  assert.equal(taskStatus(answered, live("running"), now, "board").label, "Running");
  assert.equal(taskMemberStatus({ participantId: "p", column: "blocked", labels: held([]).labels } as never, undefined, now, waits.cards).state, "Waits for answer");
});
