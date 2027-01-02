import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../shared/chatPromptContext";
import { fileCommentPlace, ON_FILES, waitingCommentsOf } from "../../shared/chatComments";
import { refusal } from "../../shared/lockedChange";
import type { ChatComment, ChatMessage, ChatMessageMetadata, ChatParticipant, ChatRoleConfig, Conversation, ParticipantConfig, SendChatMessageRequest } from "../../shared/types";
import { waitingMessagesOfAll } from "../../shared/waitingMessages";
import { ChatService } from "./chat";
import type { AnsweredPaper } from "./chat/comments/batch";
import type { PapersFirst } from "./chat/server/paperOutcomes";
import { chatParts } from "./chat/test/chatParts";
import type { CliAgentTurnImages } from "./cliAgents";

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
    async conversationIdsWithPendingChoices() { return []; },
    async attachmentMetadataById() { return undefined; }
  };
  const settings = { async getPublicSettings() {
    return { chatRoleConfigs: [ROLE], chatBehaviorRules: [], providers: [{ kind: "codex-cli", enabled: true }], chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT };
  } };
  const runs: { id: string; prompt: string; images?: string[] }[] = [];
  const cliRunner = {
    async detectAgents() { return [{ kind: "codex-cli", label: "Codex CLI", installed: true }]; },
    async run(participant: ParticipantConfig, prompt: string, ...rest: unknown[]) {
      const { images } = rest.at(-1) as { images?: CliAgentTurnImages };
      runs.push({ id: participant.id, prompt, ...(images ? { images: images.items.map(({ mimeType }) => mimeType) } : {}) });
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

const inQueue = async ({ storage }: ReturnType<typeof harness>, count: number) => {
  for (let tries = 0; tries < 500 && waitingMessagesOfAll(storage.current.messages).size !== count; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};
const png = (filename: string) => ({ filename, mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=" });
const many = (count: number) => Array.from({ length: count }, (_, index) => png(`${index}.png`));
/** The chat's pictures in a folder of the test's own; waits until `count` of them are there. */
async function picturesOnDisk(t: TestContext, { service }: ReturnType<typeof harness>): Promise<(count: number) => Promise<string[]>> {
  const disk = await mkdtemp(path.join(tmpdir(), "comment-pictures-"));
  t.after(() => rm(disk, { recursive: true, force: true }));
  (chatParts(service).attachments as unknown as { attachmentPath: (chat: string, key: string) => string }).attachmentPath = (_chat, key) => path.join(disk, key);
  return async (count) => {
    for (let tries = 0; tries < 200; tries += 1) {
      const names = (await readdir(path.join(disk, "attachments"))).filter((name) => name.endsWith(".png"));
      if (names.length === count) return names;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`Not ${count} pictures`);
  };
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

  // Two presses: the second finds nothing left to send. What is on a paper waits for the button of that paper.
  const [sent] = await Promise.all([h.change({ action: "send", runId: "run-1", batch: ON_FILES }), h.change({ action: "send", runId: "run-2", batch: ON_FILES })]);
  assert.deepEqual(sent.waiting?.map(({ id }) => id), ["c5"]);
  assert.deepEqual(sent.sent?.map(({ id }) => id), ["c1", "c3", "c2"]);
  await h.settle(2);
  assert.deepEqual((await h.change({ action: "send", runId: "run-3", batch: "a1" })).waiting, []);
  await h.settle(3);
  assert.deepEqual(h.own().map((message) => message.metadata?.comments?.map(({ id }) => id)), [["c1", "c3"], ["c2"], ["c5"]]);
  assert.equal(h.storage.current.metadata.waitingComments, undefined);
  assert.equal(h.runs.length, 3, "an @name or a command in the quoted lines starts nobody");
  const { prompt } = h.runs.find(({ id }) => id === ann.id)!;
  assert.match(prompt, /<<<QUOTE (\w{8})>>>\nComment c1 is on line 8 of src\/hub\.ts \(\/p\/src\/hub\.ts\)[^]+8 {2}await all\(\);[^]+<<<END QUOTE \1>>>\nIn parts, please\n/);
  assert.match(prompt, /ids c1, c3/);
  assert.match(prompt, /all she had on files and replies at once \(Send all\)/);
  assert.match(h.runs.at(-1)!.prompt, /v2 of the paper "Plan" \(artifactId a1\)[^]+The \[\[whole\]\] chat[^]+\nAll\?\n[^]+all she had on this paper at once \(Send all\)/);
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
  for (const [batch, runs] of [[ON_FILES, 2], ["a1", 3]] as const) {
    await h.change({ action: "send", runId: `run-${batch}`, batch });
    await h.settle(runs);
  }
  assert.equal(h.runs.length, 3, "an @name or a command in the quoted words starts nobody");
  const prompt = (id: string): string => h.runs.filter((run) => run.id === id).map((run) => run.prompt).join("\n");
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
  await h.change({ action: "send", runId: "run-1", batch: ON_FILES });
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
  const { sent } = await h.change({ action: "send", runId: "run-1", batch: "a1" });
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
  const kept = await h.change({ action: "send", runId: "run-1", comment: allow });
  assert.deepEqual([kept.declined, kept.waiting?.map(({ id }) => id)], [true, ["c1", "d1"]], "nothing sent, both wait");
  assert.equal(h.own().length, 0);
  confirmed = true;
  await h.change({ action: "send", runId: "run-2", batch: "a1" });
  await h.settle(1);
  assert.match(h.runs[0]!.prompt, /The new text you asked for:\n\nTwo steps\.\n[^]+Make the change now: revise the paper with `app_paper_revise`/);
});

test("a change of a piece that she lets through is the app's to make: its member is told so, and to make nothing", async () => {
  const h = harness();
  const asked = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "lock l1", question: "Change locked text?", wording: "Two steps.", replaces: "One step." } as const;
  h.service.comments.confirmLockedChanges = async () => true;
  await h.change({ action: "save", comment: { ...comment("d1", ann.id, "Allow this change"), place: { ...asked, option: { label: "Allow this change" } } } });
  await h.change({ action: "save", comment: { ...comment("d2", bob.id, "Keep as it is"), place: { ...asked, decisionId: "lock l2", option: { label: "Keep as it is" } } } });
  await h.change({ action: "send", runId: "run-1", batch: "a1" });
  await h.settle(2);
  const promptOf = (id: string) => h.runs.find((run) => run.id === id)!.prompt;
  assert.match(promptOf(ann.id), /you asked about:\n\nOne step\.\n\nWhat you asked to put in its place:\n\nTwo steps\.\n[^]+The app makes the change itself/);
  assert.doesNotMatch(promptOf(ann.id), /Make the change now/);
  assert.match(promptOf(bob.id), /<<<END QUOTE \w{8}>>>\nDecline\n\n[^]*did not let the locked text change[^]*leave the text and do not ask for the same change again/);
  assert.doesNotMatch(promptOf(bob.id), /an answer of her own/);
  assert.match(h.own().find(({ metadata }) => metadata?.comments?.[0]?.id === "d1")!.content, /Now: One step\.\n[^]*New: Two steps\./);
});

test("her own answer to a request goes to the member in her words: it is to do it that way, and to ask for that wording", async () => {
  const h = harness();
  const asked = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "lock l1", question: "Change locked text?", wording: "Two steps.", replaces: "One step." } as const;
  const kept = { ...comment("d1", ann.id, ""), ...refusal(asked, " There is one step. ") };
  await h.change({ action: "send", runId: "run-1", comment: kept });
  await h.settle(1);
  assert.match(h.runs[0]!.prompt, /<<<END QUOTE \w{8}>>>\nThere is one step\.\n\n[^]*stays exactly as it is\. Where she wrote an answer of her own, do it the way she writes: ask for that wording with `app_paper_request_change`[^]*publish it with `app_paper_publish`/);
  assert.doesNotMatch(h.runs[0]!.prompt, /do not ask for the same change again/);
  assert.equal(h.own().length, 1);
});

// With a server the papers they change come on her screen first: the queue has them all the same.
for (const isLinked of [false, true]) test(`answers sent one by one while their member is busy wake it once, with the last one to each question; a comment in the queue stays by itself${isLinked ? ", with a server too" : ""}`, async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  let fingers = 0;
  h.service.comments.confirmLockedChanges = async (answers) => { fingers += answers.filter(({ option }) => option?.label === "Allow this change").length; return true; };
  const asked = { kind: "decision", artifactId: "a1", name: "Plan", version: 2, question: "Change locked text?", wording: "Two steps.", replaces: "One step." } as const;
  const answer = (id: string, label: string): ChatComment => ({ ...comment(id, ann.id, label), place: { ...asked, decisionId: `lock ${id}`, option: { label } } });
  if (isLinked) {
    const { papersFirst } = chatParts(h.service).participantBatch as unknown as { papersFirst: PapersFirst };
    const wait = papersFirst.wait.bind(papersFirst), link = { messageAccepted: () => new Promise<never>(() => {}) };
    papersFirst.wait = (id, message, _link, signal, queues) => wait(id, message, link, signal, queues);
  }
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  await h.change({ action: "send", runId: "run-c", comment: comment("c1", ann.id, "Why?") });
  await inQueue(h, 1);
  const day = (id: string, label: string, before?: string): ChatComment => ({ ...comment(id, ann.id, label), place: { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: "day", question: "Which day?", option: { label }, ...(before ? { before } : {}) } });
  for (const [index, one] of [answer("d1", "Allow this change"), day("q1", "Friday"), answer("d2", "Keep as it is"), day("q2", "Saturday", "Friday"), answer("d3", "Allow this change")].entries()) {
    await h.change({ action: "send", runId: `run-${index + 1}`, comment: one });
    await inQueue(h, 2);
  }
  assert.deepEqual(h.own().slice(1).map(({ metadata }) => metadata?.comments?.map(({ id }) => id)), [["c1"], ["d1", "q2", "d2", "d3"]]);
  assert.equal(fingers, 2, "once for each change, and for none a second time");
  finish();
  await h.settle(3);
  const [told, ...others] = h.runs.filter(({ prompt }) => prompt.includes("Two steps."));
  assert.equal(others.length, 0);
  assert.match(told!.prompt, /\nSaturday\n[^]*User sent this by itself, so more may follow/);
  assert.doesNotMatch(told!.prompt, /Friday|She changed her answer/, "it never read the first one");
});

for (const isBusy of [true, false]) test(`answers sent at one go reach ${isBusy ? "a busy member" : "an idle member, which starts on the first one,"} in one message, however long each takes to its place in the queue`, async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async () => busy);
  // As its server's word on the message and the turn: what stands between a press and the place in the queue.
  chatParts(h.service).messageSending.skillRunBlockForParticipant = async () => { await new Promise((resolve) => setTimeout(resolve, 60)); return undefined; };
  if (isBusy) {
    await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
    while (h.runs.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const about = (id: string): ChatComment => ({ ...comment(id, ann.id, "Yes"), place: { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: id, question: `${id}?`, option: { label: "Yes" } } });
  await Promise.all(["q1", "q2", "q3"].map((id, index) => h.change({ action: "send", runId: `run-${index + 1}`, comment: about(id) })));
  await inQueue(h, 1);
  assert.deepEqual(h.own().map(({ metadata }) => metadata?.comments?.map(({ id }) => id)), isBusy ? [undefined, ["q1", "q2", "q3"]] : [["q1"], ["q2", "q3"]]);
  finish();
  await h.settle(2);
  assert.equal(h.runs.length, 2);
});

test("an answer she gave anew is not said again in its old words: not by the next Send all, nor by the next answer sent alone", async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  const about = (question: string, answer: string): ChatComment => ({ ...comment(`${question} ${answer}`, ann.id, answer), place: { kind: "decision", artifactId: "a1", name: "Plan", version: 2, decisionId: question, question, option: { label: answer } } });
  let runs = 0;
  const alone = async (one: ChatComment, queued: number) => { await h.change({ action: "send", runId: `run-${runs += 1}`, comment: one }); await inQueue(h, queued); };
  const all = async (one: ChatComment, queued: number) => { await h.change({ action: "save", comment: one }); await h.change({ action: "send", runId: `run-${runs += 1}`, batch: "a1" }); await inQueue(h, queued); };
  const said = () => h.own().slice(1).map(({ metadata }) => metadata?.comments?.map(({ id }) => id));
  await all(about("day", "Friday"), 1);
  await alone(about("day", "Saturday"), 2);
  await all(onPaper("c1", "a1"), 2);
  assert.deepEqual(said(), [["day Saturday"], ["c1"]]);
  await all(about("day", "Sunday"), 2);
  await alone(about("place", "Office"), 3);
  assert.deepEqual(said(), [["day Saturday"], ["c1", "day Sunday"], ["place Office"]], "the older one is read before the newer");
  finish();
  await h.settle(4);
});

test("a request is answered once: with Send all, or with the Send of its card, and not with the other after it", async () => {
  const h = harness();
  const lock = { id: "l", setAt: NOW, passage: { from: 0, to: 4, quote: "Meet", before: "", after: "" }, asks: [{ id: "r", by: "ann", at: NOW, from: "Meet", to: "Talk", passage: { from: 0, to: 4, quote: "Meet", before: "", after: "" } }] };
  const paper = (artifactId: string): AnsweredPaper => ({ artifactId, name: "Plan", owner: "ann", version: 1, draft: true, content: "Meet.", locks: [lock],
    decisions: [{ id: "lock r", question: "Change locked text?", answer: { option: "Keep as it is", at: "2030-01-01T00:00:00.000Z", messageId: "", unsent: true } }] });
  h.service.comments.answeredPapers = async () => [paper("a1"), paper("a2")];
  const onCard = (id: string, artifactId: string): ChatComment => ({ ...comment(id, ann.id, "Keep as it is"),
    place: { kind: "decision", artifactId, name: "Plan", version: 1, draft: true, decisionId: "lock r", question: "Change locked text?", option: { label: "Keep as it is" }, wording: "Talk", replaces: "Meet" } });
  await h.change({ action: "send", runId: "run-1", batch: "a1" });
  await h.settle(1);
  await h.change({ action: "send", runId: "run-2", comment: onCard("d1", "a1") });
  await h.change({ action: "send", runId: "run-3", comment: onCard("d2", "a2") });
  await h.settle(2);
  await h.change({ action: "send", runId: "run-4", comment: onCard("d3", "a2") });
  assert.deepEqual(h.own().map(({ metadata }) => [metadata?.sentAll, metadata?.comments?.map(({ place, pickedAt }) => ["artifactId" in place && place.artifactId, pickedAt])]),
    [[true, [["a1", "2030-01-01T00:00:00.000Z"]]], [undefined, [["a2", "2030-01-01T00:00:00.000Z"]]]], "by the paper's clock, which this computer's may be behind");
});

/** A paper of @ann's that asks for a day, with what she picked: `[now, sent before]`. */
const paperAnswered = (artifactId: string, now: string, sent?: string): AnsweredPaper => ({
  artifactId, name: "Plan", owner: "ann", version: 1, draft: true, content: "Meet.\n\n```decision\nid: day\nquestion: Which day?\noption: Friday | Soon\noption: Saturday | Later\n```",
  decisions: [{ id: "day", question: "Which day?", answer: { option: now, at: NOW, messageId: "", unsent: true }, ...(sent ? { sent: { option: sent, at: NOW, messageId: "m0" } } : {}) }]
});
const onPaper = (id: string, artifactId: string): ChatComment =>
  ({ ...comment(id, ann.id, id), place: { kind: "artifact", artifactId, name: "Plan", version: 1, draft: true, passage: { from: 0, to: 4, quote: "Meet", before: "", after: "" } } });

test("Send all of a paper takes its comments and what she picked in it, and no other's, and it says what to publish", async () => {
  const h = harness();
  h.service.comments.answeredPapers = async () => [paperAnswered("a1", "Saturday", "Friday"), paperAnswered("a2", "Friday")];
  for (const waiting of [comment("file", bob.id, "Why?"), onPaper("c1", "a1"), onPaper("c2", "a2")]) await h.change({ action: "save", comment: waiting });
  const papers = [{ artifactId: "a1", versionEventId: "v", sign: true }];
  const { waiting } = await h.change({ action: "send", runId: "run-1", batch: "a1", papers });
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

test("pressed again before her server has the message, Send and sign sends nothing twice; another answer meanwhile goes", async () => {
  const h = harness();
  const pick = (option: string) => { h.service.comments.answeredPapers = async () => [paperAnswered("a1", option)]; };
  const papers = [{ artifactId: "a1", versionEventId: "v", sign: true }];
  pick("Friday");
  for (const runId of ["run-1", "run-2"]) await h.change({ action: "send", runId, batch: "a1", papers });
  await h.settle(1);
  pick("Saturday");
  await h.change({ action: "send", runId: "run-3", batch: "a1" });
  await h.settle(2);
  // Publish after Send all publishes, though the answers went out with the other.
  await h.change({ action: "send", runId: "run-4", batch: "a1", papers: [{ artifactId: "a1", versionEventId: "v-2" }] });
  await h.settle(3);
  assert.deepEqual(h.own().map(({ metadata }) => [metadata?.comments?.map(({ text }) => text), metadata?.papersSent]),
    [[["Friday"], papers], [["Saturday"], undefined], [["Saturday"], [{ artifactId: "a1", versionEventId: "v-2" }]]]);
});

test("pressed again while her message waits in the queue, Send all leaves one message with her last answers; the cross gives her comments back", async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  const texts = () => h.own().slice(1).map(({ metadata }) => metadata?.comments?.map(({ text, place }) => [text, place.kind === "decision" ? place.before : ""]));
  const queued = (count: number) => inQueue(h, count);
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  let answer = paperAnswered("a1", "Friday", "Sunday");
  h.service.comments.answeredPapers = async () => [answer];
  await h.change({ action: "save", comment: onPaper("c1", "a1") });
  await h.change({ action: "send", runId: "run-1", batch: "a1" });
  await queued(1);
  assert.deepEqual(texts(), [[["c1", ""], ["Friday", "Sunday"]]]);
  answer = paperAnswered("a1", "Saturday", "Friday");
  await h.change({ action: "send", runId: "run-2", batch: "a1" });
  await queued(1);
  assert.deepEqual(texts(), [[["c1", ""], ["Saturday", "Sunday"]]], "one message, and its member never heard of Friday");
  assert.equal(h.storage.current.metadata.waitingComments, undefined);

  const [waits] = [...waitingMessagesOfAll(h.storage.current.messages).values()].flat();
  h.service.cancelRun(waits!.runId);
  await queued(0);
  await h.service.settleChatSaves();
  assert.deepEqual([texts(), waitingCommentsOf(h.storage.current.metadata).map(({ id }) => id)], [[], ["c1"]]);
  // Back at what its member knows: nothing is left to say of it.
  await h.change({ action: "send", runId: "run-3", batch: "a1" });
  await queued(1);
  answer = { ...paperAnswered("a1", "Sunday"), decisions: [] };
  finish();
  await h.settle(2);
});

test("while her message about one paper waits in the queue, what she sends of another is a message of its own, and each cross takes back its own", async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  const texts = () => h.own().slice(1).map(({ metadata }) => metadata?.comments?.map(({ text }) => text));
  const send = async (batch: string, queued: number) => {
    await h.change({ action: "send", runId: `run-${batch}-${queued}`, batch });
    await inQueue(h, queued);
  };
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  h.service.comments.answeredPapers = async () => [paperAnswered("a1", "Friday"), paperAnswered("a2", "Saturday")];
  for (const waiting of [onPaper("c1", "a1"), onPaper("c2", "a2"), comment("file", ann.id, "Why?")]) await h.change({ action: "save", comment: waiting });
  await send("a1", 1);
  await send("a2", 2);
  await send(ON_FILES, 3);
  assert.deepEqual(texts(), [["c1", "Friday"], ["c2", "Saturday"], ["Why?"]]);
  // Another answer to the first: its message alone is replaced.
  h.service.comments.answeredPapers = async () => [paperAnswered("a1", "Sunday")];
  await send("a1", 3);
  assert.deepEqual(texts(), [["c2", "Saturday"], ["Why?"], ["c1", "Sunday"]]);
  const waits = [...waitingMessagesOfAll(h.storage.current.messages)].find(([messageId]) => messageId === h.own()[1]!.id)![1];
  h.service.cancelRun(waits[0]!.runId);
  await inQueue(h, 2);
  await h.service.settleChatSaves();
  assert.deepEqual([texts(), waitingCommentsOf(h.storage.current.metadata).map(({ id }) => id)], [[["Why?"], ["c1", "Sunday"]], ["c2"]]);
  finish();
  await h.settle(3);
});

test("a message that publishes a paper stays when an older phone takes it out of the queue, and its member reads it later; back at the answer that was sent, there is nothing to send it with", async () => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  const queued = (count: number) => inQueue(h, count);
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  let answer = paperAnswered("a1", "Friday", "Sunday");
  h.service.comments.answeredPapers = async () => [answer];
  const papers = [{ artifactId: "a1", versionEventId: "v", sign: true }];
  await h.change({ action: "send", runId: "run-1", batch: "a1" });
  await queued(1);
  answer = paperAnswered("a1", "Sunday", "Friday");
  await assert.rejects(h.change({ action: "send", runId: "run-2", batch: "a1", papers }), /your answers are the ones already sent/);
  assert.equal(h.own().length, 1);

  answer = paperAnswered("a1", "Saturday", "Friday");
  await h.change({ action: "send", runId: "run-3", batch: "a1", papers });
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

test("pictures on a comment wait with it as files, go to its member with its message, and leave the disk with a comment that is deleted", async (t) => {
  const h = harness();
  const files = await picturesOnDisk(t, h);
  const onPaper: ChatComment = { ...comment("p", ann.id, "Like this"), place: { kind: "artifact", artifactId: "a1", name: "Plan", version: 2, passage: { from: 0, to: 1, quote: "x", before: "", after: "" } } };

  const { waiting } = await h.change({ action: "save", comment: onPaper, images: [png("image.png")] });
  const [first] = waiting!;
  assert.equal(first!.images?.[0]?.filename, "image.png");
  assert.ok(!JSON.stringify(h.storage.current.metadata).includes("iVBOR"), "the chat keeps no bytes");
  const shown = await h.service.readChatAttachment({ conversationId: CHAT, attachmentId: first!.images![0]!.id });
  assert.equal(shown.dataBase64, png("").dataBase64, "drawn before it is sent");
  // Its words alone rewritten, the picture is the same one; taken off, it leaves the disk.
  const reworded = (await h.change({ action: "save", comment: { ...onPaper, text: "And this" }, images: [png("image.png")] })).waiting![0]!;
  assert.deepEqual([reworded.text, reworded.images], ["And this", first!.images]);
  await h.change({ action: "save", comment: { ...onPaper, text: "Or this" }, images: [] });
  await files(0);
  // ⌘Z in the paper: as it was before, its picture too.
  await h.change({ action: "save", comment: first });
  await h.change({ action: "remove", id: "p" });
  await files(0);
  await h.change({ action: "save", comment: first });
  await files(1);

  await h.change({ action: "save", comment: { ...onPaper, id: "bare", text: "" }, images: [png("image.png"), png("menu.png")] });
  await h.change({ action: "send", runId: "run-1", batch: "a1" });
  await h.settle(1);
  const [message] = h.own();
  const pictures = message!.metadata!.imageAttachments!;
  assert.deepEqual(message!.metadata!.comments!.map(({ images }) => images!.map(({ id }) => id)), [[pictures[0]!.id], [pictures[1]!.id, pictures[2]!.id]]);
  assert.match(message!.content, /\n\(pictures: image\.png, menu\.png\)$/);
  const { prompt } = h.runs[0]!;
  assert.match(prompt, new RegExp(`\\nLike this\\n\\n<<<APP \\w{8}>>>\\nUser attached this picture to comment p\\.[^\\n]+app_chat_read_attachment[^\\n]+\\n- picture 1 of 3: "image\\.png" \\(attachmentId ${pictures[0]!.id}\\)\\n<<<END APP`));
  assert.match(prompt, new RegExp(`these 2 pictures to comment bare, and wrote no words\\.[^\\n]+\\n- picture 2 of 3: "image\\.png"[^\\n]+\\n- picture 3 of 3: "menu\\.png" \\(attachmentId ${pictures[2]!.id}\\)`));
  assert.deepEqual(h.runs[0]!.images, [1, 2, 3].map(() => "image/png"));
  await files(3);

  // One that did not go waits with its picture; sent again with another, only that one stays.
  const { messageSending } = chatParts(h.service);
  const { sendMessage } = messageSending;
  messageSending.sendMessage = async () => { throw new Error("Codex is turned off."); };
  await assert.rejects(h.change({ action: "send", runId: "run-2", comment: comment("now", ann.id, ""), images: [png("a.png")] }));
  assert.equal(h.storage.current.metadata.waitingComments?.[0]?.images?.length, 1);
  await files(4);
  messageSending.sendMessage = sendMessage;
  await h.change({ action: "send", runId: "run-3", comment: comment("now", ann.id, ""), images: [png("b.png")] });
  await h.settle(2);
  await files(4);
  assert.equal((await files(4)).some((name) => name.startsWith(h.own()[1]!.metadata!.imageAttachments![0]!.id)), true);

  // More pictures than a message takes: the next comment begins another message to the same member.
  for (const [id, count] of [["x", 6], ["y", 4], ["z", 1]] as const) await h.change({ action: "save", comment: comment(id, ann.id, id), images: many(count) });
  await h.change({ action: "save", comment: comment("words", ann.id, "And this") });
  await h.change({ action: "send", runId: "run-4", batch: ON_FILES });
  await h.settle(4);
  assert.deepEqual(h.own().slice(2).map(({ metadata }) => [metadata?.comments?.map(({ id }) => id), metadata?.imageAttachments?.length]), [[["x", "y"], 10], [["z", "words"], 1]]);
  assert.deepEqual(h.runs.slice(2).map((run) => /the rest comes in her next message/.test(run.prompt)), [true, false]);
});

test("a comment on a paper deleted while what is on files goes out leaves ⌘Z of the paper the pictures it had", async (t) => {
  const h = harness();
  const files = await picturesOnDisk(t, h);
  const onPaper = (id: string): ChatComment => ({ ...comment(id, ann.id, id), place: { kind: "artifact", artifactId: "a1", name: "Plan", version: 2, passage: { from: 0, to: 1, quote: "x", before: "", after: "" } } });
  const [pictured] = (await h.change({ action: "save", comment: onPaper("pictured"), images: [png("image.png")] })).waiting!;
  await h.change({ action: "save", comment: onPaper("bare") });
  await h.change({ action: "save", comment: comment("file", ann.id, "Why all?") });
  await h.change({ action: "remove", id: "pictured" });
  await files(0);
  const { messageSending } = chatParts(h.service);
  const { sendMessage } = messageSending;
  messageSending.sendMessage = async (...sent: Parameters<typeof sendMessage>) => {
    await h.change({ action: "remove", id: "bare" });
    return sendMessage.apply(messageSending, sent);
  };
  await h.change({ action: "send", runId: "run-1", batch: ON_FILES });
  await h.settle(1);
  await h.change({ action: "save", comment: pictured });
  await files(1);
});

test("taken out of the queue, a comment waits again with its pictures; of a batch more than one message takes, her answers go in the first with the paper it publishes", async (t) => {
  let finish = () => {};
  const busy = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness([], async (_member, prompt) => { if (prompt.includes("Start")) await busy; });
  const files = await picturesOnDisk(t, h);
  const sent = () => h.own().slice(1).map(({ metadata }) => [metadata?.comments?.map(({ text }) => text), metadata?.imageAttachments?.length, metadata?.sentAll, metadata?.papersSent?.length]);
  const waiting = () => waitingCommentsOf(h.storage.current.metadata);
  const takeOut = async (index: number, left: number) => {
    h.service.cancelRun([...waitingMessagesOfAll(h.storage.current.messages).values()].flat()[index]!.runId);
    await inQueue(h, left);
    await h.service.settleChatSaves();
  };
  await h.service.sendMessage({ conversationId: CHAT, content: "@ann Start", runId: "run-0" });
  const [{ images }] = (await h.change({ action: "save", comment: onPaper("c1", "a1"), images: many(2) })).waiting as [ChatComment];
  await h.change({ action: "send", runId: "run-1", batch: "a1" });
  await inQueue(h, 1);
  await takeOut(0, 0);
  assert.deepEqual([sent(), waiting().map((one) => [one.id, one.images])], [[], [["c1", images]]]);
  await files(2);
  assert.equal((await h.service.readChatAttachment({ conversationId: CHAT, attachmentId: images![1]!.id })).dataBase64, png("").dataBase64);

  h.service.comments.answeredPapers = async () => [paperAnswered("a1", "Friday")];
  await h.change({ action: "send", runId: "run-1-again", batch: "a1" });
  await inQueue(h, 1);
  assert.deepEqual(sent(), [[["c1", "Friday"], 2, true, undefined]]);
  await h.change({ action: "save", comment: onPaper("c2", "a1"), images: many(9) });
  await h.change({ action: "send", runId: "run-2", batch: "a1", papers: [{ artifactId: "a1", versionEventId: "v", sign: true }] });
  await inQueue(h, 2);
  const published = [["c1", "Friday"], 2, "goes-on", 1];
  assert.deepEqual(sent(), [published, [["c2"], 9, true, undefined]]);
  // The rest is taken back, what the first did to the paper stays.
  await takeOut(1, 1);
  assert.deepEqual([sent(), waiting().map((one) => [one.id, one.images?.length])], [[published], [["c2", 9]]]);
  h.service.comments.answeredPapers = async () => [];
  await h.change({ action: "send", runId: "run-3", batch: "a1" });
  await inQueue(h, 2);
  assert.deepEqual(sent(), [published, [["c2"], 9, true, undefined]]);
  finish();
  await h.settle(3);
  await files(11);
  assert.deepEqual(h.runs.slice(1).map((run) => run.images?.length), [2, 9]);
});

test("what publishes a paper goes before all else; refused by her server, the rest stays with her", async () => {
  const h = harness();
  h.service.comments.answeredPapers = async () => [paperAnswered("a1", "Friday")];
  for (const waiting of [{ ...onPaper("other", "a1"), to: bob.id }, onPaper("c1", "a1")]) await h.change({ action: "save", comment: waiting });
  const { messageSending, serverLink } = chatParts(h.service);
  const { sendMessage } = messageSending;
  const asked: string[] = [];
  let says: Partial<ChatMessageMetadata> = { serverRejected: "Changed since you opened it" };
  messageSending.sendMessage = async ({ targetParticipantIds, comments, papersSent }: SendChatMessageRequest) => {
    asked.push(targetParticipantIds![0]!);
    const message = { id: `m-${asked.length}`, role: "user", content: "", createdAt: NOW, status: "done", metadata: { comments, papersSent } } as ChatMessage;
    const conversation = { ...h.storage.current, messages: [...h.storage.current.messages, message] };
    setTimeout(() => { h.storage.current = { ...conversation, messages: conversation.messages.map((one) => (one === message ? { ...one, metadata: { ...one.metadata, ...says } } : one)) }; }, 20);
    return { conversation, warnings: [] };
  };
  (serverLink as { current?: unknown }).current = {};
  const papers = [{ artifactId: "a1", versionEventId: "v", sign: true as const }];
  const { waiting } = await h.change({ action: "send", runId: "run-1", batch: "a1", papers });
  assert.deepEqual([asked, waiting!.some(({ id }) => id === "other")], [[ann.id], true]);
  says = { serverSeq: 7 };
  await h.change({ action: "send", runId: "run-2", batch: "a1", papers });
  assert.deepEqual(asked, [ann.id, ann.id, bob.id]);
  messageSending.sendMessage = sendMessage;
});

test("the comments of a member who left go to a present one, and a new one is for the file's last author", async () => {
  const changed = { id: "m1", role: "participant", participantId: bob.id, content: "", createdAt: NOW, status: "done",
    metadata: { fileChanges: { files: [{ path: FILE.path, displayPath: FILE.displayPath }] } } } as unknown as ChatMessage;
  const h = harness([changed]);
  assert.equal((await h.change({ action: "recipient", path: FILE.path })).to, bob.id);
  assert.equal((await h.change({ action: "recipient", path: "/p/other.ts" })).to, ann.id);
  await h.change({ action: "save", comment: comment("c1", "left-id", "Why?") });
  await h.change({ action: "send", runId: "run-1", batch: ON_FILES });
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
  await h.change({ action: "send", runId: "run-1", batch: ON_FILES });
  await h.settle(2);
  assert.deepEqual(tools!.listed.comments.map(({ id, on }: { id: string; on: string }) => [id, on]), [["c1", "hub.ts, line 8"], ["c2", "hub.ts, line 8"]]);
  assert.match(String(tools!.refused), /No open comment for you has id c3\. Open now: c1, c2\./, "another member's is not its to take off");
  assert.deepEqual(tools!.done.stillOpen, ["c2"]);
  assert.deepEqual(h.storage.current.metadata.sentComments?.map(({ id }) => id), ["c2", "c3"], "the finished reply keeps the mark");
});
