import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { hub as phoneHub, pairPhone } from "../../hub/test/hubPhoneFixtures";
import { requestHash } from "../../hub/hubTasks";
import { createChat } from "../../hub/hubOps/test/hubOpsFixtures";
import { APP_CHAT_ASK_USER_TOOL, APP_TASKS_BLOCK_TOOL, APP_TASKS_CREATE_TOOL, APP_TASKS_READ_TOOL } from "../../shared/appMcpToolContracts";
import { PHONE_ATTACHMENT_MAX_BYTES } from "../../shared/chatAttachments";
import { answerFiles } from "../../shared/hubCards";
import { chatUserQuestionSet, optionPictures } from "../../shared/userQuestions";
import type { HubTasksRequest, TaskComment, TaskRecord } from "../../shared/tasks";
import type { ChatAppToolApproval, ChatImageAttachment, ChatParticipant, Conversation, Given } from "../../shared/types";
import { wireTaskToolHandler } from "../appToolWiring";
import type { ChatService } from "./chat";
import { appliers } from "./chat/test/cardFixtures";
import { chatParts } from "./chat/test/chatParts";
import { HubClient } from "./hubClient";
import type { ServerChatLink } from "./serverChatLink";
import { CHAT_C, CHAT_E, drew, led, ok, permissions, refused, taylor, until } from "./test/tasksServer";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");
const OPTIONS = [{ label: "Bar", description: "Always in sight", picture: "bar.png" }, { label: "In the menu" }];
const picturesOf = (card: ChatAppToolApproval | undefined): ChatImageAttachment[] => optionPictures(chatUserQuestionSet(card?.request)?.questions);

/** The computer and a cloud machine, each with a disk and a project folder of its own, and the tools their members ask with. */
async function stand(t: test.TestContext) {
  const context = await led(t);
  // A member's device has its chat before the member asks anything in it.
  await until(() => context.local("machine").then(() => true, () => false), Boolean);
  const device = async (name: "desktop" | "machine", chat: ChatService, link: ServerChatLink, member: ChatParticipant) => {
    const [repo, disk] = [path.join(context.dir, name, "repo"), path.join(context.dir, name, "disk")];
    await Promise.all([repo, disk].map((folder) => mkdir(folder, { recursive: true })));
    await writeFile(path.join(repo, "bar.png"), PNG);
    const parts = chatParts(chat);
    (parts.attachments as unknown as { attachmentPath: (conversationId: string, key: string) => string }).attachmentPath = (_chat, key) => path.join(disk, key);
    const requireChat = parts.store.requireChat.bind(parts.store);
    parts.store.requireChat = async (id: string): Promise<Conversation> => ({ ...await requireChat(id), repoPath: repo });
    const client = new HubClient({ url: context.hubUrl, identity: async () => (name === "desktop" ? context.desktopIdentity : context.machineIdentity) });
    chat.setHubBlobReader((reference) => client.downloadBytes(reference));
    let tasks!: (actor: unknown, name: string, args: unknown) => Promise<unknown>;
    wireTaskToolHandler({ setTaskToolHandler: (next: typeof tasks) => { tasks = next; } } as never, chat, () => link);
    const actor = { conversationId: CHAT_E, participantId: member.id, roleConfigId: member.roleConfigId, roleConfigVersion: 1, capabilities: [], runId: "run",
      runPermissions: { ...permissions, repoRead: true } };
    const kept = (): Promise<string[]> => readdir(path.join(disk, "attachments")).catch(() => []);
    return { repo, kept, read: (attachmentId: string) => parts.chatReadTools.readChatAttachmentForTool(actor as never, { attachmentId }), tool: (tool: string, args: unknown) => tasks(actor, tool, args), ask: (args: unknown) => chat.memberControlFromTool("ask", actor as never, args) as Promise<Record<string, string>> };
  };
  return { context, computer: await device("desktop", context.desktopChat, context.desktopLink, taylor), machine: await device("machine", context.machineChat, context.machineLink, drew) };
}

test("a member asks with pictures whatever its CLI, and a question without one goes to its CLI's own tool", async (t) => {
  const { context, computer } = await stand(t);
  const question = { question: "Where?", options: OPTIONS };
  assert.match((await computer.ask({ questions: [{ question: "Where?", options: [{ label: "Bar" }, { label: "Menu" }] }] })).error!, /own question tool here[\s\S]*picture/);
  assert.match((await computer.ask({ questions: [{ ...question, options: [{ label: "Bar", picture: "../../outside.png" }] }] })).error!, /outside allowed roots/);
  assert.match((await computer.ask({ questions: [{ ...question, options: [{ label: "Bar", picture: 1 }] }] })).error!, /path of a PNG/);
  assert.match((await computer.ask({ questions: Array(5).fill(question) })).error!, /at most four/);
  await writeFile(path.join(computer.repo, "large.png"), Buffer.concat([PNG, Buffer.alloc(PHONE_ATTACHMENT_MAX_BYTES)]));
  assert.match((await computer.ask({ questions: [{ ...question, options: [{ label: "Bar", picture: "large.png" }] }] })).error!, /large\.png is 4\.0 MB[\s\S]*phone/);
  assert.deepEqual(await computer.kept(), [], "what was not asked leaves nothing behind");
  assert.equal((await computer.ask({ questions: [question] })).status, "asked");
  const card = ((await context.local()).metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find(({ toolName }) => toolName === APP_CHAT_ASK_USER_TOOL);
  const [picture, none] = [picturesOf(card)[0]!, picturesOf(card)[1]];
  assert.deepEqual([picture.filename, picture.width, none], ["bar.png", 1, undefined]);
  // It went up with its card: every device reads it from there.
  const onServer = async (): Promise<boolean> => (await context.hubStorage.hubOps().cardPictureHashes()).includes(picture.hubBlob!.blobHash);
  await until(onServer, Boolean);
  assert.equal((await new HubClient({ url: context.hubUrl, identity: async () => context.machineIdentity }).downloadBytes(picture.hubBlob!)).toString("base64"), PNG.toString("base64"));
});

test("the picture of a task's card, made on a machine, is read on the computer, and the main session is told of it", async (t) => {
  const { context, computer, machine } = await stand(t);
  const id = ok<{ id: string }>(await machine.tool(APP_TASKS_CREATE_TOOL, { title: "Window", type: "Feature", column: "In progress", assignee: "self" })).id;
  const block = (cards: unknown) => machine.tool(APP_TASKS_BLOCK_TOOL, { taskId: id, cards });
  assert.match(refused(await block([{ kind: "proposal", text: "Go?", options: [{ label: "Go", picture: "bar.png" }, { label: "No", declines: true }] }]), "invalid_request").message, /a button has no picture/);
  assert.match(refused(await block([{ kind: "question", text: "Where?", options: [{ label: "Bar", picture: "gone.png" }] }]), "invalid_request").message, /could not be inspected/);
  assert.deepEqual(await machine.kept(), []);
  ok(await block([{ kind: "question", text: "Where?", options: OPTIONS }]));
  const card = await context.asked("Where?");
  const [picture] = picturesOf(card);
  assert.deepEqual(await computer.kept(), []);
  const read = await context.desktopChat.readChatAttachment({ conversationId: CHAT_E, attachmentId: picture!.id });
  assert.equal(read.dataBase64, PNG.toString("base64"));
  assert.match((await context.told("main", 1))[0]!, new RegExp(`app_chat_read_attachment[\\s\\S]*"Bar" ${picture!.id}`));
  await context.answer(card, "Bar");
  assert.match((await context.told("drew", 1))[0]!, /Bar/);
  // A lost answer's retry takes the file in anew: the server knows it for the same request.
  const asked = (id: string, blobHash = picture!.hubBlob!.blobHash) => requestHash({ action: "block", cards: [{ text: "Where?", options: [{ label: "Bar", picture: { ...picture, id, hubBlob: { ...picture!.hubBlob, blobHash } } }] }] });
  assert.equal(asked("one"), asked("two"));
  assert.notEqual(asked("one"), asked("one", "other"));
  // Answered, it is still there to be opened.
  assert.equal((await context.desktopChat.readChatAttachment({ conversationId: CHAT_E, attachmentId: picture!.id })).attachment.id, picture!.id);
  assert.deepEqual(await context.hubStorage.hubOps().cardPictureHashes(), [picture!.hubBlob!.blobHash]);
});

test("the phone reads a card's picture of a chat it sees", async (t) => {
  const h = await phoneHub(t);
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [{ deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }] });
  const hubBlob = await new HubClient({ url: h.base, identity: async () => h.owner }).uploadBytes(PNG);
  const picture = { id: "picture-1", filename: "bar.png", mimeType: "image/png", sizeBytes: PNG.length, width: 1, height: 1, storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2027-01-01T00:00:00.000Z", hubBlob };
  const approval = { id: "card-1", requesterParticipantId: taylor.id, requesterHandle: "taylor", toolName: APP_CHAT_ASK_USER_TOOL, capability: "questions.ask", status: "pending", createdAt: picture.createdAt, updatedAt: picture.createdAt,
    request: { kind: "userQuestion", via: "app", userQuestion: { questions: [{ id: "q1", question: "Where?", options: [{ label: "Bar", picture }], multiSelect: false, allowsOther: true }] } } };
  for (const id of ["chat", "other"]) await h.call(h.owner, "POST", "/v3/ops", { ops: [createChat(id)] });
  await h.storage.sqlExecutor().runSql(h.storage.hubOps().cardSql({ cardId: "card-1", conversationId: "chat", cardKind: "permission", participantId: taylor.id, raisedBy: h.owner.originId, raisedAt: picture.createdAt, card: { approval }, state: "pending" }));
  const { client } = await pairPhone(h);
  const read = (conversationId: string, attachmentId = "picture-1") => client.getJson<{ dataBase64?: string; reason?: string }>("/v1/phone/attachment", { conversationId, attachmentId });
  assert.equal((await read("chat")).dataBase64, PNG.toString("base64"));
  assert.deepEqual([(await read("other")).reason, (await read("chat", "picture-2")).reason], ["unavailable", "unavailable"]);
});

test("what the User attaches to an answer reaches the member that asked, on the computer and on a machine, and stays with the card", async (t) => {
  const { context, computer, machine } = await stand(t);
  const applied = appliers(context.desktopStorage, context.desktopChat, context.desktopIdentity.originId, "desktop");
  context.desktopChat.setCardAppliers(async () => applied);
  const inputs = { imageAttachments: [{ filename: "shot.png", mimeType: "image/png", dataBase64: PNG.toString("base64") }], fileAttachments: [{ filename: "log.txt", dataBase64: Buffer.from("late").toString("base64") }] };
  const answer = (card: ChatAppToolApproval, given: object) => context.desktopChat.answerAppToolApprovalCard({ conversationId: CHAT_E, approvalId: card.id, approve: true, questionAnswers: { [chatUserQuestionSet(card.request)!.questions[0]!.id]: { selected: [], ...given, inputs } } });
  // As its next message: with the files themselves.
  await computer.ask({ questions: [{ question: "Where?", options: OPTIONS }] });
  const asked = ((await context.local()).metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find(({ toolName }) => toolName === APP_CHAT_ASK_USER_TOOL)!;
  await answer(asked, {});
  const brought = await until(async () => (await context.local()).messages.find(({ metadata }) => metadata?.hiddenFromTimeline && metadata.fileAttachments), Boolean);
  assert.match(brought!.content, /attached: shot\.png, log\.txt/);
  const [shot, log] = [brought!.metadata!.imageAttachments![0]!, brought!.metadata!.fileAttachments![0]!];
  const answered = ((await context.local()).metadata.pendingAppToolApprovals as ChatAppToolApproval[]).find(({ id }) => id === asked.id)!;
  assert.deepEqual(answerFiles(answered).map(({ id }) => id), [shot.id, log.id], "and the card keeps them");
  const pinned = await context.hubStorage.hubOps().cardPictureHashes();
  assert.ok([shot, log].every(({ hubBlob }) => pinned.includes(hubBlob!.blobHash)));
  // To a card that blocks a machine's task: its server tells the member, which reads them from there.
  const id = ok<{ id: string }>(await machine.tool(APP_TASKS_CREATE_TOOL, { title: "Window", type: "Feature", column: "In progress", assignee: "self" })).id;
  ok(await machine.tool(APP_TASKS_BLOCK_TOOL, { taskId: id, cards: [{ kind: "question", text: "Which one?", options: [{ label: "This" }, { label: "That" }] }] }));
  const card = await context.asked("Which one?");
  const before = (await computer.kept()).length;
  context.desktopChat.setMachineFileAttachmentsSupport(() => "supported", () => "outdated");
  await assert.rejects(answer(card, { other: "Like this" }), /older program that cannot take files with an answer/);
  assert.equal((await computer.kept()).length, before, "what did not go leaves nothing behind");
  context.desktopChat.setMachineFileAttachmentsSupport(() => "supported", () => "supported");
  await answer(card, { other: "Like this" });
  const told = await until(async () => (await context.local("machine")).messages.find(({ metadata }) => (metadata?.taskNotice as { cardId?: string } | undefined)?.cardId === card.id), Boolean);
  assert.match(told!.content, /"Like this" \(attached: shot\.png, log\.txt\)/);
  const read = await context.machineChat.readChatAttachment({ conversationId: CHAT_E, attachmentId: told!.metadata!.fileAttachments![0]!.id });
  assert.equal(Buffer.from(read.dataBase64, "base64").toString(), "late");
});

test("what the User attaches to a task and to a comment reaches its member on another device, and goes with the task", async (t) => {
  const { context, computer, machine } = await stand(t);
  context.machineChat.tasks.setAccess(() => context.machineLink);
  const send = <T>(request: Given<HubTasksRequest>): Promise<T> => context.desktopChat.taskFiles.sent<T>(request, (taken) => context.desktopLink.tasks(taken)).then(ok<T>);
  const shot = { imageAttachments: [{ filename: "shot.png", mimeType: "image/png", dataBase64: PNG.toString("base64") }] };
  const log = (words: string) => ({ fileAttachments: [{ filename: "log.txt", dataBase64: Buffer.from(words).toString("base64") }] });
  const { id, attached } = await send<TaskRecord>({ action: "create", requestId: "new", chat: CHAT_E, title: "Window", type: "Feature", column: "In progress", assignee: "drew", inputs: { ...shot, ...log("old") } });
  // Listed for the member, which opens each: they are in no message of its chat.
  const { files } = ok<{ files: Array<{ attachmentId: string; filename: string }> }>(await machine.tool(APP_TASKS_READ_TOOL, { taskId: id }));
  assert.deepEqual(files.map(({ filename }) => filename), ["shot.png", "log.txt"]);
  assert.match(JSON.stringify(await machine.read(files[1]!.attachmentId)), /"textContent":"old"/);
  assert.equal((await machine.read(files[0]!.attachmentId)).dataBase64, PNG.toString("base64"));
  await assert.rejects(machine.read("no-such-file"), /AttachmentReadDenied/);
  const ask = (fileId: string) => context.desktopLink.tasks({ action: "file", fileId, conversationId: CHAT_C, participantId: taylor.id });
  refused(await ask(files[0]!.attachmentId), "not_found");
  // A comment of files alone; sent again after a lost answer it is the same one.
  const comment = { action: "comment", taskId: id, requestId: "said", body: "", inputs: log("late") } as const;
  const { attached: said } = await send<TaskComment>(comment);
  const before = await computer.kept();
  assert.deepEqual((await send<TaskComment>(comment)).attached, said);
  assert.deepEqual(await computer.kept(), before, "what the second try took in is gone");
  const told = await until(async () => (await context.local("machine")).messages.find(({ metadata }) => metadata?.taskNotice?.kind === "comment"), Boolean);
  const [late] = told!.metadata!.fileAttachments!;
  assert.equal(Buffer.from((await context.machineChat.readChatAttachment({ conversationId: CHAT_E, attachmentId: late!.id })).dataBase64, "base64").toString(), "late");
  // The description changes its files without its words; only the User does.
  const changed = await send<TaskRecord>({ action: "update", requestId: "edit", taskId: id, detached: [attached!.fileAttachments![0]!.id], inputs: { ...shot, ...log("new") } });
  assert.deepEqual([changed.attached!.imageAttachments!.map((file) => file.id), changed.attached!.fileAttachments!.length], [attached!.imageAttachments!.map((file) => file.id), 1], "the same picture again is the one it has");
  assert.notEqual(changed.attached!.fileAttachments![0]!.id, attached!.fileAttachments![0]!.id);
  assert.match(changed.history.at(-1)!.text, /Files changed/);
  refused(await context.machineLink.tasks({ action: "update", requestId: "his", taskId: id, conversationId: CHAT_E, participantId: drew.id, detached: [] }), "access_denied");
  const named = [changed.attached!.imageAttachments![0]!, changed.attached!.fileAttachments![0]!, late!].map(({ hubBlob }) => hubBlob!.blobHash);
  assert.deepEqual((await context.tasks.fileHashes()).sort(), named.sort());
  await send({ action: "delete", taskId: id });
  assert.deepEqual(await context.tasks.fileHashes(), []);
  assert.deepEqual((await computer.kept()).filter((name) => named.length && name.startsWith(late!.id)), []);
});
