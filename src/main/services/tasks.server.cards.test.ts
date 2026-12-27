import assert from "node:assert/strict";
import test from "node:test";
import { HubTasks } from "../../hub/hubTasks";
import { openTaskCards, taskBlockOf, type TaskCardNotice } from "../../shared/taskCards";
import type { TaskRecord } from "../../shared/tasks";
import type { ChatAppToolApproval, ChatParticipant, Conversation } from "../../shared/types";
import { APP_TASKS_BLOCK_TOOL, APP_TASKS_CREATE_TOOL, APP_TASKS_READ_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { chatParts } from "./chat/test/chatParts";
import { mainActor } from "./chat/test/mainSessionFixtures";
import { CHAT_A, PROJECT, cardNotices, chat, drew, main, ok, refused, save, setup, taylor, until, type MemberRun } from "./test/tasksServer";

/**
 * Cards that block a task (the User, 2026-12-26): a member blocks its task
 * with them, the User or the main session answers each, each answer starts
 * the member, and the task goes back to work with the last. The same real
 * server, computer and cloud machine as tasks.server.test.ts, with the
 * members' turns run by the test.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const question = (text: string) => ({ kind: "question", text });
const PROPOSAL = { kind: "proposal", text: "Rename the column now?", options: [{ label: "Rename" }, { label: "Not now", declines: true }] };

type Context = Awaited<ReturnType<typeof setup>>;

/** A chat led by a main session; each member's turn is `turns[handle]`. */
async function led(t: test.TestContext, turns: Record<string, (prompt: string, signal?: AbortSignal) => Promise<string>> = {}) {
  const prompts: Array<{ who: string; prompt: string }> = [];
  const run: MemberRun = async (participant, prompt, signal) => {
    const who = [main, taylor, drew].find((member) => member.id === participant.id)?.handle ?? "";
    prompts.push({ who, prompt });
    return turns[who]?.(prompt, signal) ?? "Noted.";
  };
  const context = await setup(t, run);
  const conversation = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session", permissions: { ...main.permissions!, requestParticipants: "allow" } }, taylor, drew], "Led chat");
  conversation.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, conversation);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await context.desktopLink.tasks({ action: "read", taskId }));
  const local = async (device: "desktop" | "machine" = "desktop"): Promise<Conversation> => chatParts(device === "desktop" ? context.desktopChat : context.machineChat).store.requireChat(CHAT_E);
  const cards = async (device: "desktop" | "machine" = "desktop"): Promise<ChatAppToolApproval[]> =>
    ((await local(device)).metadata.pendingAppToolApprovals as ChatAppToolApproval[] | undefined ?? []).filter((approval) => taskBlockOf(approval));
  const pending = async () => (await cards()).filter((approval) => approval.status === "pending");
  const answer = async (approval: ChatAppToolApproval, words: string, by?: { participantId: string; handle: string }) => {
    const set = (approval.request as { userQuestion: { questions: Array<{ id: string; options: Array<{ label: string }> }> } }).userQuestion;
    const picked = set.questions[0]!.options.some((option) => option.label === words);
    return chatParts(context.desktopChat).approvalDecisions.answerAppToolApprovalCard({ conversationId: CHAT_E, approvalId: approval.id, approve: true,
      questionAnswers: { [set.questions[0]!.id]: { selected: picked ? [words] : [], ...(picked ? {} : { other: words }) } }, ...(by ? { answeredBy: by } : {}) } as never);
  };
  const asked = async (text: string): Promise<ChatAppToolApproval> =>
    (await until(cards, (all) => all.some((approval) => approval.status === "pending" && approval.summary.includes(text)))).find((approval) => approval.summary.includes(text))!;
  const block = (member: ChatParticipant, taskId: string, args: Record<string, unknown>) =>
    context.tool(member === drew ? "machine" : "desktop", CHAT_E, member, APP_TASKS_BLOCK_TOOL, { taskId, ...args });
  const told = (who: string, count: number) => until(async () => prompts.filter((entry) => entry.who === who).map((entry) => entry.prompt), (all) => all.length === count);
  const inColumn = (taskId: string, kind: string) => until(() => read(taskId), (task) => task.labels.columnKind === kind);
  return { ...context, prompts, read, local, cards, pending, answer, asked, block, told, inColumn, of: (who: string) => prompts.filter((entry) => entry.who === who).map((entry) => entry.prompt) };
}

const started = async (context: Context, title = "Fix the stop path") => ok<{ id: string }>(await context.tool("desktop", CHAT_E, taylor, APP_TASKS_CREATE_TOOL,
  { title, type: "Bug", column: "In progress", assignee: "self" })).id;

test("a task gets into Blocked only with a card, and the cards say what is wrong with them", async (t) => {
  const context = await led(t);
  const { tool, read } = context;
  const id = await started(context);
  const block = (args: Record<string, unknown>) => tool("desktop", CHAT_E, taylor, APP_TASKS_BLOCK_TOOL, { taskId: id, ...args });
  assert.match(refused(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: id, column: "Blocked" }), "invalid_request").message, /app_tasks_block/);
  assert.match(refused(await tool("desktop", CHAT_E, taylor, APP_TASKS_CREATE_TOOL, { title: "New", type: "Bug", column: "Blocked", assignee: "self" }), "invalid_request").message, /app_tasks_block/);
  assert.match(refused(await block({}), "invalid_request").message, /at least one card/);
  assert.match(refused(await block({ cards: [{ ...PROPOSAL, options: [{ label: "Rename" }] }] }), "invalid_request").message, /no button to say no/);
  // Of a chat of the same project, but not its own.
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_BLOCK_TOOL, { taskId: id, cards: [question("Which?")] }), "invalid_request");
  assert.equal((await read(id)).labels.columnKind, "working");
  ok(await block({ cards: [question("Which database?")] }));
  const blocked = await read(id);
  assert.deepEqual([blocked.labels.columnKind, blocked.cards?.map((card) => [card.kind, card.question, card.by, card.state])], ["blocked", [["question", "Which database?", "taylor", "open"]]]);
  // The member cannot leave it with the question open; the User can, and the card goes.
  assert.match(refused(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: id, column: "In progress" }), "invalid_request").message, /Which database\?/);
  ok(await context.desktopLink.tasks({ action: "update", requestId: "u-1", taskId: id, column: "Backlog" }));
  assert.equal((await read(id)).cards, undefined);
  await until(context.pending, (open) => open.length === 0);
});

test("each answer starts the member at once with what still waits; the task goes back to work with the last, and the main session is told of the cards once", async (t) => {
  let release!: () => void;
  let held: Promise<void> | undefined;
  const context = await led(t, { taylor: async () => { await held; return "Went on."; } });
  const { tool, read, asked, answer, of, page } = context;
  const id = await started(context);
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_BLOCK_TOOL, { taskId: id, cards: [question("Which database?"), question("Which region?"), PROPOSAL] }));
  // On the computer and on the machine alike.
  await until(context.cards, (all) => all.length === 3);
  await until(() => context.cards("machine"), (all) => all.length === 3);
  await until(async () => of("main").length, (count) => count === 1);
  assert.match(of("main")[0]!, /@taylor blocked task[\s\S]*Which database\?[\s\S]*Which region\?[\s\S]*"Rename", "Not now"/);

  await answer(await asked("Which database?"), "Postgres");
  await until(async () => of("taylor").length, (count) => count === 1);
  assert.match(of("taylor")[0]!, /Still unanswered: "Which region\?"; "Rename the column now\?"/);
  assert.match(of("taylor")[0]!, /END EVENT [0-9a-f]{8}>>>\n\nPostgres/, "her words stand outside every block");
  let task = await until(() => read(id), (found) => openTaskCards(found).length === 2 && !found.cards?.some((card) => card.state === "answered"));
  assert.equal(task.labels.columnKind, "blocked", "it stays blocked while it does the part");
  // Answered by the main session: said as its message, never as hers.
  await until(async () => (await local(context)).some((message) => message.content === "Went on."), Boolean);
  await answer(await asked("Which region?"), "Frankfurt", { participantId: main.id, handle: "main" });
  await until(async () => of("taylor").length, (count) => count === 2);
  assert.match(of("taylor")[1]!, /<<<MESSAGE [0-9a-f]{8} from @main>>>\nFrankfurt/);

  // The last answer comes while it works on the task: back to work at once.
  held = new Promise((resolve) => { release = resolve; });
  await until(async () => (await local(context)).filter((message) => message.content === "Went on.").length, (count) => count === 2);
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_BLOCK_TOOL, { taskId: id, cards: [question("Which key?")] }));
  await answer(await asked("Which key?"), "The second");
  await until(async () => of("taylor").length, (count) => count === 3);
  await answer(await asked("Rename the column now?"), "Rename");
  task = await until(() => read(id), (found) => found.labels.columnKind === "working");
  assert.equal(task.cards, undefined);
  release();
  const answered = (await context.cards()).find((card) => card.summary.includes("Which region?"))!;
  assert.deepEqual([answered.status, answered.answeredBy?.handle], ["approved", "main"], "the row says who answered");
  // Told of each call's cards once, never of the answers.
  const toMain = (await cardNotices(page, CHAT_E, main.id)).filter((message) => (message.metadata.taskNotice as TaskCardNotice).kind === "cards");
  assert.deepEqual(toMain.map((message) => message.metadata.fromMemberIds), [[taylor.id], [taylor.id]]);
  const handled = (await local(context)).filter((message) => message.participantId === main.id && toMain.some((notice) => notice.id === message.metadata?.sourceMessageId));
  assert.deepEqual(handled.map((message) => message.metadata?.handledMemberIds), [[taylor.id], [taylor.id]], "its replies name whose cards it took up");
});

/** A turn of a member the test ends itself. */
function heldTurn() {
  let end!: (reply?: string) => void;
  let fail!: (error: Error) => void;
  const reply = new Promise<string>((resolve, reject) => { end = (text = "Went on.") => resolve(text); fail = reject; });
  return { reply, end, fail };
}

/** The run the member is in now, to stop it. */
const runOf = async (context: { local: () => Promise<Conversation> }, member: ChatParticipant) =>
  String((await until(context.local, (chat) => chat.messages.some((message) => message.participantId === member.id && message.status === "pending")))
    .messages.find((message) => message.participantId === member.id && message.status === "pending")!.metadata!.runId);

test("a question its member no longer needs is taken back; a Stop leaves the rest waiting, and what the member is told next names no question twice", async (t) => {
  const turns = [heldTurn(), heldTurn(), heldTurn()];
  let turn = 0;
  const context = await led(t, { taylor: async (_prompt, signal) => {
    const held = turns[turn++]!;
    signal?.addEventListener("abort", () => held.fail(new Error("aborted")));
    return held.reply;
  } });
  const { read, answer, asked, block, told, inColumn } = context;
  const id = await started(context);
  const both = { cards: [question("Which database?"), question("Which region?")] };
  ok(await block(taylor, id, { ...both, requestId: "ask-1" }));
  await answer(await asked("Which database?"), "Postgres");
  await told("taylor", 1);
  // The same question again is the card that waits.
  const again = ok<{ raised: unknown[] }>(await block(taylor, id, { cards: [question("Which region?")] }));
  assert.equal(again.raised.length, 0);
  const [region] = openTaskCards(await read(id));
  assert.match(refused(await block(taylor, id, { withdraw: ["no-such-card"] }), "invalid_request").message, /Which region\?/, "it names the cards there are");
  ok(await block(taylor, id, { withdraw: [region!.id] }));
  assert.deepEqual([(await read(id)).labels.columnKind, (await read(id)).cards], ["working", undefined], "no question left: back at work");
  // The first call sent again (its reply was lost) raises nothing: its cards are answered or gone.
  assert.deepEqual(ok<{ raised: unknown[] }>(await block(taylor, id, { ...both, requestId: "ask-1" })).raised, []);
  assert.equal((await read(id)).labels.columnKind, "working");
  const gone = (await until(context.cards, (all) => all.some((card) => card.summary.includes("Which region?") && card.status !== "pending"))).find((card) => card.summary.includes("Which region?"))!;
  assert.equal(gone.taskCardClosed, "No longer needed");

  // Asked again mid-turn, one answered, then stopped: the other keeps waiting, still Blocked.
  ok(await block(taylor, id, { cards: [question("Which key?"), question("Which user?")] }));
  turns[0]!.end();
  await until(context.local, (chat) => chat.messages.some((message) => message.content === "Went on."));
  await answer(await asked("Which key?"), "The second");
  await told("taylor", 2);
  assert.equal(context.desktopChat.cancelRun(await runOf(context, taylor)), true);
  await until(context.local, (chat) => chat.messages.some((message) => message.metadata?.terminalReason === "user-stopped"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const stopped = await read(id);
  assert.deepEqual([stopped.labels.columnKind, openTaskCards(stopped).map((card) => card.question)], ["blocked", ["Which user?"]]);
  // Its answer takes the task back to work.
  await answer(await asked("Which user?"), "Root");
  assert.doesNotMatch((await told("taylor", 3))[2]!, /Still unanswered/);
  await inColumn(id, "working");
  turns[2]!.end();
});

test("a turn that fails blocks its task with a card saying why; Continue starts the member again with the answers it may not have read", async (t) => {
  let turn = 0;
  const context = await led(t, { taylor: async () => { if (turn++ === 0) throw new Error("You have hit your usage limit."); return "Went on."; } });
  const { read, answer, asked, block, told, inColumn } = context;
  const id = await started(context);
  ok(await block(taylor, id, { cards: [question("Which database?")] }));
  await answer(await asked("Which database?"), "Postgres");
  await told("taylor", 1);
  const failed = await until(() => read(id), (task) => openTaskCards(task)[0]?.kind === "failure");
  assert.equal(failed.labels.columnKind, "blocked");
  const card = (await until(context.pending, (open) => open.length === 1))[0]!;
  assert.match(card.summary, /@taylor stopped/);
  await answer(card, "Continue");
  assert.match((await told("taylor", 2))[1]!, /Which database\?[\s\S]*Postgres/);
  assert.equal((await inColumn(id, "working")).cards, undefined);
});

test("a turn the app's end cut blocks its task the same way; the member the User restarts goes on with it", async (t) => {
  let turn = 0;
  let processEnds = (): void => undefined;
  const context = await led(t, { taylor: async () => {
    if (turn++ > 0) return "Went on.";
    return new Promise((_resolve, reject) => { processEnds = () => reject(new Error("codex exited with code 143.")); });
  } });
  const { read, told, inColumn, desktopChat } = context;
  void desktopChat.sendMessage({ conversationId: CHAT_E, content: "Fix the stop path.", targetParticipantIds: [taylor.id] } as never).catch(() => undefined);
  await told("taylor", 1);
  const id = await started(context);
  // A quit that did not happen: the app goes on as after a restart.
  desktopChat.beginQuit();
  await desktopChat.endTurnsForQuit();
  processEnds();
  await until(() => read(id), (task) => openTaskCards(task)[0]?.kind === "failure");
  desktopChat.endQuit();
  await desktopChat.cutMembers.appRuns();
  assert.deepEqual((await desktopChat.cutMembers.offered()).map((cut) => cut.participantId), [taylor.id]);
  assert.deepEqual(await desktopChat.cutMembers.answer(true), []);
  assert.match((await told("taylor", 2))[1]!, /goes on after a restart of the app/);
  assert.equal((await inColumn(id, "working")).cards, undefined);
});

test("a delegated task whose turn fails again after Continue is blocked again, and the answer goes with each Continue; so does one that could not be sent, whole", async (t) => {
  const long = `Postgres, and ${"mind the replica ".repeat(60)}too.`;
  let turn = 0;
  const context: Awaited<ReturnType<typeof led>> = await led(t, { taylor: async () => {
    turn += 1;
    if (turn === 1) { ok(await context.block(taylor, taskId, { cards: [question("Which database?")] })); return "Asked."; }
    if (turn < 4) throw new Error("You have hit your usage limit.");
    return "All done.";
  } });
  const { answer, asked, told, read, inColumn, ops } = context;
  const actor = mainActor(undefined, { conversationId: CHAT_E, participantId: main.id, triggerMessageId: `${CHAT_E}-start`, triggerThreadId: `${CHAT_E}-start`, turnSegmentId: "turn-main" });
  const { taskId = "" } = await context.desktopChat.delegateTaskFromTool(actor, { assignee: "taylor", title: "Set up the stand", type: "Feature", description: "What and why.", task: "Set it up." }) as { taskId?: string };
  const failure = async (before?: string) => {
    await until(() => read(taskId), (task) => openTaskCards(task).some((card) => card.kind === "failure" && card.id !== before));
    return (await until(context.pending, (open) => open.length === 1 && open[0]!.id !== before))[0]!;
  };
  await answer(await asked("Which database?"), long);
  await told("taylor", 2);
  const first = await failure();
  await answer(first, "Continue");
  assert.ok((await told("taylor", 3))[2]!.includes(long), "whole, not as the board's short line");
  const second = await failure(first.id);
  assert.equal((await read(taskId)).labels.columnKind, "blocked");
  // The server cannot send the next Continue on: the answer stays with the card that says so.
  const write = ops.writeServerNotice;
  ops.writeServerNotice = async () => ({ refused: "its cloud machine is not on your server's roster" });
  await answer(second, "Continue");
  const third = await failure(second.id);
  assert.match(third.summary, /not on your server's roster/);
  ops.writeServerNotice = write;
  await answer(third, "Continue");
  assert.ok((await told("taylor", 4))[3]!.includes(long));
  assert.equal((await inColumn(taskId, "working")).cards, undefined);
});

test("an answer while its member's machine is off waits with it: the task stays Blocked, its card marked as not taken, until the member starts", async (t) => {
  const context = await led(t);
  const { read, answer, asked, block, told, inColumn, machineLink } = context;
  const id = ok<{ id: string }>(await context.tool("machine", CHAT_E, drew, APP_TASKS_CREATE_TOOL, { title: "Copy the disk", type: "Bug", column: "In progress", assignee: "self" })).id;
  ok(await block(drew, id, { cards: [question("Which disk?")] }));
  const card = await asked("Which disk?");
  await until(() => context.cards("machine"), (all) => all.length === 1);
  await machineLink.stop();
  // Two answers at once: the first counts, and the member hears one.
  const both = await Promise.allSettled([answer(card, "The first"), answer(card, "The second", { participantId: main.id, handle: "main" })]);
  assert.ok(both.some((result) => result.status === "fulfilled"));
  const waits = await until(() => read(id), (task) => task.cards?.[0]?.state === "answered");
  assert.deepEqual([waits.labels.columnKind, waits.cards?.length], ["blocked", 1]);
  await machineLink.start();
  const heard = await told("drew", 1);
  assert.match(heard[0]!, new RegExp(waits.cards![0]!.answer!.replaceAll('"', "")));
  await inColumn(id, "working");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(context.of("drew").length, 1);
});

test("the main session blocks a member's task: the answer goes to that member, and an archive closes what still waits", async (t) => {
  const context = await led(t);
  const { read, answer, asked, block, told, inColumn, desktopChat } = context;
  const id = await started(context);
  // Another member may not; the main session may, for its assignee.
  refused(await block(drew, id, { cards: [question("Which color?")] }), "invalid_request");
  ok(await block(main, id, { cards: [question("Which color?"), { kind: "step", text: "Turn the key." }] }));
  assert.deepEqual((await read(id)).cards?.map((card) => [card.by, card.to]), [["main", "taylor"], ["main", "taylor"]]);
  // Told the answer in words, it answers the card it raised for the member; one of its own task it only takes back.
  const actor = mainActor(["participants.control"], { conversationId: CHAT_E, participantId: main.id });
  const byMain = async (text: string, own: string) => desktopChat.memberControlFromTool("answer", actor, { approvalId: (await asked(text)).id, choice: "answer", answers: { q1: { selected: [], other: own } } });
  const given = await byMain("Which color?", "Blue");
  assert.deepEqual([given.status, given.member], ["answered", "@taylor"]);
  assert.match((await told("taylor", 1))[0]!, /Which color\?/);
  assert.equal(context.of("main").length, 0, "nobody tells it of its own cards");
  const mine = ok<{ id: string }>(await context.tool("desktop", CHAT_E, main, APP_TASKS_CREATE_TOOL, { title: "Name it", type: "Bug", column: "In progress", assignee: "self" })).id;
  ok(await block(main, mine, { cards: [question("Which name?")] }));
  assert.match(String((await byMain("Which name?", "Falcon")).error), /withdraw/);
  await desktopChat.setArchived({ conversationId: CHAT_E, archived: true });
  const back = await inColumn(id, "backlog");
  assert.deepEqual([back.cards, back.assignee], [undefined, undefined]);
  const step = (await until(context.cards, (all) => all.every((card) => card.status !== "pending"))).find((card) => card.summary.includes("Turn the key"))!;
  assert.match(step.taskCardClosed ?? "", /archived/);
});

test("a task given by the main session stays its open request while cards wait: it hears the result once, when the last turn ends", async (t) => {
  const replies = ["Asked two things.", "Did the half that could be done.", "All done."];
  const context: Awaited<ReturnType<typeof led>> = await led(t, { taylor: async () => {
    const reply = replies.shift()!;
    if (reply.startsWith("Asked")) ok(await context.block(taylor, taskId, { cards: [question("Which database?"), question("Which region?")] }));
    return reply;
  } });
  const { answer, asked, told, inColumn, desktopChat } = context;
  const actor = mainActor(undefined, { conversationId: CHAT_E, participantId: main.id, triggerMessageId: `${CHAT_E}-start`, triggerThreadId: `${CHAT_E}-start`, turnSegmentId: "turn-main" });
  const given = await desktopChat.delegateTaskFromTool(actor, { assignee: "taylor", title: "Set up the stand", type: "Feature", description: "What and why.", task: "Set it up." }) as { ok: boolean; taskId?: string };
  assert.equal(given.ok, true, JSON.stringify(given));
  const taskId = String(given.taskId);
  await told("taylor", 1);
  await until(context.pending, (open) => open.length === 2);
  await answer(await asked("Which database?"), "Postgres");
  await told("taylor", 2);
  await until(context.local, (chat) => chat.messages.some((message) => message.content.startsWith("Did the half")));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(context.of("main").filter((prompt) => prompt.includes("Did the half") || prompt.includes("Asked two things")).length, 0, "nothing has ended yet");
  await answer(await asked("Which region?"), "Frankfurt");
  await told("taylor", 3);
  await inColumn(taskId, "working");
  const results = await until(async () => context.of("main").filter((prompt) => prompt.includes("All done.")), (found) => found.length > 0);
  assert.equal(results.length, 1);
});

test("each member of a split task waits on its own cards; one that leaves the chat takes them with it", async (t) => {
  const context = await led(t);
  const { read, answer, asked, block, told, desktopLink } = context;
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const id = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split", type: "Feature", notes: "Two parts.", column: "In progress",
    assignee: { participantId: taylor.id, handle: "taylor" }, addMember: { participantId: drew.id, handle: "drew" } })).id;
  const parts = async () => Object.fromEntries((await read(id)).members!.map((member) => [member.handle, member.columnName]));
  ok(await block(taylor, id, { cards: [question("Which database?")] }));
  ok(await block(drew, id, { cards: [question("Which disk?")] }));
  assert.deepEqual(await parts(), { taylor: "Blocked", drew: "Blocked" });
  await answer(await asked("Which database?"), "Postgres");
  await told("taylor", 1);
  await until(parts, (found) => found.taylor === "In progress");
  // The main session takes back the card it put on a part without naming whose it is: that part is let go.
  const [key] = ok<{ raised: Array<{ id: string }> }>(await block(main, id, { member: "taylor", cards: [question("Which key?")] })).raised;
  assert.equal((await parts()).taylor, "Blocked");
  ok(await block(main, id, { withdraw: [key!.id] }));
  assert.notEqual((await parts()).taylor, "Blocked");
  assert.equal((await parts()).drew, "Blocked");
  await context.desktopChat.removeParticipant({ conversationId: CHAT_E, participantId: drew.id });
  await until(context.pending, (open) => open.length === 0);
  assert.equal(openTaskCards(await read(id)).length, 0);
});

test("after a restart the server finishes what it was at: a card its chat lost is raised again, an answer its member was not told of is told", async (t) => {
  const context = await led(t);
  const { read, asked, block, told, ops, hubStorage } = context;
  const id = await started(context);
  const { raised } = ok<{ raised: Array<{ id: string }> }>(await block(taylor, id, { cards: [question("Which database?"), question("Which region?")] }));
  const [first, second] = raised.map((card) => card.id) as [string, string];
  await asked("Which region?");
  await told("main", 1);
  // Stopped after the task took the second answer and before its member heard it; the first card's row is lost.
  const sql = hubStorage.sqlExecutor();
  const [row] = await sql.queryJson<{ cards: string }>(`select cards_json as cards from hub_tasks where id = '${id}';`);
  const cards = (JSON.parse(row!.cards) as Array<{ id: string }>).map((card) => card.id === second
    ? { ...card, state: "answered", answer: "Frankfurt", answeredBy: "User", answeredAt: new Date().toISOString(), noticeId: "answer-notice" } : card);
  await sql.runSql(`update hub_tasks set cards_json = '${JSON.stringify(cards).replaceAll("'", "''")}' where id = '${id}'; delete from hub_cards where card_id = '${first}';`);
  const tasks = new HubTasks(hubStorage, () => undefined);
  tasks.useNotices(ops);
  tasks.useCards(ops);
  assert.match((await told("taylor", 1))[0]!, /Still unanswered: "Which database\?"[\s\S]*Frankfurt/);
  await until(async () => (await ops.taskCard(first))?.state, (state) => state === "pending");
  assert.deepEqual(openTaskCards(await read(id)).map((card) => card.id), [first]);
  assert.equal(context.of("main").length, 1, "the main session is not told twice");
});

test("tasks blocked before cards: the main session of each chat gets them once, and a program from before cards still blocks with a reason", async (t) => {
  const context = await led(t);
  const { oldTool, read, desktopLink, told, page, hubStorage } = context;
  const id = await started(context, "Waits since last week");
  ok(await oldTool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: id, column: "Blocked", reason: "Needs the AWS key" }));
  assert.deepEqual([(await read(id)).columnNote, (await read(id)).cards], ["Needs the AWS key", undefined]);
  // The computer said so as it connected, before the task: as if it had only updated now.
  await hubStorage.sqlExecutor().runSql("delete from hub_task_counter where key like 'cards-asked:%';");
  const ready = async () => { while (ok<{ left: number }>(await desktopLink.tasks({ action: "cards-ready" })).left) { /* one chat a call */ } };
  await ready();
  assert.match((await told("main", 1))[0]!, /Waits since last week[\s\S]*Needs the AWS key/);
  await ready();
  assert.equal((await cardNotices(page, CHAT_E, main.id)).length, 1);
});

async function local(context: { local: () => Promise<Conversation> }) {
  return (await context.local()).messages;
}