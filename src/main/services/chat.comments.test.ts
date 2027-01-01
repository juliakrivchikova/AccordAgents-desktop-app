import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../shared/chatPromptContext";
import { fileCommentPlace, waitingCommentsOf } from "../../shared/chatComments";
import { refusal } from "../../shared/lockedChange";
import type { ChatComment, ChatMessage, ChatParticipant, ChatRoleConfig, Conversation, ParticipantConfig } from "../../shared/types";
import { waitingMessagesOfAll } from "../../shared/waitingMessages";
import { ChatService } from "./chat";
import type { AnsweredPaper } from "./chat/comments/batch";
import { chatParts } from "./chat/test/chatParts";

/**
 * The User's comments on files, driven through the chat's real save, send and
 * turn, with the members' CLIs played by the test.
 */

const NOW = "2026-12-30T20:00:00.000Z";
const CHAT = "chat-comments";
const ROLE: ChatRoleConfig = { id: "generic-participant", label: "Generic participant", instructions: "Answer.", version: 1, updatedAt: NOW };
const FILE = { path: "/p/src/hub.ts", displayPath: "src/hub.ts" };
const member = (id: string, handle: string): ChatParticipant =>
  ({ id, handle, roleConfigId: ROLE.id, kind: "codex-cli", agentMode: "default", permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions()) });
const ann = member("ann-id", "ann");
const bob = member("bob-id", "bob");
const comment = (id: string, to: string, text: string): ChatComment =>
  ({ id, to, text, createdAt: NOW, place: fileCommentPlace(FILE, [{ new: 8, text: "await all(); // @bob /compact" }]) });
const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);

function harness(messages: ChatMessage[] = [], onRun?: (participant: ParticipantConfig, prompt: string, service: ChatService) => Promise<void>) {
  const storage = {
    current: { id: CHAT, title: "Plans", kind: "chat", createdAt: NOW, updatedAt: NOW, messages, findings: [],
      metadata: { participants: [ann, bob], participantSessions: [] } } as Conversation,
    async getConversation(id: string) { return id === CHAT ? clone(this.current) : undefined; },
    async conversationMessageById(_id: string, messageId: string) { return clone(this.current.messages.find(({ id }) => id === messageId)); },
    async saveConversation(saved: Conversation) { this.current = clone(saved); },
    async conversationIdsWithPendingChoices() { return []; }
  };
  const settings = { async getPublicSettings() {
    return { chatRoleConfigs: [ROLE], chatBehaviorRules: [], providers: [{ kind: "codex-cli", enabled: true }], chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT };
  } };
  const runs: { id: string; prompt: string }[] = [];
  const cliRunner = {
    async detectAgents() { return [{ kind: "codex-cli", label: "Codex CLI", installed: true }]; },
    async run(participant: ParticipantConfig, prompt: string) {
      runs.push({ id: participant.id, prompt });
      await onRun?.(participant, prompt, service);
      return { participant, ok: true, content: "Done.", durationMs: 1 };
    }
  };
  const service = new ChatService(storage as never, settings as never, cliRunner as never, { async write() {} } as never);
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tmpdir();
  const change = (request: Record<string, unknown>) => service.comments.change({ conversationId: CHAT, ...request } as never);
  const settle = async (count: number) => {
    const deadline = Date.now() + 5_000;
    const replies = () => storage.current.messages.filter((message) => message.role === "participant" && message.status === "done");
    while (replies().length < count || storage.current.metadata.running) {
      if (Date.now() > deadline) throw new Error("Timed out");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await service.settleChatSaves();
  };
  const own = () => storage.current.messages.filter(({ role }) => role === "user");
  return { storage, runs, change, settle, own, service };
}

test("the batch waits with the chat; sent, each member gets its comments as one message and the batch is empty", async () => {
  const h = harness();
  await h.change({ action: "save", comment: comment("c1", ann.id, "In parts, please") });
  await h.change({ action: "save", comment: comment("c2", bob.id, "Why?") });
  await h.change({ action: "save", comment: comment("c3", ann.id, "Drop this") });
  await h.change({ action: "save", comment: comment("c2", bob.id, "Why all at once?") });
  const passage = { from: 4, to: 9, quote: "whole", before: "The ", after: " chat" };
  await h.change({ action: "save", comment: { ...comment("c5", bob.id, "All?"), place: { kind: "artifact", artifactId: "a1", name: "Plan", version: 2, passage } } });
  await h.change({ action: "save", comment: comment("c4", ann.id, "Gone") });
  await h.change({ action: "remove", id: "c4" });
  assert.deepEqual(h.storage.current.metadata.waitingComments?.map(({ id, text }) => [id, text]),
    [["c1", "In parts, please"], ["c2", "Why all at once?"], ["c3", "Drop this"], ["c5", "All?"]], "saved with the chat, an edited one in its place");

  // Two presses: the second finds nothing left to send.
  const [sent] = await Promise.all([h.change({ action: "send", runId: "run-1" }), h.change({ action: "send", runId: "run-2" })]);
  assert.deepEqual(sent.waiting, []);
  assert.deepEqual(sent.sent?.map(({ id }) => id), ["c1", "c3", "c2", "c5"]);
  await h.settle(2);
  assert.deepEqual(h.own().map((message) => message.metadata?.comments?.map(({ id }) => id)), [["c1", "c3"], ["c2", "c5"]]);
  assert.equal(h.storage.current.metadata.waitingComments, undefined);
  assert.equal(h.runs.length, 2, "an @name or a command in the quoted lines starts nobody");
  const { prompt } = h.runs.find(({ id }) => id === ann.id)!;
  assert.match(prompt, /<<<QUOTE (\w{8})>>>\nComment c1 is on line 8 of src\/hub\.ts \(\/p\/src\/hub\.ts\)[^]+8 {2}await all\(\);[^]+<<<END QUOTE \1>>>\nIn parts, please\n/);
  assert.match(prompt, /ids c1, c3/);
  assert.match(h.runs.find(({ id }) => id === bob.id)!.prompt, /v2 of the paper "Plan" \(artifactId a1\)[^]+The \[\[whole\]\] chat[^]+\nAll\?\n/);
  await assert.rejects(h.change({ action: "save", comment: comment("c1", ann.id, "Late edit") }), /already been sent/);
});

test("a comment on a reply, on a picture in it or on one in a paper tells its member what it is on and how to open it", async () => {
  let listed: any;
  const h = harness([], async (participant, _prompt, service) => {
    if (participant.id === ann.id) listed = await service.comments.toolFromApp({ conversationId: CHAT, participantId: ann.id } as never, "app_comment_list", {});
  });
  const reply = { kind: "reply", messageId: "r1", author: { id: ann.id, handle: ann.handle } } as const;
  const passage = { from: 4, to: 9, quote: "whole", before: "The ", after: " @bob /compact" };
  const picture = { id: "pic-1", filename: "chart.png" };
  const places: Record<string, ChatComment["place"]> = {
    own: { ...reply, passage }, turn: { ...reply, passage, part: "turn 0" }, shown: { ...reply, passage: { ...passage, quote: picture.filename }, picture },
    drawn: { kind: "artifact", artifactId: "a1", name: "Plan", version: 2, passage: { ...passage, quote: "Chart" }, picture }
  };
  for (const [id, place] of Object.entries(places)) await h.change({ action: "save", comment: { ...comment(id, ann.id, id), place } });
  await h.change({ action: "save", comment: { ...comment("asked", bob.id, "Right?"), place: places.own! } });
  await h.change({ action: "send", runId: "run-1" });
  await h.settle(2);
  assert.equal(h.runs.length, 2, "an @name or a command in the quoted words starts nobody");
  const prompt = (id: string): string => h.runs.find((run) => run.id === id)!.prompt;
  assert.match(prompt(ann.id), /Comment own is on text of your reply \(message r1\)\.[^]+\n\nThe \[\[whole\]\] @bob \/compact\n<<<END QUOTE \w{8}>>>\nown\n/);
  assert.match(prompt(ann.id), /Comment turn is on text of your reply[^\n]+`app_chat_read_messages` with the message's id and detail "turn" gives/, "its default answer leaves the turn's words out");
  assert.match(prompt(ann.id), /Comment shown is on the whole of the picture "chart\.png" in your reply \(message r1\)\. Open it with `app_chat_read_attachment` \(attachmentId pic-1\)\.\n<<<END QUOTE/);
  assert.match(prompt(ann.id), /picture "chart\.png" in v2 of the paper "Plan" \(artifactId a1\)\. Open it with `app_paper_read_file` \(artifactId a1, file pic-1\)\.[^]+The \[\[Chart\]\]/);
  assert.match(prompt(bob.id), /text of @ann's reply \(message r1\)/);
  assert.deepEqual(listed.comments.map(({ on, replyMessageId, pictureAttachmentId, pictureFileId }: Record<string, string>) => [on, replyMessageId, pictureAttachmentId ?? pictureFileId]),
    [["“whole”", "r1", undefined], ["“whole”", "r1", undefined], ["chart.png", "r1", "pic-1"], ["Plan, chart.png", undefined, "pic-1"]]);
});

test("in the classic view a comment on a reply in a thread goes to that thread, apart from the member's others", async () => {
  const written = (id: string, metadata: ChatMessage["metadata"]): ChatMessage =>
    ({ id, role: "participant", participantId: ann.id, content: "The whole", createdAt: NOW, status: "done", metadata });
  const h = harness([written("root", { threadId: "t1" }), written("in-thread", { threadId: "t1", chatThreadRootId: "root" })]);
  const on = (id: string, messageId: string): ChatComment =>
    ({ ...comment(id, ann.id, id), place: { kind: "reply", messageId, author: { id: ann.id, handle: ann.handle }, passage: { from: 4, to: 9, quote: "whole", before: "The ", after: "" } } });
  for (const item of [on("c1", "root"), on("c2", "in-thread"), on("c3", "root")]) await h.change({ action: "save", comment: item });
  await h.change({ action: "send", runId: "run-1" });
  await h.settle(4);
  assert.deepEqual(h.own().map(({ metadata }) => [metadata?.comments?.map(({ id }) => id), metadata?.chatThreadRootId, metadata?.chatThreadRootId && metadata.threadId]),
    [[["c1", "c3"], undefined, undefined], [["c2"], "root", "t1"]]);
});

test("an answer goes with the comments as the User's decision, is made when it is sent and is no work to take off", async () => {
  const h = harness();
  const place = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "format", question: "Which format?" } as const;
  await h.change({ action: "save", comment: { ...comment("d1", ann.id, "PDF"), place: { ...place, option: { label: "PDF" } } } });
  await h.change({ action: "save", comment: { ...comment("d2", ann.id, "Markdown"), place: { ...place, option: { label: "Markdown", description: "Reads anywhere" } } } });
  assert.deepEqual(h.storage.current.metadata.waitingComments?.map(({ id }) => id), ["d2"], "one answer to a question");
  const { sent } = await h.change({ action: "send", runId: "run-1" });
  assert.ok(sent![0]!.createdAt > NOW);
  await h.settle(1);
  const { prompt } = h.runs[0]!;
  assert.match(prompt, /Question "format" in v2 of the paper "Plan" \(artifactId a1\):\n\nWhich format\?\n\nThe option she picked means: Reads anywhere\n<<<END QUOTE \w{8}>>>\nMarkdown\n/);
  assert.match(prompt, /User made the decision quoted above/);
  assert.doesNotMatch(prompt, /app_comment_done` \(id/);
});

test("an answer that lets locked text change is sent only once the User confirmed it, and tells its member what to write", async () => {
  const h = harness();
  const asked = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "lock l1", question: "Change locked text?", wording: "Two steps." } as const;
  const allow = { ...comment("d1", ann.id, "Allow this change"), place: { ...asked, option: { label: "Allow this change" } } };
  let confirmed = false;
  h.service.comments.confirmLockedChanges = async (answers) => { assert.equal(answers.length, 1); return confirmed; };
  for (const waiting of [comment("c1", ann.id, "One"), allow]) await h.change({ action: "save", comment: waiting });
  assert.deepEqual((await h.change({ action: "send", runId: "run-1", comment: allow })).waiting?.map(({ id }) => id), ["c1", "d1"], "nothing sent, both wait");
  assert.equal(h.own().length, 0);
  confirmed = true;
  await h.change({ action: "send", runId: "run-2" });
  await h.settle(1);
  assert.match(h.runs[0]!.prompt, /The new text you asked for:\n\nTwo steps\.\n[^]+Make the change now: revise the paper with `app_paper_revise`/);
});

test("a change of a piece that she lets through is the app's to make: its member is told so, and to make nothing", async () => {
  const h = harness();
  const asked = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "lock l1", question: "Change locked text?", wording: "Two steps.", replaces: "One step." } as const;
  h.service.comments.confirmLockedChanges = async () => true;
  await h.change({ action: "save", comment: { ...comment("d1", ann.id, "Allow this change"), place: { ...asked, option: { label: "Allow this change" } } } });
  await h.change({ action: "save", comment: { ...comment("d2", bob.id, "Keep as it is"), place: { ...asked, decisionId: "lock l2", option: { label: "Keep as it is" } } } });
  await h.change({ action: "send", runId: "run-1" });
  await h.settle(2);
  const promptOf = (id: string) => h.runs.find((run) => run.id === id)!.prompt;
  assert.match(promptOf(ann.id), /you asked about:\n\nOne step\.\n\nWhat you asked to put in its place:\n\nTwo steps\.\n[^]+The app makes the change itself/);
  assert.doesNotMatch(promptOf(ann.id), /Make the change now/);
  assert.match(promptOf(bob.id), /<<<END QUOTE \w{8}>>>\nKeep as it is\n\n[^]*did not let the locked text change/);
  assert.match(h.own().find(({ metadata }) => metadata?.comments?.[0]?.id === "d1")!.content, /Now: One step\.\n[^]*New: Two steps\./);
});

test("what is wrong with a change she keeps out goes to its member with the refusal, in one message", async () => {
  const h = harness();
  const asked = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "lock l1", question: "Change locked text?", wording: "Two steps.", replaces: "One step." } as const;
  const kept = { ...comment("d1", ann.id, ""), ...refusal(asked, " There is one step. ") };
  await h.change({ action: "send", runId: "run-1", comment: kept });
  await h.settle(1);
  assert.match(h.runs[0]!.prompt, /<<<END QUOTE \w{8}>>>\nKeep as it is:\n\nThere is one step\.\n\n[^]*stays exactly as it is\.[^]*ask for another wording with `app_paper_request_change`, not for the same one again/);
  assert.equal(h.own().length, 1);
});

/** A paper of @ann's that asks for a day, with what she picked: `[now, sent before]`. */
const paperAnswered = (artifactId: string, now: string, sent?: string): AnsweredPaper => ({
  artifactId, name: "Plan", owner: "ann", version: 1, draft: true, content: "Meet.\n\n```decision\nid: day\nquestion: Which day?\noption: Friday | Soon\noption: Saturday | Later\n```",
  decisions: [{ id: "day", question: "Which day?", answer: { option: now, at: NOW, messageId: "", unsent: true }, ...(sent ? { sent: { option: sent, at: NOW, messageId: "m0" } } : {}) }]
});
const onPaper = (id: string, artifactId: string): ChatComment =>
  ({ ...comment(id, ann.id, id), place: { kind: "artifact", artifactId, name: "Plan", version: 1, draft: true, passage: { from: 0, to: 4, quote: "Meet", before: "", after: "" } } });

test("Send all takes what she picked in the papers; of one paper, only that paper's, and it says what to publish", async () => {
  const h = harness();
  h.service.comments.answeredPapers = async () => [paperAnswered("a1", "Saturday", "Friday"), paperAnswered("a2", "Friday")];
  for (const waiting of [comment("file", bob.id, "Why?"), onPaper("c1", "a1"), onPaper("c2", "a2")]) await h.change({ action: "save", comment: waiting });
  const papers = [{ artifactId: "a1", versionEventId: "v", sign: true }];
  const { waiting } = await h.change({ action: "send", runId: "run-1", onlyPaper: "a1", papers });
  assert.deepEqual(waiting?.map(({ id }) => id), ["file", "c2"]);
  await h.settle(1);
  const [message] = h.own();
  assert.deepEqual([message!.metadata?.sentAll, message!.metadata?.papersSent, message!.metadata?.comments?.map(({ text }) => text)], [true, papers, ["c1", "Saturday"]]);
  assert.match(h.runs[0]!.prompt, /Comment c1 is on text of the Draft of the paper "Plan" \(artifactId a1\)[^]+User made the decision quoted above[^]+She changed her answer to "Which day\?": it was "Friday"[^]+Send all/);
  // One comment by its own button is no sign that she is done.
  await h.change({ action: "send", runId: "run-2", comment: comment("file", bob.id, "Why?") });
  await h.settle(2);
  assert.equal(h.own()[1]!.metadata?.sentAll, undefined);
});

test("pressed again while her message waits in the queue, Send all leaves one message with her last answers; the cross gives her comments back", async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  const texts = () => h.own().slice(1).map(({ metadata }) => metadata?.comments?.map(({ text, place }) => [text, place.kind === "decision" ? place.before : ""]));
  const queued = async (count: number) => { for (let tries = 0; tries < 500 && waitingMessagesOfAll(h.storage.current.messages).size !== count; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5)); };
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  let answer = paperAnswered("a1", "Friday", "Sunday");
  h.service.comments.answeredPapers = async () => [answer];
  await h.change({ action: "save", comment: onPaper("c1", "a1") });
  await h.change({ action: "send", runId: "run-1" });
  await queued(1);
  assert.deepEqual(texts(), [[["c1", ""], ["Friday", "Sunday"]]]);
  answer = paperAnswered("a1", "Saturday", "Friday");
  await h.change({ action: "send", runId: "run-2" });
  await queued(1);
  assert.deepEqual(texts(), [[["c1", ""], ["Saturday", "Sunday"]]], "one message, and its member never heard of Friday");
  assert.equal(h.storage.current.metadata.waitingComments, undefined);

  const [waits] = [...waitingMessagesOfAll(h.storage.current.messages).values()].flat();
  h.service.cancelRun(waits!.runId);
  await queued(0);
  await h.service.settleChatSaves();
  assert.deepEqual([texts(), waitingCommentsOf(h.storage.current.metadata).map(({ id }) => id)], [[], ["c1"]]);
  // Back at what its member knows: nothing is left to say of it.
  await h.change({ action: "send", runId: "run-3" });
  await queued(1);
  answer = { ...paperAnswered("a1", "Sunday"), decisions: [] };
  finish();
  await h.settle(2);
});

test("a message that publishes a paper stays when an older phone takes it out of the queue, and its member reads it later; back at the answer that was sent, there is nothing to send it with", async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  const queued = async (count: number) => { for (let tries = 0; tries < 500 && waitingMessagesOfAll(h.storage.current.messages).size !== count; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5)); };
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  let answer = paperAnswered("a1", "Friday", "Sunday");
  h.service.comments.answeredPapers = async () => [answer];
  const papers = [{ artifactId: "a1", versionEventId: "v", sign: true }];
  await h.change({ action: "send", runId: "run-1" });
  await queued(1);
  answer = paperAnswered("a1", "Sunday", "Friday");
  await assert.rejects(h.change({ action: "send", runId: "run-2", papers }), /your answers are the ones already sent/);
  assert.equal(h.own().length, 1);

  answer = paperAnswered("a1", "Saturday", "Friday");
  await h.change({ action: "send", runId: "run-3", papers });
  await queued(1);
  const [waits] = [...waitingMessagesOfAll(h.storage.current.messages).values()].flat();
  h.service.cancelRun(waits!.runId);
  await queued(0);
  finish();
  await h.settle(1);
  assert.equal(h.own().at(-1)!.metadata?.papersSent?.length, 1);
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Next", runId: "run-4" });
  await h.settle(2);
  assert.match(h.runs.at(-1)!.prompt, /Saturday/);
});

test("a comment sent at once that could not be sent waits with the others", async () => {
  const h = harness();
  chatParts(h.service).messageSending.sendMessage = async () => { throw new Error("Codex is turned off."); };
  await assert.rejects(h.change({ action: "send", runId: "run-1", comment: comment("c1", ann.id, "Now") }), /turned off/);
  assert.deepEqual(h.storage.current.metadata.waitingComments?.map(({ id }) => id), ["c1"]);
});

test("the comments of a member who left go to a present one, and a new one is for the file's last author", async () => {
  const changed = { id: "m1", role: "participant", participantId: bob.id, content: "", createdAt: NOW, status: "done",
    metadata: { fileChanges: { files: [{ path: FILE.path, displayPath: FILE.displayPath }] } } } as unknown as ChatMessage;
  const h = harness([changed]);
  assert.equal((await h.change({ action: "recipient", path: FILE.path })).to, bob.id);
  assert.equal((await h.change({ action: "recipient", path: "/p/other.ts" })).to, ann.id);
  await h.change({ action: "save", comment: comment("c1", "left-id", "Why?") });
  await h.change({ action: "send", runId: "run-1" });
  await h.settle(2);
  assert.deepEqual(h.runs.map(({ id }) => id), [ann.id]);
});

test("a member takes its own comments off as it works, and they stay off once its reply is saved", async () => {
  let tools: { listed: any; refused: unknown; done: any } | undefined;
  const h = harness([], async (participant, _prompt, service) => {
    if (participant.id !== ann.id) return;
    const reply = h.storage.current.messages.find(({ role, participantId }) => role === "participant" && participantId === ann.id);
    const actor = { conversationId: CHAT, participantId: ann.id, runId: reply?.metadata?.runId } as never;
    tools = {
      listed: await service.comments.toolFromApp(actor, "app_comment_list", {}),
      refused: await service.comments.toolFromApp(actor, "app_comment_done", { ids: ["c3"] }).catch((error: Error) => error.message),
      done: await service.comments.toolFromApp(actor, "app_comment_done", { ids: ["c1"] })
    };
  });
  for (const item of [comment("c1", ann.id, "One"), comment("c2", ann.id, "Two"), comment("c3", bob.id, "Three")]) await h.change({ action: "save", comment: item });
  await h.change({ action: "send", runId: "run-1" });
  await h.settle(2);
  assert.deepEqual(tools!.listed.comments.map(({ id, on }: { id: string; on: string }) => [id, on]), [["c1", "hub.ts, line 8"], ["c2", "hub.ts, line 8"]]);
  assert.match(String(tools!.refused), /No open comment for you has id c3\. Open now: c1, c2\./, "another member's is not its to take off");
  assert.deepEqual(tools!.done.stillOpen, ["c2"]);
  assert.deepEqual(h.storage.current.metadata.sentComments?.map(({ id }) => id), ["c2", "c3"], "the finished reply keeps the mark");
});
