import assert from "node:assert/strict";
import test from "node:test";
import type { AgentsAfterRestart } from "../../shared/cutMembers";
import type { ChatMessage, Conversation, ParticipantConfig } from "../../shared/types";
import { userQueueOf } from "../../shared/waitingMessages";
import { chatParts } from "./chat/test/chatParts";
import { mainActor, mainSession, mainSessionChat, member, sessionRecord, testService, waitFor } from "./chat/test/mainSessionFixtures";
import { batches, endProcess, ok, settle } from "./chat/test/ownRequestFixtures";

// Members whose work the app's end cut (runs/cutMembers.ts): who is offered at
// the next start, and how each goes on.

type Run = (participant: ParticipantConfig, prompt: string, options: any, signal?: AbortSignal) => Promise<unknown>;
type State = Map<string, string>;

const GOES_ON = /goes on after a restart of the app/;

/** One start of the app over the chat and the client state the last left. */
function start(conversation: Conversation, state: State, options: { choice?: AgentsAfterRestart; run?: Run } = {}) {
  const started = testService({ conversation, clientState: state, settings: { agentsAfterRestart: options.choice ?? "ask" }, ...(options.run ? { run: options.run } : {}) });
  const { cutMembers } = started.service;
  return {
    ...started,
    cutMembers,
    promptsOf: (id: string) => started.runs.filter((run) => run.participant.id === id).map((run) => run.prompt),
    offeredIds: async () => (await cutMembers.offered()).map((cut) => cut.participantId)
  };
}

/** A CLI whose turns run until the app ends; `took`: its prompt reached it. */
function neverEnding(took = true): Run {
  return async (_participant, _prompt, options, signal) => {
    if (took) options.onPromptSent?.();
    return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("Chat run cancelled.")), { once: true }));
  };
}

const main = mainSession("codex-cli", { model: undefined });
const helper = member("helper-id", "helper");
const chat = () => mainSessionChat([main, helper], { participantSessions: [sessionRecord(main, "main-thread")] });
const send = (app: ReturnType<typeof start>, content: string) => {
  void app.service.sendMessage({ conversationId: "conversation-1", content, targetParticipantIds: ["main-id"] } as never).catch(() => undefined);
};
const working = (state: State): number => JSON.parse(state.get("chat.working-members") ?? "{}").working?.length ?? 0;
const takenRuns = (state: State): number => (JSON.parse(state.get("chat.working-members") ?? "{}").working ?? []).flatMap((work: any) => work.runs).filter((run: any) => run.taken).length;

async function quit(app: ReturnType<typeof start>): Promise<Conversation> {
  app.service.beginQuit();
  await app.service.endTurnsForQuit();
  await settle();
  const stored = JSON.parse(JSON.stringify(app.storage.current)) as Conversation;
  endProcess(app.service);
  return stored;
}

test("a quit's cut members are offered once, go on where they were, and a requester gets the answer", async () => {
  const state: State = new Map();
  const first = start(chat(), state, { run: neverEnding() });
  send(first, "Fix the login.");
  await waitFor(() => first.promptsOf("main-id").length === 1);
  await first.service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-ask", runId: "run-ask" }), { requests: [{ target: "helper", prompt: "Run the long job." }] });
  await waitFor(() => takenRuns(state) === 2);
  const stored = await quit(first);

  const next = start(stored, state);
  void next.cutMembers.appRuns();
  assert.deepEqual((await next.offeredIds()).sort(), ["helper-id", "main-id"]);
  assert.deepEqual(await next.cutMembers.answer(true), []);
  await waitFor(() => next.promptsOf("helper-id").length === 1);
  await waitFor(() => next.promptsOf("main-id").some((prompt) => GOES_ON.test(prompt)));
  assert.match(next.promptsOf("helper-id")[0]!, /Go on where you left off/);
  // Its answer is a follow-up of the request the restart ended.
  await waitFor(() => next.promptsOf("main-id").some((prompt) => /@helper added to its answer/.test(prompt) && /Done by helper-id\./.test(prompt)));
  const item = batches(next.storage.current)[0]!.batch.items[0]!;
  assert.equal(item.followUpReplyMessageIds?.length, 1);
  await settle();
  assert.equal(next.promptsOf("helper-id").length, 1);
  assert.deepEqual(await next.offeredIds(), []);

  const last = start(next.storage.current, state);
  void last.cutMembers.appRuns();
  assert.deepEqual(await last.offeredIds(), []);
});

test("a requester the restart resumes before the User answers is told not to do the cut member's work", async () => {
  const state: State = new Map();
  const first = start(chat(), state, { run: neverEnding() });
  await first.service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-ask", runId: "run-ask" }), { requests: [{ target: "helper", prompt: "Run the long job." }] });
  await waitFor(() => takenRuns(state) === 1);
  const next = start(await quit(first), state);
  void next.cutMembers.appRuns();
  assert.deepEqual(await next.offeredIds(), ["helper-id"]);
  await waitFor(() => next.promptsOf("main-id").length === 1);
  assert.match(next.promptsOf("main-id")[0]!, /Auto-resumed @main[^]*A restart of the app cut @helper short, and the app asks User whether they go on/);
  await next.cutMembers.answer(true);
  await waitFor(() => next.promptsOf("main-id").some((prompt) => /Done by helper-id\./.test(prompt)));
});

test("a crash's cut members are offered, and left stopped when the User says so", async () => {
  const state: State = new Map();
  const first = start(chat(), state, { run: neverEnding() });
  send(first, "Fix the login.");
  await waitFor(() => takenRuns(state) === 1);
  // No step of a quit ran: its reply is still running in the stored chat.
  const stored = JSON.parse(JSON.stringify(first.storage.current)) as Conversation;
  const kept = new Map(state);
  endProcess(first.service);

  const next = start(stored, kept);
  void next.cutMembers.appRuns();
  assert.deepEqual(await next.offeredIds(), ["main-id"]);
  await next.cutMembers.answer(false);
  await settle();
  assert.equal(next.runs.length, 0);
  assert.deepEqual(await next.offeredIds(), []);
});

test("messages the member had not been given go to it as the User wrote them, in their order, and wait in its queue again", async () => {
  const state: State = new Map();
  const first = start(chat(), state, { run: neverEnding() });
  send(first, "Fix the login.");
  await waitFor(() => takenRuns(state) === 1);
  for (const [index, content] of ["And then the logout.", "And then the reset."].entries()) {
    send(first, content);
    await waitFor(() => JSON.parse(state.get("chat.working-members")!).working[0].runs.length === index + 2);
  }
  await settle();
  const stored = await quit(first);

  let finish = (): void => undefined;
  const next = start(stored, state, { run: async (participant, _prompt, options) => {
    options.onPromptSent?.();
    await new Promise<void>((resolve) => { finish = resolve; });
    return ok(participant, "Done.");
  } });
  void next.cutMembers.appRuns();
  await next.cutMembers.answer(true);
  await waitFor(() => next.promptsOf("main-id").length === 1);
  const waits = () => next.storage.current.messages.filter((message: ChatMessage) => message.role === "user" && userQueueOf(next.storage.current.messages).queued.has(message.id)).map((message: ChatMessage) => message.content);
  await waitFor(() => waits().length === 2);
  assert.deepEqual(waits(), ["And then the logout.", "And then the reset."]);
  for (const count of [2, 3]) {
    finish();
    await waitFor(() => next.promptsOf("main-id").length === count);
  }
  finish();
  const prompts = next.promptsOf("main-id");
  assert.match(prompts[0]!, GOES_ON);
  assert.doesNotMatch(prompts[0]!, /logout|reset/, "given by turns of their own, not as chat it has not seen");
  assert.match(prompts[1]!, /And then the logout\.\s*$/);
  assert.match(prompts[2]!, /And then the reset\.\s*$/);
  assert.doesNotMatch(prompts[1]!, GOES_ON);
});

test("a remembered choice is done without asking, until the same work was cut three times in a row", async () => {
  const state: State = new Map();
  let app = start(chat(), state, { run: neverEnding() });
  send(app, "Fix the login.");
  await waitFor(() => takenRuns(state) === 1);
  for (let restart = 1; restart <= 3; restart += 1) {
    app = start(await quit(app), state, { choice: "always", run: neverEnding() });
    await app.cutMembers.appRuns();
    await waitFor(() => app.promptsOf("main-id").length === 1);
    assert.match(app.promptsOf("main-id")[0]!, GOES_ON);
    assert.deepEqual(await app.offeredIds(), []);
    await waitFor(() => takenRuns(state) === 1);
  }
  const fourth = start(await quit(app), state, { choice: "always" });
  await fourth.cutMembers.appRuns();
  await settle();
  assert.equal(fourth.runs.length, 0);
  assert.deepEqual(await fourth.offeredIds(), ["main-id"]);

  const never = start(fourth.storage.current, state, { choice: "never" });
  await never.cutMembers.appRuns();
  await settle();
  assert.equal(never.runs.length, 0);
  assert.deepEqual(await never.offeredIds(), []);
});

test("nobody is offered for a turn that ended by itself, an archived chat, or a member that went on since", async () => {
  const state: State = new Map();
  const first = start(chat(), state);
  send(first, "Fix the login.");
  await waitFor(() => first.storage.current.messages.some((message: ChatMessage) => message.participantId === "main-id" && message.status === "done"));
  await settle();
  assert.equal(working(state), 0);

  const second = start(first.storage.current, state, { run: neverEnding() });
  send(second, "Now the logout.");
  await waitFor(() => takenRuns(state) === 1);
  const stored = await quit(second);
  const archived = start({ ...stored, metadata: { ...stored.metadata, archived: true } }, new Map(state));
  void archived.cutMembers.appRuns();
  assert.deepEqual(await archived.offeredIds(), []);

  // The User wrote to it before she answered.
  const third = start(stored, state);
  void third.cutMembers.appRuns();
  assert.deepEqual(await third.offeredIds(), ["main-id"]);
  send(third, "Go on with the logout.");
  await waitFor(() => third.storage.current.messages.filter((message: ChatMessage) => message.participantId === "main-id" && message.status === "done").length === 2);
  await settle();
  assert.deepEqual(await third.offeredIds(), []);
});

test("members whose work a quit that did not happen cut are offered while the app runs on", async () => {
  const state: State = new Map();
  let cut: (() => void) | undefined;
  const app = start(chat(), state, { run: async (participant, _prompt, options) => {
    if (cut) return ok(participant, "Gone on.");
    options.onPromptSent?.();
    await new Promise<void>((resolve) => { cut = resolve; });
    return { participant, ok: false, content: "", error: "codex process exited with code 143", durationMs: 1 };
  } });
  send(app, "Fix the login.");
  await waitFor(() => takenRuns(state) === 1);
  app.service.beginQuit();
  app.service.endQuit();
  const running = app.cutMembers.appRuns();
  cut!();
  await running;
  assert.deepEqual(await app.offeredIds(), ["main-id"]);
  await app.cutMembers.answer(true);
  await waitFor(() => app.storage.current.messages.some((message: ChatMessage) => message.content === "Gone on."));
  assert.equal(chatParts(app.service).appQuit.quitting, false);
});
