import assert from "node:assert/strict";
import test from "node:test";
import type { TaskBoard, TaskRecord } from "../../shared/tasks";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestItem } from "../../shared/types";
import { changedBoard } from "../../hub/taskRows";
import { taskTurnEnds } from "../../hub/taskTurnEnds";
import { RequestIndex } from "../../shared/taskLive";
import { APP_TASKS_BOARD_TOOL, APP_TASKS_CREATE_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { PARTICIPANT_REQUEST_TAKEN_BACK } from "./chat/constants";
import { chatParts } from "./chat/test/chatParts";
import { CHAT_A, CHAT_B, CHAT_C, drew, main, notices, ok, refused, save, setup, taylor, until } from "./test/tasksServer";

/**
 * How a task's column follows its assignee's turns on the User's server: a
 * stopped or failed turn moves it out of the work column, the column kinds
 * a board keeps, and the note the app leaves on its card. The same real
 * server, computer and cloud machine as tasks.server.test.ts.
 */

test("a stopped, failed or cut-off turn on a task in the work column moves it: Paused after a Stop, Blocked with the reason otherwise (the User, 2026-12-02)", async (t) => {
  const { tool, desktopLink, desktopChat } = await setup(t);
  const make = async (title: string, column: string, member: ChatParticipant): Promise<string> =>
    ok<{ id: string }>(await tool(member === drew ? "machine" : "desktop", CHAT_A, member, APP_TASKS_CREATE_TOOL, { title, type: "Bug", column, assignee: "self" })).id;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  // The main session's requests to them, one per task, running.
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_A);
  const request = (taskId: string, target: ChatParticipant): ChatMessage => ({
    id: `request-${taskId}`, role: "participant", participantId: main.id, participantLabel: "@main", content: "Do it.", createdAt: "2026-12-02T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${taskId}`, requesterParticipantId: main.id, requesterHandle: "main", status: "running", createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z", items: [{ targetParticipantId: target.id, targetHandle: target.handle, prompt: "Do it.", status: "running", taskId,
        createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z" }] } }
  } as unknown as ChatMessage);
  const end = (message: ChatMessage, status: ChatParticipantRequestItem["status"], error: string) => {
    const batch = message.metadata!.participantRequest!;
    message.metadata = { ...message.metadata, participantRequest: { ...batch, status, items: batch.items.map((item) => ({ ...item, status, error })) } };
  };
  // One task of a member at work at a time (taskFocus): each of Taylor's
  // turns runs and ends before it takes up the next.
  const turn = async (taskId: string, target: ChatParticipant, status: ChatParticipantRequestItem["status"], error: string): Promise<void> => {
    const asked = request(taskId, target);
    conversation.messages.push(asked);
    await save(desktopChat, conversation);
    await new Promise((resolve) => setTimeout(resolve, 300));
    end(asked, status, error);
    await save(desktopChat, conversation);
  };
  const stopped = await make("Stopped work", "In progress", taylor);
  await turn(stopped, taylor, "interrupted", "Stopped by User.");
  const onHold = await until(() => read(stopped), (task) => task.column === "on-hold");
  assert.equal(onHold.columnNote, "Stopped by you");
  assert.equal(onHold.movedBy, "AccordAgents");
  assert.deepEqual([onHold.history.at(-1)?.by, onHold.history.at(-1)?.text], ["AccordAgents", "Stopped by you: moved to Paused"]);
  const limited = await make("Limited work", "In progress", taylor);
  await turn(limited, taylor, "failed", "@taylor: You've hit your session limit · resets 3pm (Europe/Nicosia)");
  const blocked = await until(() => read(limited), (task) => task.column === "blocked");
  assert.equal(blocked.columnNote, "Usage limit until 3pm (Europe/Nicosia)");
  // Failed before its member took it up: Blocked too, with its card. Stopped then, it is still to be taken up.
  const early = await make("Work never begun", "Backlog", taylor);
  const untaken = await make("Work stopped before it began", "Backlog", taylor);
  await turn(untaken, taylor, "interrupted", "Stopped by User.");
  await turn(early, taylor, "failed", "@taylor: Claude Code was ended by SIGKILL.");
  assert.equal((await until(() => read(early), (task) => task.column === "blocked")).columnNote, "CLI error");
  assert.equal((await read(untaken)).column, "backlog");
  // A machine member's turn cut by a quit or a restart: Blocked, Interrupted.
  const quit = await make("Work a quit cut", "In progress", drew);
  await turn(quit, drew, "interrupted", "Request was interrupted before completion.");
  const interrupted = await until(() => read(quit), (task) => task.column === "blocked");
  assert.equal(interrupted.columnNote, "Interrupted");
  assert.equal(interrupted.assignee?.handle, "drew", "its assignee keeps it");
  // Cut for a message to take now (its member goes on), or in another column: where it was.
  const cut = await make("Work cut for a message", "In progress", taylor);
  const reviewed = await make("Work in review", "In review", taylor);
  await turn(cut, taylor, "interrupted", "Interrupted before it finished: the member was sent a message to take now (by the User, or a request delivered now).");
  await turn(reviewed, taylor, "failed", "@taylor: Claude Code exited with code 1.");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await read(cut)).column, "in-progress");
  assert.equal((await read(reviewed)).column, "in-review");

  // A turn of its own (the User's message to it), stopped: the same, by its reply.
  const own = await make("Work asked in the chat", "In progress", taylor);
  const elsewhere = await make("Work of a member busy in another turn", "In progress", drew);
  // Taking it up put Taylor's other task at work in Paused, its history
  // saying why (its card's line after the column is the session's state only).
  const switched = await read(cut);
  assert.deepEqual([switched.column, switched.columnNote, switched.history.at(-1)?.by, switched.history.at(-1)?.text],
    ["on-hold", undefined, "AccordAgents", "Switched to “Work asked in the chat”: moved to Paused"]);
  const replyOf = (id: string, member: ChatParticipant): ChatMessage => ({ id, role: "participant", participantId: member.id, participantLabel: `@${member.handle}`,
    content: "", createdAt: "2026-12-02T09:05:00.000Z", status: "pending", metadata: { runId: `run-${id}` } } as unknown as ChatMessage);
  const replies = [replyOf("reply-own", taylor), replyOf("reply-drew-1", drew), replyOf("reply-drew-2", drew)];
  conversation.messages.push(...replies);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  for (const reply of replies.slice(0, 2)) {
    reply.status = "error";
    reply.content = `@${reply.participantLabel?.slice(1)} stopped by user.`;
    reply.metadata = { ...reply.metadata, terminalReason: "user-stopped" };
  }
  await save(desktopChat, conversation);
  const ownStopped = await until(() => read(own), (task) => task.column === "on-hold");
  assert.deepEqual([ownStopped.columnNote, ownStopped.history.at(-1)?.text], ["Stopped by you", "Stopped by you: moved to Paused"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await read(elsewhere)).column, "in-progress", "another turn of its member still runs: it works on");

  // The assignee moves it on: the app's reason goes with the move.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: stopped, column: "In progress" }));
  const taken = await read(stopped);
  assert.deepEqual([taken.column, taken.columnNote, taken.movedBy], ["in-progress", undefined, "@taylor"]);

  // Background work that stopped without finishing stays on the task until
  // it moves (TaskSync keeps it; the server clears it with the move).
  const stoppedLive = { state: "background-stopped" as const, backgroundLabels: ["npm run soak"], since: "2026-12-02T09:10:00.000Z" };
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: reviewed, live: stoppedLive }] }));
  assert.deepEqual((await read(reviewed)).live, stoppedLive);
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: reviewed, column: "In progress" }));
  assert.equal((await read(reviewed)).live, undefined, "moved: over");
});

test("column kinds: a board stored with \"open\" columns reads In progress as Working, On hold as Paused, the rest Other; one Working, Paused and Backlog column at most; with no Paused column a Stop leaves the task where it is, saying why", async (t) => {
  const { tool, desktopLink, desktopChat } = await setup(t);
  // A change from a client of before the kinds: "open" is taken as a stored board's.
  const legacy = ok<TaskBoard>(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { columns: [
    { name: "Backlog", kind: "backlog" }, { id: "in-progress", name: "Doing", kind: "open" }, { name: "Auto review", kind: "open" },
    { name: "External review", kind: "open" }, { name: "Blocked", kind: "blocked" }, { name: "Done", kind: "done" }
  ] } }));
  assert.deepEqual(legacy.columns.map((column) => `${column.name}: ${column.kind}`),
    ["Backlog: backlog", "Doing: working", "Auto review: other", "External review: other", "Blocked: blocked", "Done: done"]);
  const second = refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: [
    ...legacy.columns, { name: "Also doing", kind: "working" }
  ] } }), "invalid_request");
  assert.match(second.message, /one working column at most; "Also doing" is a second one/);
  // Its last Done (or Backlog, or Working) column stays: removing it would reopen its tasks.
  const noDone = refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: legacy.columns.filter((column) => column.kind !== "done") } }), "invalid_request");
  assert.equal(noDone.message, "A board keeps a Done column (finished tasks are there): keep one, or give another column that kind.");
  const rekinded = refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: legacy.columns.map((column) => column.kind === "working" ? { ...column, kind: "other" } : column) } }), "invalid_request");
  assert.match(rekinded.message, /^A board keeps a Working column \(tasks being worked on are there\)/);
  // A board stored without one of them (before this rule) is taken as it is.
  const stored = { ...legacy, columns: legacy.columns.filter((column) => column.kind !== "done") };
  const kept = changedBoard(stored, { columns: [...stored.columns, { name: "Shipped", kind: "other" }] });
  assert.ok(!("error" in kept), "error" in kept ? kept.error : "");
  // The member works in Doing; its Stop finds no Paused column on this board.
  const taskId = ok<{ id: string }>(await tool("desktop", CHAT_C, taylor, APP_TASKS_CREATE_TOOL, { title: "Parked review", type: "Bug", column: "Doing", assignee: "self" })).id;
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_C);
  const request = {
    id: `request-${taskId}`, role: "participant", participantId: taylor.id, participantLabel: "@taylor", content: "Do it.", createdAt: "2026-12-02T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${taskId}`, requesterParticipantId: taylor.id, requesterHandle: "taylor", status: "running", createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z", items: [{ targetParticipantId: taylor.id, targetHandle: "taylor", prompt: "Do it.", status: "running", taskId,
        createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z" }] } }
  } as unknown as ChatMessage;
  conversation.messages.push(request);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  // The computer says its turn runs on it.
  const syncLive = (state: "running" | "idle", since: number | string) =>
    desktopLink.tasks({ action: "sync", entries: [{ taskId, live: { state, since: new Date(since).toISOString() } }] });
  ok(await syncLive("running", "2026-12-02T09:00:00.000Z"));
  const batch = request.metadata!.participantRequest!;
  request.metadata = { ...request.metadata, participantRequest: { ...batch, status: "interrupted", items: batch.items.map((item) => ({ ...item, status: "interrupted", error: "Stopped by User." })) } };
  await save(desktopChat, conversation);
  const stayed = await until(() => desktopLink.tasks({ action: "read", taskId }).then((result) => ok<TaskRecord>(result)), (task) => task.columnNote === "Stopped by you");
  assert.equal(stayed.column, "in-progress", "no Paused column: it stays");
  assert.equal(stayed.history.at(-1)?.text, "Stopped by you: stays in Doing (the board has no Paused column)");
  // Its member works on it again: a running state after one that was not
  // (the computer saw the turn end), or one begun after the note, clears it;
  // the stopped turn's state, sent late, does not.
  const noteAt = Date.parse(stayed.history.at(-1)!.at);
  const synced = async (state: "running" | "idle", since: number) => {
    ok(await syncLive(state, since));
    return ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId })).columnNote;
  };
  assert.equal(await synced("running", noteAt - 60_000), "Stopped by you", "the stopped turn's state, sent late");
  assert.equal(await synced("idle", noteAt - 30_000), "Stopped by you", "its turn ended, on a clock behind the server's");
  assert.equal(await synced("running", noteAt - 20_000), undefined, "its next turn, on that clock");
  // A task the member parked in the project's own column (Other) is never moved by the app.
  ok(await tool("desktop", CHAT_C, taylor, APP_TASKS_UPDATE_TOOL, { taskId, column: "Auto review" }));
  const parked = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  assert.deepEqual([parked.column, parked.columnNote, parked.labels.columnKind], ["auto-review", undefined, "other"]);
});

test("which request ends move a task, and why its card says so", () => {
  const item = (status: ChatParticipantRequestItem["status"], error?: string): ChatParticipantRequestItem =>
    ({ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "Do it.", status, taskId: "task-1", createdAt: "", updatedAt: "", ...(error ? { error } : {}) }) as ChatParticipantRequestItem;
  const message = (...items: ChatParticipantRequestItem[]) => ({ metadata: { participantRequest: { items } } }) as unknown as ChatMessage;
  const ends = (before: ChatParticipantRequestItem, after: ChatParticipantRequestItem) => taskTurnEnds(message(before), message(after)).map((end) => `${end.to}: ${end.note}`);
  assert.deepEqual(ends(item("running"), item("interrupted", "Stopped by User.")), ["paused: Stopped by you"]);
  assert.deepEqual(ends(item("running"), item("interrupted", PARTICIPANT_REQUEST_TAKEN_BACK)), [], "its member goes on");
  assert.deepEqual(ends(item("running"), item("interrupted", "Request was interrupted before completion.")), ["blocked: Interrupted"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: Claude AI usage limit reached|1764680400")), ["blocked: Usage limit"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: You've hit your usage limit. Try again in 2 hours.")), ["blocked: Usage limit · resets in 2 hours"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: Claude Code timed out after 24h.")), ["blocked: Timed out"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora did not start on this request.")), ["blocked: Did not start"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: Codex exited with code 1.")), ["blocked: CLI error"]);
  // A failed item holds its reply's whole text: only its end says why.
  assert.deepEqual(ends(item("running"), item("failed", `The API quota is 100/min, I'll try again in the next step. ${"Work. ".repeat(120)}@nora: Codex exited with code 1.`)), ["blocked: CLI error"]);
  // Not an end of the member's work on it: withdrawn, cut for a message
  // taken now, archived (followChats moves those), answered, or already ended.
  assert.deepEqual(ends(item("pending_approval"), item("interrupted", "Withdrawn by its requester before the member started on it.")), []);
  assert.deepEqual(ends(item("running"), item("interrupted", "Interrupted: the chat was archived.")), []);
  assert.deepEqual(ends(item("running"), item("answered")), []);
  assert.deepEqual(ends(item("failed", "x"), item("failed", "x")), []);
  assert.deepEqual(taskTurnEnds(undefined, message(item("failed", "x"))), [], "a request first seen ended moves nothing");
  // A request given without a task: its member's tasks in the chat, once its turn on it ran.
  const plain = (status: ChatParticipantRequestItem["status"], error?: string, replyMessageId?: string) =>
    ({ ...item(status, error), taskId: undefined, ...(replyMessageId ? { replyMessageId } : {}) }) as ChatParticipantRequestItem;
  assert.deepEqual(taskTurnEnds(message(plain("running")), message(plain("interrupted", "Stopped by User.", "reply-1"))),
    [{ participantId: "nora-id", to: "paused", note: "Stopped by you" }]);
  assert.deepEqual(taskTurnEnds(message(plain("running")), message(plain("failed", "@nora did not start on this request."))), [], "it did not run");
  assert.deepEqual(taskTurnEnds(message(plain("pending_approval")), message(plain("interrupted", "Stopped by User.", "reply-1"))), []);

  // A member's own turn (the User's message to it, its follow-up): its reply's end says how it ended.
  const reply = (status: ChatMessage["status"], content = "", metadata: ChatMessage["metadata"] = {}): ChatMessage =>
    ({ id: "reply-2", role: "participant", participantId: "nora-id", content, createdAt: "", status, metadata }) as ChatMessage;
  const replyEnds = (after: ChatMessage, messages?: ChatMessage[]) => taskTurnEnds(reply("pending"), after, messages).map((end) => `${end.taskId ?? "its tasks"} ${end.to}: ${end.note}`);
  assert.deepEqual(replyEnds(reply("error", "@nora stopped by user.", { terminalReason: "user-stopped" })), ["its tasks paused: Stopped by you"]);
  assert.deepEqual(replyEnds(reply("error", "Interrupted before completion.", { staleRunRecovery: { runId: "r", at: "" } })), ["its tasks blocked: Interrupted"]);
  assert.deepEqual(replyEnds(reply("error", "Half of it written.\n\nClaude Code: You've hit your usage limit · resets 6pm")), ["its tasks blocked: Usage limit until 6pm"]);
  assert.deepEqual(replyEnds(reply("error", "Claude Code exited with code 1.")), ["its tasks blocked: CLI error"]);
  assert.deepEqual(replyEnds(reply("done", "All done.")), [], "a turn that ended well: its member moves its task");
  assert.deepEqual(replyEnds(reply("error", "x", { requestAnswer: { requestMessageId: "r", state: "ended", reason: "stopped" } })), [], "a request's: its item says");
  assert.deepEqual(replyEnds(reply("error", "x", { requestAnswer: { requestMessageId: "r", state: "follow-up" }, terminalReason: "user-stopped" })), ["its tasks paused: Stopped by you"]);
  assert.deepEqual(replyEnds(reply("error", "x", { terminalReason: "stop-unconfirmed" })), [], "its machine may still run it");
  assert.deepEqual(replyEnds(reply("error", "x", { turnContinues: true, terminalReason: "user-stopped" })), [], "its turn goes on in another reply");
  assert.deepEqual(replyEnds(reply("error", "@nora was interrupted: the chat was archived.", { terminalReason: "user-stopped" })), [], "archived: back to the backlog");
  assert.deepEqual(replyEnds(reply("error", "Half of it.\n\nInterrupted: the chat was archived.", { terminalReason: "user-stopped" })), []);
  // A turn that went on from the answer to a card, after a compaction of its own, is on that card's task and says the answer again.
  const line = (id: string, metadata: Record<string, unknown>) => ({ id, role: "system", content: "", createdAt: "", metadata }) as unknown as ChatMessage;
  const answered = line("n", { serverWriter: "server", taskNotice: { kind: "answer", taskId: "task-2", participantId: "nora-id", cardKind: "question", answered: { question: "Which?", answer: "Postgres" } } });
  const resumed = reply("error", "Claude Code exited with code 1.", { sourceMessageId: "go-on", requestAnswer: { requestMessageId: "r", state: "ended", reason: "failed" } });
  const chat = [answered, line("go-on", { sourceMessageId: "n" }), resumed];
  assert.deepEqual(taskTurnEnds(reply("pending"), resumed, chat).map((end) => [end.taskId, end.to, end.answer?.answered.answer]), [["task-2", "blocked", "Postgres"]]);
  assert.deepEqual(new RequestIndex(chat).ofReply(resumed), ["task-2"]);
  // Another turn of the member still runs in the chat: it works on.
  const running = { ...reply("pending"), id: "reply-3" } as ChatMessage;
  assert.deepEqual(replyEnds(reply("error", "x", { terminalReason: "user-stopped" }), [running]), []);
  assert.deepEqual(taskTurnEnds(message(item("running")), message(item("interrupted", "Stopped by User.")), [running]), []);
});


test("the app's move of a task to a blocked column, its assignee's turn on it failed, is told to its followers, by AccordAgents", async (t) => {
  const { tool, oldTool, desktopLink, desktopChat, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Ship it", type: "Feature", column: "In progress", assignee: "drew" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: main.id }, columns: ["Blocked"] }));
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_A);
  const item = { targetParticipantId: drew.id, targetHandle: "drew", prompt: "Ship it.", status: "running", taskId: task.id, createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z" };
  const request = {
    id: `request-${task.id}`, role: "participant", participantId: taylor.id, participantLabel: "@taylor", content: "Ship it.", createdAt: "2026-12-02T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${task.id}`, requesterParticipantId: taylor.id, requesterHandle: "taylor", status: "running", createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z", items: [item] } }
  } as unknown as ChatMessage;
  conversation.messages.push(request);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const batch = request.metadata!.participantRequest!;
  request.metadata = { ...request.metadata, participantRequest: { ...batch, status: "failed", items: [{ ...item, status: "failed", error: "@drew: Codex exited with code 1." }] } } as ChatMessage["metadata"];
  await save(desktopChat, conversation);
  const moved = await until(async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id), (found) => found.length === 1);
  assert.deepEqual([moved[0].metadata?.taskNotice?.kind, moved[0].metadata?.taskNotice?.column, moved[0].metadata?.taskNotice?.by], ["moved", "Blocked", "AccordAgents"]);
  const blocked = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id }));
  assert.equal(blocked.columnNote, "CLI error");
  // Its member says why it stays there: the block is its own now, not a second move its followers hear of.
  ok(await oldTool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Blocked", reason: "Codex needs a new sign-in" }));
  const said = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id }));
  assert.deepEqual([said.columnNote, said.columnSeq, said.movedBy], ["Codex needs a new sign-in", blocked.columnSeq, "@drew"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id).length, 1, "told once");
  // Its member's next turn keeps its reason (the app's own note it would clear).
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, live: { state: "running", since: new Date(Date.now() + 60_000).toISOString() } }] }));
  assert.equal(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).columnNote, "Codex needs a new sign-in");
});
