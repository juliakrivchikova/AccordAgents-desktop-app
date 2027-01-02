import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import { HubTasks } from "../../hub/hubTasks";
import { PaperNotices } from "../../hub/paperNotices";
import { openTaskCards } from "../../shared/taskCards";
import type { HubOp, HubOpResult } from "../../shared/hubOps";
import type { TaskRecord } from "../../shared/tasks";
import type { ChatAppToolApproval, ChatParticipant, ChatUserQuestionSet, DecisionPlace, LocksBefore } from "../../shared/types";
import { PAPERS_ASK_NOTE } from "../../shared/taskPapers";
import { usedQuestionLine } from "../../shared/usedCardView";
import { chatUserQuestionSet } from "../../shared/userQuestions";
import { APP_TASKS_CREATE_TOOL, APP_TASKS_READ_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { mainActor } from "./chat/test/mainSessionFixtures";
import { phoneConfirmed } from "./artifacts/test/phoneConfirmed";
import { controlCardFromApproval } from "../../shared/mobileControlCards";
import { CHAT_A, CHAT_C, CHAT_E, cardNotices, drew, led, main, ok, refused, taylor, until } from "./test/tasksServer";

/**
 * Papers attached to a task (the User, 2026-12-30): their open questions are
 * the task's cards, answered on either side for both. The stand of
 * tasks.server.cards.test.ts.
 */

const card = (id: string, question: string, options = ["Markdown | Reads anywhere", "HTML"]) =>
  ["```decision", `id: ${id}`, `question: ${question}`, ...options.map((option) => `option: ${option}`), "recommended: 1", "```"].join("\n");
const FORMAT = card("format", "Which format?");
const PLACE = card("place", "Where does the button go?", ["Header", "Menu"]);

type Written = { ok: boolean; value?: { summary?: { id: string; headVersion: number }; version?: { versionEventId: string } }; error?: { message: string } };

async function stand(t: test.TestContext, turns?: Parameters<typeof led>[1]) {
  const context = await led(t, turns);
  const { ops, owner, desktopLink, read } = context;
  /** Drew runs on it: only it writes in its name. */
  const machine = { ...owner, deviceId: context.machineDeviceId, role: "machine", name: "Box", machineId: "box" };
  const apply = async (op: Record<string, unknown>, from: unknown = owner): Promise<HubOpResult> => (await ops.apply(from as never, { ops: [{ opId: `op-${randomUUID()}`, conversationId: CHAT_E, ...op } as HubOp] })).results[0]!;
  const write = async (kind: string, actor: string, request: Record<string, unknown>, chat = CHAT_E): Promise<Written> =>
    (await apply({ kind, conversationId: chat, actor, request: { conversationId: chat, ...request } }, actor === "drew" ? machine : owner) as unknown as { artifact: { result: Written } }).artifact.result;
  const paper = async (content: string, author = "taylor", chat = CHAT_E, name = "Plan") => (await write("artifact.create", author, { name, content }, chat)).value!.summary!.id;
  const revise = async (artifactId: string, content: string, author = "taylor") => {
    const { headVersion } = (await ops.artifacts.store.getById(artifactId))!;
    const { versionEventId } = (await ops.artifacts.store.getVersion(artifactId, headVersion))!;
    const revised = await write("artifact.revise", author, { artifactId, baseVersion: headVersion, baseVersionEventId: versionEventId, draft: true, content });
    assert.ok(revised.ok, revised.error?.message);
  };
  const answers = async (artifactId: string) => ((await ops.artifacts.store.getById(artifactId))!.decisions ?? []).map(({ id, answer }) => [id, answer?.option ?? answer?.words]);
  const update = (taskId: string, change: Record<string, unknown>) => desktopLink.tasks({ action: "update", requestId: randomUUID(), taskId, ...change } as never);
  const started = async (member: ChatParticipant = taylor) => ok<{ id: string }>(await context.tool(member === drew ? "machine" : "desktop", CHAT_E, member, APP_TASKS_CREATE_TOOL,
    { title: "Export a chat", type: "Feature", column: "In progress", assignee: "self" })).id;
  const open = async (taskId: string) => openTaskCards(await read(taskId)).map(({ question }) => question);
  /** The User answers in the paper, with a message to the member. */
  const inPaper = async (artifactId: string, decisionId: string, question: string, label: string, to: ChatParticipant = taylor) => {
    const place: DecisionPlace = { kind: "decision", artifactId, name: "Plan", version: 1, decisionId, question, option: { label } };
    const id = `answer-${randomUUID()}`;
    const message = { id, role: "user", content: "", createdAt: new Date().toISOString(), metadata: { deliveryTargets: [to.id], comments: [{ id: `c-${id}`, to: to.id, text: label, createdAt: new Date().toISOString(), place }] } };
    assert.equal((await apply({ kind: "message.create", message })).status, "accepted");
    return id;
  };
  return { ...context, apply, write, paper, revise, answers, update, started, open, inPaper };
}

const setOf = (approval: ChatAppToolApproval) => (approval.request as { userQuestion: ChatUserQuestionSet }).userQuestion.questions[0]!;

test("a paper's open questions block the task as its ordinary cards; answered on the task or in the paper, both have the answer and the member hears it once", async (t) => {
  const context = await stand(t);
  const { read, answer, asked, told, answers, update, open, inColumn, of } = context;
  const taskId = await context.started();
  const artifactId = await context.paper(`Saved as a file.\n\n${FORMAT}\n\nA button.\n\n${PLACE}`);
  const attached = ok<TaskRecord>(await update(taskId, { addPapers: [artifactId] }));
  assert.deepEqual(attached.papers, [{ artifactId, conversationId: CHAT_E, name: "Plan", version: 1, status: "draft", openDecisions: 2 }]);
  assert.equal(attached.labels.columnKind, "blocked");
  assert.deepEqual(attached.cards?.map(({ by, to, state, question }) => [by, to, state, question]), [["taylor", "taylor", "open", "Which format?"], ["taylor", "taylor", "open", "Where does the button go?"]]);
  const first = await asked("Which format?");
  assert.equal(controlCardFromApproval(CHAT_E, first).blocksTask?.paper?.artifactId, artifactId, "the phone leads to it");
  assert.deepEqual(setOf(first).options, [{ label: "Markdown (Recommended)", description: "Reads anywhere" }, { label: "HTML" }]);

  await answer(first, "Markdown (Recommended)");
  assert.match((await told("taylor", 1))[0]!, /question of the Draft of the paper "Plan"[\s\S]*Still unanswered: "Where does the button go\?"[\s\S]*Markdown/);
  assert.deepEqual(await answers(artifactId), [["format", "Markdown"], ["place", undefined]]);
  assert.deepEqual(await open(taskId), ["Where does the button go?"]);

  // In the paper: her message brings the answer, no notice says it again.
  await context.inPaper(artifactId, "place", "Where does the button go?", "Menu");
  await inColumn(taskId, "working");
  await until(context.pending, (cards) => cards.length === 0);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await cardNotices(context.page, CHAT_E, taylor.id)).length, 1);
  assert.equal(of("main").length, 0, "the main session is not asked what only the User decides");
  assert.equal((await read(taskId)).papers?.[0]?.openDecisions, undefined);
  const row = (await context.cards()).find((item) => item.summary.includes("Where does the button go?"))!;
  assert.deepEqual([row.status, row.questionAnswers], ["approved", { q1: { selected: ["Menu"] } }], "the card in the chat shows her answer, not Cancelled");
});

test("the task follows its papers: a question replaced, answered elsewhere, taken back, gone, or its paper taken off", async (t) => {
  const context = await stand(t);
  const { answer, asked, answers, update, open, revise, read, inPaper } = context;
  const taskId = await context.started();
  const artifactId = await context.paper(`Text.\n\n${FORMAT}\n\n${PLACE}`);
  ok(await update(taskId, { addPapers: [artifactId] }));
  const old = await asked("Which format?");
  await revise(artifactId, `Text.\n\n${card("file-format", "Which file format?")}\n\n${PLACE}`);
  await until(() => open(taskId), (list) => list.includes("Which file format?") && !list.includes("Which format?"));
  await assert.rejects(answer(old, "HTML"));
  assert.deepEqual(await answers(artifactId), [["file-format", undefined], ["place", undefined]]);
  // Words around the questions change nothing on the task.
  const before = openTaskCards(await read(taskId)).map(({ id }) => id);
  await revise(artifactId, `Other text.\n\n${card("file-format", "Which file format?")}\n\n${PLACE}`);
  await quiet();
  assert.deepEqual(openTaskCards(await read(taskId)).map(({ id }) => id).sort(), before.sort());
  // The User takes her message back: the question waits again.
  const messageId = await inPaper(artifactId, "file-format", "Which file format?", "HTML", main);
  await until(() => open(taskId), (list) => list.length === 1);
  assert.equal((await context.apply({ kind: "message.remove", messageId })).status, "accepted");
  await until(() => open(taskId), (list) => list.length === 2);
  assert.equal((await read(taskId)).cards!.length, 2);
  await revise(artifactId, `Other text.\n\n${PLACE}`);
  await until(() => open(taskId), (list) => list.length === 1);
  // Its turn with the answer she took back is over: nobody works on the task.
  await until(async () => (await context.page(CHAT_E)).messages!.filter(({ participantId, status }) => participantId === taylor.id && status === "done").length, (count) => count === 1);
  const off = ok<TaskRecord>(await update(taskId, { removePapers: [artifactId] }));
  assert.deepEqual([off.papers, off.cards, off.labels.columnKind], [undefined, undefined, "paused"]);
  await until(context.pending, (cards) => cards.length === 0);
  assert.equal((await context.cards()).every(({ taskCardClosed, status }) => status !== "pending" || taskCardClosed), true);
});

test("the User moves the task on without an answer: that question blocks it no more, a new one does; another assignee is asked them all", async (t) => {
  const context = await stand(t);
  const { update, open, revise, read, tool } = context;
  const taskId = await context.started();
  const artifactId = await context.paper(`Text.\n\n${FORMAT}`);
  ok(await update(taskId, { addPapers: [artifactId] }));
  assert.match(refused(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId, column: "In progress" }), "invalid_request").message, /app_paper_revise/);
  assert.match(refused(await context.block(taylor, taskId, { withdraw: [openTaskCards(await read(taskId))[0]!.id] }), "invalid_request").message, /stands in the paper "Plan"/);
  const moved = ok<TaskRecord>(await update(taskId, { column: "In progress" }));
  assert.deepEqual([moved.labels.columnKind, moved.cards], ["working", undefined]);
  await revise(artifactId, `New text.\n\n${FORMAT}\n\n${PLACE}`);
  await until(() => open(taskId), (list) => list.join() === "Where does the button go?");
  assert.equal((await read(taskId)).labels.columnKind, "blocked");
  ok(await update(taskId, { assignee: { participantId: drew.id, handle: "drew" } }));
  await until(() => read(taskId), (task) => openTaskCards(task).length > 0 && openTaskCards(task).every(({ to }) => to === "drew"));
  // Done or with nobody, it asks nothing.
  ok(await update(taskId, { column: "Done" }));
  assert.deepEqual(await open(taskId), []);
});

test("a change of locked text is let by the User alone: on the computer, or with her phone's word; the main session cannot answer it", async (t) => {
  const context = await stand(t);
  const { answer, asked, answers, update, write, ops, apply } = context;
  const taskId = await context.started();
  const created = await write("artifact.create", "taylor", { name: "Plan", content: "The export is a folder." });
  const artifactId = created.value!.summary!.id;
  ok(await update(taskId, { addPapers: [artifactId] }));
  assert.ok((await write("artifact.lock", "user", { artifactId, versionEventId: created.value!.version!.versionEventId, from: 0, to: 23 })).ok);
  const lock = async () => (await ops.artifacts.store.getById(artifactId))!.locks![0]!;
  assert.ok((await write("artifact.ask", "taylor", { artifactId, lockId: (await lock()).id, to: "The export is one zip file.", why: "One file is easier to send." })).ok);
  const approval = await asked("Change locked text");
  assert.equal(setOf(approval).question, "Change locked text in “Plan”?\nNow: The export is a folder.\nNew: The export is one zip file.\nOne file is easier to send.");
  await assert.rejects(answer(approval, "Allow this change", { participantId: main.id, handle: "main" }), /Only the User/);
  const byMain = await context.desktopChat.memberControlFromTool("answer", mainActor(["participants.control"], { conversationId: CHAT_E, participantId: main.id }),
    { approvalId: approval.id, choice: "answer", answers: { q1: { selected: ["Allow this change"] } } });
  assert.match(String(byMain.error), /only User decides it/);
  // On the computer she is asked for her finger first; without it nothing is sent.
  const confirmed: string[] = [];
  context.desktopChat.comments.confirmLockedChanges = async ([place]) => { confirmed.push(`${place!.option!.label}: ${place!.wording}`); return false; };
  await answer(approval, "Allow this change");
  assert.deepEqual(confirmed, ["Allow this change: The export is one zip file."]);

  const keys = generateKeyPairSync("ed25519");
  const phone = { originId: "phone-1", publicKeyDerBase64: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"), privateKeyDerBase64: keys.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") };
  const device = { deviceId: phone.originId, publicKeyDerBase64: phone.publicKeyDerBase64, role: "phone" as const, name: "Phone", addedAt: "" };
  const byPhone = async (confirmation?: unknown) => (await apply({ kind: "card.answer", cardId: approval.id, answer: { approve: true, questionAnswers: { q1: { selected: ["Allow this change"] } }, ...(confirmation ? { confirmation } : {}) } }, device)) as { status: string; reason?: string };
  assert.match((await byPhone()).reason ?? "", /needs your confirmation/);
  assert.match((await byPhone(phoneConfirmed(phone as never, artifactId, { ...(await lock()).asked!, to: "Anything." }))).reason ?? "", /needs your confirmation/);
  assert.deepEqual((await answers(artifactId)).map(([, given]) => given), [undefined]);
  assert.equal((await byPhone(phoneConfirmed(phone as never, artifactId, (await lock()).asked!))).status, "accepted");
  assert.deepEqual((await answers(artifactId)).map(([, given]) => given), ["Allow this change"]);
  assert.match((await context.told("taylor", 1))[0]!, /The new text, whole: "The export is one zip file\."[\s\S]*Make the change now/);
});

test("a piece of locked text let change on the task's card is changed by the server, and the member is told the version", async (t) => {
  const context = await stand(t);
  const { answer, asked, answers, update, write, ops, open } = context;
  const taskId = await context.started();
  // Written in another chat of the project than the task's.
  const created = await write("artifact.create", "taylor", { name: "Plan", content: "The export is a folder. It takes 5 minutes." }, CHAT_A);
  const artifactId = created.value!.summary!.id;
  ok(await update(taskId, { addPapers: [artifactId] }));
  assert.ok((await write("artifact.lock", "user", { artifactId, versionEventId: created.value!.version!.versionEventId, from: 0, to: 43 }, CHAT_A)).ok);
  for (const [oldText, newText] of [["a folder", "one zip file"], ["5 minutes", "a minute"]]) {
    assert.ok((await write("artifact.ask", "taylor", { artifactId, lockId: "", piece: { oldText, newText } }, CHAT_A)).ok);
  }
  await until(() => open(taskId), (list) => list.length === 2);
  // Unlocked, and locked again with ⌘Z: the task asks them again.
  const [{ id: lockId }] = (await ops.artifacts.store.getById(artifactId))!.locks!;
  const { value: off } = await write("artifact.unlock", "user", { artifactId, lockId }, CHAT_A) as { value?: { replaced?: LocksBefore } };
  await until(context.pending, (cards) => cards.length === 0);
  assert.ok((await write("artifact.lock", "user", { artifactId, versionEventId: created.value!.version!.versionEventId, from: 0, to: 0, back: off!.replaced }, CHAT_A)).ok);
  await until(() => open(taskId), (list) => list.length === 2);
  const approval = await asked("a folder");
  assert.match(setOf(approval).question, /^Change locked text in “Plan”\?\nNow: The export is a folder\.[^\n]*\nNew: The export is one zip file\./);
  context.desktopChat.comments.confirmLockedChanges = async () => true;
  await answer(approval, "Allow this change");
  const record = (await ops.artifacts.store.getById(artifactId))!;
  assert.equal(record.headVersion, 2);
  assert.equal(record.locks![0]!.passage.quote, "The export is one zip file. It takes 5 minutes.");
  assert.match((await context.told("taylor", 1))[0]!, /The change, word for word: "a folder" becomes "one zip file"\.[\s\S]*made the change itself[\s\S]*"a folder" is in the Draft/);
  assert.deepEqual([(await open(taskId)).length, (await answers(artifactId)).length], [1, 1], "the other one still waits");
  // Kept as it is, with a note of what is wrong: an older app, or a phone without the paper's chat, answers so.
  const other = await asked("a minute");
  assert.equal(setOf(other).allowsOther, false);
  await answer(other, "Keep as it is", undefined, "It takes five.");
  assert.deepEqual([(await answers(artifactId)).map(([, answer]) => answer), await open(taskId)], [["Keep as it is"], []], "answered: the card is gone, the paper keeps what she said");
  assert.match((await context.told("taylor", 2))[1]!, /did not let the locked text change[\s\S]*Keep as it is \(note: It takes five\.\)/);
});

test("only a published paper of the task's project is attached; a server that stopped midway raises the cards at its start, and a deleted paper leaves the task", async (t) => {
  const context = await stand(t);
  const { update, open, read, inColumn, hubStorage, ops } = context;
  const taskId = await context.started(drew);
  const [other, near] = [await context.paper(FORMAT, "user", CHAT_C), await context.paper(FORMAT, "user", CHAT_A)];
  assert.match(refused(await update(taskId, { addPapers: [other] }), "invalid_request").message, /in this project/);
  assert.match(refused(await update(taskId, { removePapers: [near] }), "invalid_request").message, /It has none/);
  // Another chat of the project: its author is not here, so the card is the assignee's.
  const sql = hubStorage.sqlExecutor();
  await sql.runSql(`update hub_tasks set papers_json = '${JSON.stringify([{ artifactId: near, conversationId: CHAT_A }])}' where id = '${taskId}';`);
  assert.deepEqual(await open(taskId), []);
  const restarted = new HubTasks(hubStorage, () => undefined);
  restarted.useNotices(ops);
  restarted.useCards(ops);
  await until(() => read(taskId), (task) => openTaskCards(task).map(({ by, to }) => `${by} ${to}`).join() === "drew drew");
  await inColumn(taskId, "blocked");
  const card = await context.asked("Which format?");
  const { paper, otherChatPaper } = controlCardFromApproval(CHAT_E, card).blocksTask!;
  assert.deepEqual([paper, otherChatPaper?.conversationId], [undefined, CHAT_A], "a phone app of before answers it on its card: a message of this chat does not reach that paper");
  await context.desktopChat.setArchived({ conversationId: CHAT_A, archived: true });
  await context.desktopChat.deleteConversation({ conversationId: CHAT_A } as never);
  await until(() => read(taskId), (task) => !task.papers && !task.cards && task.labels.columnKind !== "blocked");
});

test("members attach papers with their tools, on the computer and on a machine: the answer says what blocks the task, a read names each paper and its question's card, and one is taken off", async (t) => {
  const context = await stand(t);
  const { tool, answer } = context;
  const [plan, near] = [await context.paper(`Text.\n\n${FORMAT}`), await context.paper("Criteria.", "user", CHAT_A)];
  type Answer = { ok: boolean; note?: string; value: { id: string; columnKind?: string; papers?: unknown[]; cards?: Array<Record<string, unknown>> } };
  for (const [where, member, handle] of [["desktop", taylor, "taylor"], ["machine", drew, "drew"]] as const) {
    const call = async (name: string, args: Record<string, unknown>) => await tool(where, CHAT_E, member, name, args) as Answer;
    const made = await call(APP_TASKS_CREATE_TOOL, { title: `Export a chat (${handle})`, type: "Feature", column: "In progress", assignee: "self", papers: [plan, plan] });
    const listed = { artifactId: plan, name: "Plan", version: 1, status: "draft", openDecisions: 1 };
    assert.deepEqual([made.ok, made.note, made.value.columnKind, made.value.papers], [true, PAPERS_ASK_NOTE, "blocked", [listed]], JSON.stringify(made));
    const taskId = made.value.id;
    const added = await call(APP_TASKS_UPDATE_TOOL, { taskId, addPapers: [near] });
    assert.deepEqual(added.value.papers, [listed, { artifactId: near, conversationId: CHAT_A, name: "Plan", version: 1, status: "published" }], "one of another chat says where it is read");
    const { value } = await call(APP_TASKS_READ_TOOL, { taskId });
    assert.deepEqual(value.papers, added.value.papers);
    assert.deepEqual(value.cards?.map(({ question, paper, state }) => [question, paper, state]), [["Which format?", { artifactId: plan, name: "Plan", decisionId: "format" }, "waits for an answer"]]);
    const off = await call(APP_TASKS_UPDATE_TOOL, { taskId, removePapers: [plan] });
    assert.deepEqual([off.note, off.value.papers?.length, off.value.columnKind], [undefined, 1, "paused"]);
    assert.match(refused(await call(APP_TASKS_UPDATE_TOOL, { taskId, addPapers: "Plan" }), "invalid_request").message, /Papers are a list of artifactId/);
  }
  // Once answered, attaching it asks nothing.
  const { value: { id: taskId } } = await tool("desktop", CHAT_E, taylor, APP_TASKS_CREATE_TOOL, { title: "Again", type: "Feature", assignee: "self", papers: [plan] }) as Answer;
  await answer((await until(context.pending, (cards) => cards.length === 1))[0]!, "HTML");
  await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId, removePapers: [plan] });
  const quiet = await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId, addPapers: [plan] }) as Answer;
  assert.deepEqual([quiet.note, quiet.value.papers], [undefined, [{ artifactId: plan, name: "Plan", version: 1, status: "draft" }]]);
});

test("locked text a member asked to change is unlocked: it goes on with the same request, its task is at work again, and who gave it hears the result", async (t) => {
  let taskId = "";
  const turns = [async () => {
    ok(await context.update(await until(async () => taskId, Boolean), { addPapers: [artifactId] }));
    const [lock] = (await context.ops.artifacts.store.getById(artifactId))!.locks!;
    assert.ok((await context.write("artifact.ask", "taylor", { artifactId, lockId: lock!.id, to: "The export is one zip file." })).ok);
    return "Asked for it.";
  }, async () => "Changed it."];
  const context: Awaited<ReturnType<typeof stand>> = await stand(t, { taylor: () => turns.shift()!() });
  const { write, ops, hubStorage, desktopChat, told, inColumn, local } = context;
  const notices = new PaperNotices(ops, hubStorage.hubOps(), () => undefined);
  ops.onApplied(({ entry }) => void notices.applied(entry));
  const created = (await write("artifact.create", "taylor", { name: "Plan", content: "The export is a folder." })).value!;
  const artifactId = created.summary!.id;
  const part = { artifactId, versionEventId: created.version!.versionEventId, from: 0, to: 23 };
  assert.ok((await write("artifact.lock", "user", part)).ok);
  const actor = mainActor(undefined, { conversationId: CHAT_E, participantId: main.id, triggerMessageId: `${CHAT_E}-start`, triggerThreadId: `${CHAT_E}-start`, turnSegmentId: "turn-main" });
  const given = await desktopChat.delegateTaskFromTool(actor, { assignee: "taylor", title: "Zip it", type: "Feature", description: "What and why.", task: "Make it a zip." }) as { ok: boolean; taskId?: string };
  taskId = String(given.taskId);
  await inColumn(taskId, "blocked");
  await until(local, (chat) => chat.messages.some(({ content, status }) => content.startsWith("Asked for it") && status !== "pending"));
  assert.ok((await write("artifact.unlock", "user", part)).ok);
  assert.match((await told("taylor", 2))[1]!, /User unlocked text in the paper "Plan"[\s\S]*one zip file/);
  await inColumn(taskId, "working");
  await until(async () => context.of("main").filter((prompt) => prompt.includes("Changed it.")), (found) => found.length === 1);
});

/** The User's Send all: her answers to the questions of papers, in one message to a member. */
test("a request she declined with Send all blocks the task again once that message is out of the queue", async (t) => {
  const context = await stand(t);
  const { write, update, open, ops } = context;
  const taskId = await context.started();
  const { value } = await write("artifact.create", "taylor", { name: "Plan", content: "The export is a folder." });
  const artifactId = value!.summary!.id;
  ok(await update(taskId, { addPapers: [artifactId] }));
  assert.ok((await write("artifact.lock", "user", { artifactId, versionEventId: value!.version!.versionEventId, from: 0, to: 23 })).ok);
  assert.ok((await write("artifact.ask", "taylor", { artifactId, lockId: "", piece: { oldText: "a folder", newText: "one file" } })).ok);
  await until(() => open(taskId), (list) => list.length === 1);
  const before = (await ops.artifacts.store.getById(artifactId))!.locks;
  const [id, createdAt] = [`answer-${randomUUID()}`, new Date().toISOString()];
  const place: DecisionPlace = { kind: "decision", artifactId, name: "Plan", version: 1, decisionId: `lock ${before![0]!.asks![0]!.id}`, question: "Change locked text?", option: { label: "Keep as it is" }, wording: "one file", replaces: "a folder" };
  const message = { id, role: "user", content: "", createdAt, metadata: { deliveryTargets: [main.id], sentAll: true, comments: [{ id: `c-${id}`, to: main.id, text: "Keep as it is", createdAt, place }] } };
  assert.equal((await context.apply({ kind: "message.create", message })).status, "accepted");
  await until(() => open(taskId), (list) => list.length === 0);
  assert.equal((await context.apply({ kind: "message.remove", messageId: id })).status, "accepted");
  await until(() => open(taskId), (list) => list.length === 1);
  assert.deepEqual((await ops.artifacts.store.getById(artifactId))!.locks, before);
});

test("her answers to requests sent one by one to a busy member are one message: the task of the first goes on with the turn that takes it", async (t) => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const context = await stand(t, { taylor: async (prompt) => { if (prompt.includes("Hold on")) await busy; return "Noted."; } });
  const { write, update, read, desktopChat } = context;
  desktopChat.comments.confirmLockedChanges = async () => true;
  const asking = async (name: string): Promise<DecisionPlace> => {
    const { value } = await write("artifact.create", "taylor", { name, content: "The export is a folder." });
    const artifactId = value!.summary!.id;
    assert.ok((await write("artifact.lock", "user", { artifactId, versionEventId: value!.version!.versionEventId, from: 0, to: 23 })).ok);
    assert.ok((await write("artifact.ask", "taylor", { artifactId, lockId: "", piece: { oldText: "a folder", newText: "one file" } })).ok);
    const [lock] = (await context.ops.artifacts.store.getById(artifactId))!.locks!;
    return { kind: "decision", artifactId, name, version: 1, decisionId: `lock ${lock!.asks![0]!.id}`, question: "Change locked text?", option: { label: "Allow this change" }, wording: "one file", replaces: "a folder" };
  };
  const [onTask, other] = [await asking("Plan"), await asking("Rules")];
  // It is at work on another task too, so this one goes on only with its own answer.
  const [taskId] = [await context.started(), await context.started()];
  ok(await update(taskId, { addPapers: [onTask.artifactId] }));
  await context.inColumn(taskId, "blocked");
  await desktopChat.sendMessage({ conversationId: CHAT_E, content: "@taylor Hold on", runId: randomUUID() });
  await context.told("taylor", 1);
  const send = (place: DecisionPlace) => desktopChat.comments.change({ conversationId: CHAT_E, action: "send", runId: randomUUID(), comment: { id: randomUUID(), to: taylor.id, text: "Allow this change", createdAt: new Date().toISOString(), place } });
  await send(onTask);
  await until(() => read(taskId), (task) => openTaskCards(task).length === 0);
  await send(other);
  await until(() => context.page(CHAT_E), ({ messages = [] }) => messages.filter(({ metadata }) => metadata?.comments?.length).length === 1);
  await quiet();
  assert.equal((await read(taskId)).labels.columnKind, "blocked");
  finish();
  await context.inColumn(taskId, "working");
});

async function sendAll(context: Awaited<ReturnType<typeof stand>>, answers: ReadonlyArray<[artifactId: string, decisionId: string, question: string, label: string]>, to: ChatParticipant = taylor, chat = CHAT_E): Promise<string> {
  const [id, createdAt] = [`answer-${randomUUID()}`, new Date().toISOString()];
  const comments = answers.map(([artifactId, decisionId, question, label], index) =>
    ({ id: `c-${index}-${id}`, to: to.id, text: label, createdAt, place: { kind: "decision", artifactId, name: "Plan", version: 1, decisionId, question, option: { label } } satisfies DecisionPlace }));
  assert.equal((await context.apply({ kind: "message.create", conversationId: chat, message: { id, role: "user", content: "", createdAt, metadata: { deliveryTargets: [to.id], comments } } })).status, "accepted");
  return id;
}
const quiet = () => new Promise((resolve) => setTimeout(resolve, 400));

test("a delegated task whose questions are answered in the paper: one send starts its member once, and the main session hears the result of that turn", async (t) => {
  let turn = 0;
  const context: Awaited<ReturnType<typeof stand>> = await stand(t, { taylor: async () => {
    turn += 1;
    if (turn > 1) return turn === 2 ? "All done." : "Extra.";
    const artifactId = await context.paper(`Text.\n\n${FORMAT}\n\n${PLACE}`);
    ok(await context.tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId, addPapers: [artifactId] }));
    return "The plan waits for her.";
  } });
  const actor = mainActor(undefined, { conversationId: CHAT_E, participantId: main.id, triggerMessageId: `${CHAT_E}-start`, triggerThreadId: `${CHAT_E}-start`, turnSegmentId: "turn-main" });
  const { taskId = "" } = await context.desktopChat.delegateTaskFromTool(actor, { assignee: "taylor", title: "Write the plan", type: "Feature", description: "What and why.", task: "Write it." }) as { taskId?: string };
  await until(context.pending, (cards) => cards.length === 2);
  await until(context.local, (chat) => chat.messages.some(({ content }) => content === "The plan waits for her."));
  const { artifactId } = (await context.read(taskId)).papers![0]!;
  await sendAll(context, [[artifactId, "format", "Which format?", "HTML"], [artifactId, "place", "Where does the button go?", "Menu"]]);
  await context.inColumn(taskId, "working");
  const results = await until(async () => context.of("main").filter((prompt) => prompt.includes("All done.")), (found) => found.length > 0);
  await quiet();
  assert.deepEqual([results.length, context.of("taylor").length, (await cardNotices(context.page, CHAT_E, taylor.id)).length], [1, 2, 0]);
});

test("one send that answers the papers of two delegated tasks ends both with that turn's reply; an answer changed later is no work on them", async (t) => {
  const delegated: string[] = [];
  let turn = 0;
  const context: Awaited<ReturnType<typeof stand>> = await stand(t, { taylor: async () => {
    turn += 1;
    if (turn > 2) return turn === 3 ? "Both done." : "Changed.";
    const taskId = (await until(async () => delegated, ({ length }) => length === turn)).at(-1)!;
    ok(await context.tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId, addPapers: [await context.paper(`Text.\n\n${turn === 1 ? FORMAT : PLACE}`, "taylor", CHAT_E, `Plan ${turn}`)] }));
    return `Plan ${turn} waits for her.`;
  } });
  const actor = mainActor(undefined, { conversationId: CHAT_E, participantId: main.id, triggerMessageId: `${CHAT_E}-start`, triggerThreadId: `${CHAT_E}-start`, turnSegmentId: "turn-main" });
  const papers: string[] = [];
  for (const title of ["Write the plan", "Write the rules"]) {
    const { taskId = "" } = await context.desktopChat.delegateTaskFromTool(actor, { assignee: "taylor", title, type: "Feature", description: "What and why.", task: "Write it." }) as { taskId?: string };
    delegated.push(taskId);
    await until(context.pending, (cards) => cards.length === delegated.length);
    await until(context.local, (chat) => chat.messages.some(({ content }) => content === `Plan ${delegated.length} waits for her.`));
    papers.push((await context.read(taskId)).papers![0]!.artifactId);
  }
  await sendAll(context, [[papers[0]!, "format", "Which format?", "HTML"], [papers[1]!, "place", "Where does the button go?", "Menu"]]);
  const results = async () => (await context.local()).messages.flatMap(({ metadata }) => metadata?.participantRequest?.items ?? []).filter(({ taskId }) => delegated.includes(taskId ?? ""));
  const said = async () => { const { messages } = await context.local(); return (await results()).map(({ replyMessageId }) => messages.find(({ id }) => id === replyMessageId)?.content); };
  await until(results, (items) => items.every(({ status }) => status === "answered"));
  assert.deepEqual(await said(), ["Both done.", "Both done."]);
  await sendAll(context, [[papers[0]!, "format", "Which format?", "Markdown"]]);
  const changed = (await until(context.local, (chat) => chat.messages.some(({ content }) => content === "Changed."))).messages.find(({ content }) => content === "Changed.")!;
  await quiet();
  assert.deepEqual([changed.metadata?.requestAnswer, (await results()).map(({ followUpReplyMessageIds }) => followUpReplyMessageIds), await said()], [undefined, [undefined, undefined], ["Both done.", "Both done."]]);
});

test("answers sent together reach a member her message did not go to in one notice, also those of a paper of another chat, and are not told again", async (t) => {
  const context = await stand(t);
  const taskId = await context.started();
  const [near, here] = [await context.paper(`Text.\n\n${FORMAT}\n\n${PLACE}`, "user", CHAT_A), await context.paper(`Text.\n\n${card("name", "Which name?", ["Falcon", "Heron"])}\n\n${card("size", "Which size?", ["Small", "Large"])}`)];
  ok(await context.update(taskId, { addPapers: [near, here] }));
  assert.equal((await context.open(taskId)).length, 4);
  await sendAll(context, [[near, "format", "Which format?", "HTML"], [near, "place", "Where does the button go?", "Menu"]], drew, CHAT_A);
  const [first] = await context.told("taylor", 1);
  assert.match(first!, /answered 2 cards[\s\S]*"Where does the button go\?"[\s\S]*"Which format\?" User answered: HTML[\s\S]*Still unanswered: "Which name\?"; "Which size\?"[\s\S]*Menu/);
  assert.equal((await context.read(taskId)).labels.columnKind, "blocked");
  await sendAll(context, [[here, "name", "Which name?", "Heron"], [here, "size", "Which size?", "Large"]], main);
  const second = (await context.told("taylor", 2))[1]!;
  assert.match(second, /answered 2 cards[\s\S]*"Which name\?" User answered: Heron[\s\S]*No card of the task waits any more[\s\S]*Large/);
  await context.inColumn(taskId, "working");
  const restarted = new HubTasks(context.hubStorage, () => undefined);
  restarted.useNotices(context.ops);
  restarted.useCards(context.ops);
  await quiet();
  assert.deepEqual([context.of("taylor").length, (await cardNotices(context.page, CHAT_E, taylor.id)).length], [2, 2]);
});

test("a question of a paper another member saved holds the part of the paper's owner, whom the answer goes to; given to a new owner, the paper asks for that one from then on, and nobody is left waiting", async (t) => {
  const context = await stand(t);
  const taskId = ok<TaskRecord>(await context.desktopLink.tasks({ action: "create", conversationId: CHAT_E, participantId: main.id, requestId: "split", title: "Split", type: "Feature", column: "In progress",
    assignee: { participantId: taylor.id, handle: "taylor" }, addMember: { participantId: drew.id, handle: "drew" } } as never)).id;
  const created = await context.write("artifact.create", "taylor", { name: "Plan", content: "Text.", contributors: ["drew"] });
  const artifactId = created.value!.summary!.id;
  const save = async (content: string) => context.revise(artifactId, content, "drew");
  await save(`Text.\n\n${FORMAT}`);
  ok(await context.update(taskId, { addPapers: [artifactId] }));
  const cards = async () => openTaskCards(await context.read(taskId)).map(({ by, to, question }) => [by, to, question]);
  const parts = async () => Object.fromEntries((await context.read(taskId)).members!.map(({ handle, columnName }) => [handle, columnName]));
  assert.deepEqual(await cards(), [["drew", "taylor", "Which format?"]]);
  assert.deepEqual(await parts(), { taylor: "Blocked", drew: "Backlog" });
  assert.ok((await context.write("artifact.access", "taylor", { artifactId, owner: "drew" })).ok);
  await save(`Text.\n\n${FORMAT}\n\n${PLACE}`);
  await until(cards, (open) => open.length === 2);
  assert.deepEqual(await cards(), [["drew", "taylor", "Which format?"], ["drew", "drew", "Where does the button go?"]]);
  await context.inPaper(artifactId, "format", "Which format?", "HTML", drew);
  await until(parts, ({ taylor: part }) => part !== "Blocked");
  await quiet();
  assert.deepEqual([(await cardNotices(context.page, CHAT_E, taylor.id)).length, (await cardNotices(context.page, CHAT_E, drew.id)).length], [1, 0], "her message tells the new owner, the server the one that waited");
});

test("a paper with many questions asks them all, and leaves its member's own cards their room", async (t) => {
  const context = await stand(t);
  const taskId = await context.started();
  const many = Array.from({ length: 20 }, (_value, index) => card(`q${index}`, `Question ${index}?`));
  ok(await context.update(taskId, { addPapers: [await context.paper(many.join("\n\n"))] }));
  assert.equal((await context.open(taskId)).length, 20);
  ok(await context.block(taylor, taskId, { cards: [{ kind: "question", text: "Which database?" }] }));
  assert.equal((await context.open(taskId)).length, 21);
});

test("a paper a task waits to have signed is signed by the User alone; who asked and who works on the task both hear it, and signed in the paper it lets the task go on", async (t) => {
  const context = await stand(t);
  const { answer, asked, ops, write, update } = context;
  const notices = new PaperNotices(ops, context.hubStorage.hubOps(), () => undefined);
  ops.onApplied(({ entry }) => void notices.applied(entry));
  const taskId = await context.started();
  // Main's own plan, on a task @taylor works on.
  const created = await write("artifact.create", "main", { name: "Plan", content: "Text.", signable: true });
  const artifactId = created.value!.summary!.id;
  const news = async () => (await context.page(CHAT_E)).messages.flatMap(({ metadata }) => (metadata?.paperNotice ? [`${metadata.paperNotice.kind} ${metadata.paperNotice.participantId}`] : []));
  const ask = async (version: number) => {
    for (const kind of ["artifact.sign", "artifact.askSign"]) assert.ok((await write(kind, "main", { artifactId, version })).ok);
    return asked(`v${version}`);
  };
  const signedBy = async () => (await ops.artifacts.store.listSignatures(artifactId)).filter(({ signer }) => signer === "user").length;
  ok(await update(taskId, { addPapers: [artifactId] }));
  const first = await ask(1);
  assert.equal(setOf(first).question, "Sign “Plan” v1?");
  await assert.rejects(answer(first, "Sign", { participantId: main.id, handle: "main" }), /Only the User/);
  const byMain = await context.desktopChat.memberControlFromTool("answer", mainActor(["participants.control"], { conversationId: CHAT_E, participantId: main.id }),
    { approvalId: first.id, choice: "answer", answers: { q1: { selected: ["Sign"] } } });
  assert.match(String(byMain.error), /only User decides it/);
  assert.equal(await signedBy(), 0);
  await answer(first, "Not now");
  assert.match((await context.told("taylor", 1))[0]!, /Not now/);
  assert.deepEqual(await until(news, (all) => all.length > 0), [`not-now ${main.id}`]);

  const second = await ask(1);
  await context.inColumn(taskId, "blocked");
  assert.ok((await write("artifact.sign", "user", { artifactId, version: 1 })).ok);
  await until(() => context.open(taskId), (list) => list.length === 0);
  assert.match((await context.told("taylor", 2))[1]!, /Sign “Plan” v1\?[\s\S]*Sign/);
  await context.inColumn(taskId, "working");
  assert.deepEqual([await signedBy(), (await until(news, (all) => all.length > 1)).at(-1), (await context.cards()).find(({ id }) => id === second.id)?.status], [1, `signed ${main.id}`, "approved"]);
});

test("Not now and a signature given in the paper are what the task's card says, and its member hears each once", async (t) => {
  const context = await stand(t);
  const { ops, write } = context;
  const notices = new PaperNotices(ops, context.hubStorage.hubOps(), () => undefined);
  ops.onApplied(({ entry }) => void notices.applied(entry));
  const taskId = await context.started();
  const asks = async (by: string, version: number, meanwhile = async (): Promise<unknown> => undefined) => {
    const artifactId = (await write("artifact.create", by, { name: `Plan of ${by}`, content: "Text.", signable: true })).value!.summary!.id;
    for (const kind of ["artifact.sign", "artifact.askSign"]) assert.ok((await write(kind, by, { artifactId, version })).ok);
    await meanwhile();
    ok(await context.update(taskId, { addPapers: [artifactId] }));
    const { id } = await context.asked(`Plan of ${by}`);
    return { artifactId, version, id, requestId: (await ops.artifacts.store.getById(artifactId))!.paper!.signRequest!.id };
  };
  const line = async (cardId: string) => {
    const card = await until(async () => (await context.cards()).find(({ id }) => id === cardId), (one) => one?.status !== "pending");
    const { ended, answer } = usedQuestionLine(card!, chatUserQuestionSet(card!.request)!);
    return [ended, answer];
  };
  const told = async () => (await cardNotices(context.page, CHAT_E, taylor.id)).map(({ content }) => content);
  // Her own paper: the paper tells @taylor, the task nothing more.
  const own = await asks("taylor", 1);
  assert.ok((await write("artifact.declineSign", "user", own)).ok);
  assert.deepEqual(await line(own.id), ["Answered", "Not now"]);
  assert.ok((await write("artifact.askSign", "taylor", own)).ok);
  const again = await context.asked("Plan of taylor");
  assert.ok((await write("artifact.sign", "user", own)).ok);
  assert.deepEqual([await line(again.id), await told()], [["Answered", "Sign"], []]);
  // Asked by main, it holds @taylor's work, whom only the task tells.
  const mains = await asks("main", 1);
  assert.ok((await write("artifact.declineSign", "user", mains)).ok);
  assert.deepEqual(await line(mains.id), ["Answered", "Not now"]);
  assert.match((await until(told, (all) => all.length > 0)).join("\n"), /Plan of main[\s\S]*Not now/);
  // Who asked has left the chat: the paper has nobody to tell.
  const left = async () => {
    await context.desktopChat.removeParticipant({ conversationId: CHAT_E, participantId: drew.id });
    await until(() => context.hubStorage.getConversation(CHAT_E), (chat) => !(chat!.metadata.participants as ChatParticipant[]).some(({ id }) => id === drew.id));
  };
  const gone = await asks("drew", 1, left);
  assert.ok((await write("artifact.declineSign", "user", gone)).ok);
  assert.match((await until(told, (all) => all.length > 1)).at(-1)!, /Plan of drew[\s\S]*Not now/);
});

test("a member leaves the chat as its paper asks: the other papers' questions are asked all the same, and its own goes to the task's assignee", async (t) => {
  const context = await stand(t);
  const { ops, desktopLink, desktopChat, paper, update, read } = context;
  const taskId = ok<TaskRecord>(await desktopLink.tasks({ action: "create", conversationId: CHAT_E, participantId: main.id, requestId: "split", title: "Split", type: "Feature", column: "In progress",
    assignee: { participantId: taylor.id, handle: "taylor" }, addMember: { participantId: drew.id, handle: "drew" } } as never)).id;
  const papers = [await paper(`Text.\n\n${FORMAT}`, "drew", CHAT_E, "Of drew"), await paper(`Text.\n\n${PLACE}`)];
  const asked = async () => openTaskCards(await read(taskId)).map(({ to, question }) => `${to}: ${question}`).sort();
  const change = ops.changeTaskCards.bind(ops);
  ops.changeTaskCards = async (chat, cards) => (cards.raise?.some(({ participantId }) => participantId === drew.id) ? { refused: "the member that asks is no longer in its chat" } : change(chat, cards));
  ok(await update(taskId, { addPapers: papers }));
  assert.deepEqual(await asked(), ["taylor: Where does the button go?"]);
  await desktopChat.removeParticipant({ conversationId: CHAT_E, participantId: drew.id });
  await until(asked, (open) => open.length === 2);
  assert.deepEqual(await asked(), ["main: Which format?", "taylor: Where does the button go?"]);
});
