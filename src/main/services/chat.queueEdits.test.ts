import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import type { HubOp, HubTurn } from "../../shared/hubOps";
import type { ChatMessage } from "../../shared/types";
import { CLAUDE_WARM_WITHDRAWN_MESSAGE } from "./cliAgents/claude/constants";
import { chatConversation, chatParticipant, fakeServerLink, pendingParticipantMessage, testService, timelineMessage, waitFor } from "./chat/test/permissionFixtures";
import { withoutSentTimes } from "./chat/test/sentTimes";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

test("her queued message held for an edit waits with what was sent after it; saved, it goes with the new text, in order", async () => {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  const prompts: string[] = [];
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt) => {
      prompts.push(withoutSentTimes(prompt));
      if (prompts.length === 1) await firstCanFinish;
      return { participant: runParticipant, ok: true, content: `reply ${prompts.length}`, durationMs: 1, sessionId: `session-${prompts.length}` };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const queued = (): ChatMessage[] => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.metadata?.turnQueued);
  await service.sendMessage({ conversationId: conversation.id, runId: "first-send", content: "@codex first" });
  await waitFor(() => prompts.length === 1);
  await service.sendMessage({ conversationId: conversation.id, runId: "second-send", content: "@codex second" });
  await waitFor(() => queued().length === 1);
  const second = queued()[0]!.metadata!.sourceMessageId!;
  const held = await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "hold" });
  assert.deepEqual(held, { ok: true, content: "@codex second" });
  await service.sendMessage({ conversationId: conversation.id, runId: "third-send", content: "@codex third" });
  await waitFor(() => queued().length === 2);
  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(prompts.length, 1, "held: neither it nor what came after it goes");
  assert.deepEqual(await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "save", content: "@codex second, edited" }), { ok: true });
  await waitFor(() => prompts.length === 3);
  assert.match(prompts[1]!, /second, edited/);
  assert.match(prompts[2]!, /third/, "what was sent after it goes after it");
  assert.equal(storage.current.messages.find((message: ChatMessage) => message.id === second)?.content, "@codex second, edited");
  const taken = await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "hold" });
  assert.equal(taken.ok, false, "one a member took is not edited");
});

const TEXT_EDITS = [
  { name: "other words", from: "@codex make it blue", to: "@codex make it red", goal: undefined },
  { name: "another goal", from: "@codex /goal make it blue", to: "@codex /goal make it red", goal: "make it red" },
  { name: "no goal any more", from: "@codex /goal make it blue", to: "@codex make it red", goal: undefined },
  { name: "a goal now", from: "@codex make it blue", to: "@codex make it red /goal", goal: "make it red" }
];
for (const { name, from, to, goal } of TEXT_EDITS) {
  for (const savedFirst of [true, false]) {
    test(`her queued message edited (${name}), saved ${savedFirst ? "before its turn's place comes" : "while its turn waits for her"}: it runs as a new message with that text would`, async () => {
      const participant = chatParticipant("codex-cli");
      const conversation = chatConversation([participant]);
      const runs: Array<{ prompt: string; goal: unknown; activity: string }> = [];
      let releaseFirst!: () => void;
      const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
      const { service, storage, tempRoot } = testService({
        conversation,
        run: async (runParticipant, prompt, _repoPath, _diffMode, _kind, _signal, options: any) => {
          runs.push({ prompt: withoutSentTimes(prompt), goal: options?.nativeGoal, activity: chatParts(service).turnQueue.memberActivity(conversation.id, participant.id).running });
          if (runs.length === 1) await firstCanFinish;
          return { participant: runParticipant, ok: true, content: `reply ${runs.length}`, durationMs: 1, sessionId: "session" };
        }
      });
      chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
      await service.sendMessage({ conversationId: conversation.id, runId: "first-send", content: "@codex first" });
      await waitFor(() => runs.length === 1);
      await service.sendMessage({ conversationId: conversation.id, runId: "second-send", content: from });
      const queued = (): ChatMessage | undefined => storage.current.messages.find((message: ChatMessage) => message.metadata?.turnQueued);
      await waitFor(() => Boolean(queued()));
      const messageId = queued()!.metadata!.sourceMessageId!;
      await service.sendMessage({ conversationId: conversation.id, runId: "third-send", content: "@codex third" });
      const edit = (action: "hold" | "save", content?: string) => service.editQueuedMessage({ conversationId: conversation.id, messageId, action, ...(content ? { content } : {}) });
      assert.equal((await edit("hold")).ok, true);
      if (savedFirst) assert.deepEqual(await edit("save", to), { ok: true });
      releaseFirst();
      await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === "reply 1"));
      if (!savedFirst) assert.deepEqual(await edit("save", to), { ok: true });
      await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === "reply 3"));
      const command = goal ? { name: "goal", objective: goal } : undefined;
      assert.deepEqual(runs[1]!.goal, command);
      assert.equal(runs[1]!.activity, goal ? "operation" : "turn", "a goal's turn is not cut by a message sent now");
      assert.match(runs[1]!.prompt, /@codex make it red/);
      assert.doesNotMatch(runs[1]!.prompt, /make it blue|\/goal/);
      const saved = storage.current.messages.find((message: ChatMessage) => message.id === messageId);
      assert.deepEqual([saved?.content, saved?.metadata?.nativeCommand], [to, command], "and the chat keeps it so, whatever a later turn's older copy said");
    });
  }
}

test("her edit to a /goal that cannot be sent is refused with why, as a new message is, and the message goes as it was", async () => {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  const goals: unknown[] = [];
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, _prompt, _repoPath, _diffMode, _kind, _signal, options: any) => {
      goals.push(options?.nativeGoal?.objective);
      if (goals.length === 1) await firstCanFinish;
      return { participant: runParticipant, ok: true, content: "done", durationMs: 1, sessionId: "session" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  await service.sendMessage({ conversationId: conversation.id, runId: "first-send", content: "@codex first" });
  await waitFor(() => goals.length === 1);
  await service.sendMessage({ conversationId: conversation.id, runId: "second-send", content: "@codex /goal make it blue" });
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.metadata?.turnQueued));
  const messageId = storage.current.messages.find((message: ChatMessage) => message.metadata?.turnQueued)!.metadata!.sourceMessageId!;
  await service.editQueuedMessage({ conversationId: conversation.id, messageId, action: "hold" });
  const saved = await service.editQueuedMessage({ conversationId: conversation.id, messageId, action: "save", content: "@codex /goal" });
  assert.equal(saved.ok, false);
  assert.ok(saved.reason);
  releaseFirst();
  await waitFor(() => goals.length === 2);
  assert.equal(goals[1], "make it blue");
});

test("her edit asked from her phone (turn.edit) is done here as one asked here; the saved text and a late edit's refusal are answered on her server", async () => {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  const prompts: string[] = [];
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant, prompt) => {
      prompts.push(withoutSentTimes(prompt));
      if (prompts.length === 1) await firstCanFinish;
      return { participant: runParticipant, ok: true, content: `reply ${prompts.length}`, durationMs: 1, sessionId: `session-${prompts.length}` };
    }
  });
  const parts = chatParts(service);
  parts.chatHistory.ensureHistoryFiles = async () => tempRoot;
  await service.sendMessage({ conversationId: conversation.id, runId: "first-send", content: "@codex first" });
  await waitFor(() => prompts.length === 1);
  await service.sendMessage({ conversationId: conversation.id, runId: "second-send", content: "@codex second" });
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.metadata?.turnQueued));
  const second = storage.current.messages.find((message: ChatMessage) => message.metadata?.turnQueued)!.metadata!.sourceMessageId!;
  const answers: Array<Extract<HubOp, { kind: "turn.edit" }>> = [];
  const link = { enqueue: async (ops: HubOp[]) => { answers.push(...ops.filter((op) => op.kind === "turn.edit") as never[]); } } as never;
  // Saves here as without a server: this test's storage keeps no server queue.
  parts.serverLink.serverQueue = () => undefined;
  const asked = (action: "hold" | "save", content?: string): HubTurn => ({ runId: "turn-second", conversationId: conversation.id, messageId: second, participantId: participant.id,
    state: "claimed", editRequest: { editId: "e1", action, requestedAt: new Date().toISOString(), ...(content ? { content } : {}) } });
  await parts.queueEdits.editFromServer(asked("hold"));
  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(prompts.length, 1, "held from her phone: it does not go");
  parts.serverLink.current = link;
  await parts.queueEdits.editFromServer(asked("save", "@codex second, from the phone"));
  parts.serverLink.current = undefined;
  await waitFor(() => prompts.length === 2);
  assert.match(prompts[1]!, /second, from the phone/);
  assert.deepEqual(answers.map((op) => [op.action, op.content, op.editId, op.participantId]), [["saved", "@codex second, from the phone", "e1", participant.id]],
    "her server writes the text, whichever device wrote her message");
  parts.serverLink.current = link;
  await parts.queueEdits.editFromServer({ ...asked("save", "too late"), runId: "turn-x" });
  parts.serverLink.current = undefined;
  assert.deepEqual(answers.slice(1).map((op) => [op.action, op.runId, Boolean(op.reason)]), [["refused", "turn-x", true]], "too late: refused, and nothing changed");
  assert.equal(storage.current.messages.find((message: ChatMessage) => message.id === second)?.content, "@codex second, from the phone");
});

test("an edit asked from another device and saved as it was is answered on her server, so the editor there closes", async () => {
  const participant = chatParticipant("codex-cli");
  const conversation = chatConversation([participant]);
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let runs = 0;
  const { service, storage, tempRoot } = testService({
    conversation,
    run: async (runParticipant) => {
      runs += 1;
      await firstCanFinish;
      return { participant: runParticipant, ok: true, content: "done", durationMs: 1, sessionId: "session" };
    }
  });
  const parts = chatParts(service);
  parts.chatHistory.ensureHistoryFiles = async () => tempRoot;
  await service.sendMessage({ conversationId: conversation.id, runId: "first-send", content: "@codex first" });
  await waitFor(() => runs === 1);
  await service.sendMessage({ conversationId: conversation.id, runId: "second-send", content: "@codex second" });
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.metadata?.turnQueued));
  const second = storage.current.messages.find((message: ChatMessage) => message.metadata?.turnQueued)!.metadata!.sourceMessageId!;
  const answers: string[] = [];
  parts.serverLink.serverQueue = () => undefined;
  parts.serverLink.current = { enqueue: async (ops: HubOp[]) => { answers.push(...ops.flatMap((op) => op.kind === "turn.edit" ? [op.action] : [])); } } as never;
  for (const action of ["hold", "save"] as const) {
    await parts.queueEdits.editFromServer({ runId: "turn-second", conversationId: conversation.id, messageId: second, participantId: participant.id, state: "claimed",
      editRequest: { editId: "e1", action, requestedAt: new Date().toISOString(), ...(action === "save" ? { content: "@codex second" } : {}) } });
  }
  parts.serverLink.current = undefined;
  releaseFirst();
  assert.deepEqual(answers, ["saved"]);
  await waitFor(() => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.content === "done").length === 2);
  assert.equal(storage.current.messages.find((message: ChatMessage) => message.id === second)?.metadata?.editedAt, undefined, "nothing was edited");
});

test("the pencil here asks a member on another device through her server, as her phone does: its device saves the text; a refusal lets go what was asked", async () => {
  const remote = { ...chatParticipant("codex-cli"), homeMachineId: "machine-1" };
  const conversation = chatConversation([remote]);
  conversation.messages.push(timelineMessage("m1", "@codex first"),
    pendingParticipantMessage(remote, "r1", "turn-r1", { metadata: { runId: "turn-r1", sourceMessageId: "m1", turnQueued: true } }));
  const { service, storage } = testService({ conversation, run: async () => { throw new Error("nothing of hers runs here"); } });
  const link = fakeServerLink();
  let refusal: string | undefined;
  link.opAnswered = async () => (refusal ? { status: "rejected", reason: refusal } : { status: "accepted", seq: 1 }) as never;
  chatParts(service).serverLink.current = link as never;
  const edit = (action: "hold" | "save", patch: { content?: string; editId?: string } = {}) =>
    service.editQueuedMessage({ conversationId: conversation.id, messageId: "m1", action, ...patch });
  const held = await edit("hold");
  assert.equal(held.ok && held.content, "@codex first");
  assert.ok(held.editId, "her edit's answer comes on her message, by this id");
  assert.deepEqual(await edit("save", { content: "@codex first, edited", editId: held.editId }), { ok: true, editId: held.editId });
  const asked = () => link.ops.flatMap((op) => op.kind === "turn.edit" ? [[op.action, op.runId, op.participantId, op.editId === held.editId, op.content]] : []);
  assert.deepEqual(asked(), [["hold", "turn-r1", remote.id, true, undefined], ["save", "turn-r1", remote.id, true, "@codex first, edited"]]);
  assert.equal(storage.current.messages.find((message: ChatMessage) => message.id === "m1")?.content, "@codex first",
    "its device writes what it saved, on her server, and only if it was in time");
  refusal = "This message was already taken.";
  assert.deepEqual(await edit("hold"), { ok: false, reason: refusal });
  assert.deepEqual(asked().slice(2).map(([action]) => action), ["hold", "cancel"], "what was asked of other members is let go");
  refusal = undefined;
  await chatParts(service).queueEdits.editFromServer({ runId: "turn-r1", conversationId: conversation.id, messageId: "m1", participantId: remote.id, state: "claimed",
    editRequest: { editId: "from-phone", action: "hold", requestedAt: new Date().toISOString() } });
  assert.equal(asked().length, 4, "asked by another device, which asks every member's device itself: never asked on");
  chatParts(service).serverLink.current = undefined;
  assert.match((await edit("hold")).reason ?? "", /cannot be reached/);
});

/** A Claude Code member's live CLI as the app sees it: a message is written to its queue at once, a step takes
 *  them in order, and one still waiting can be taken out again (withdrawClaudeWarmReply). */
function claudeCli() {
  const written: string[] = [];
  type Entry = { text: string; started: boolean; start: () => void; finish: (result: unknown) => void; takenOnWithdraw?: boolean };
  const queue: Entry[] = [];
  let running: Entry | undefined;
  const takeNext = (): void => {
    if (running || queue.length === 0) return;
    running = queue.shift()!;
    running.start();
  };
  const cli = {
    written,
    busy: (): boolean => Boolean(running) || queue.length > 0,
    prompts: [] as string[],
    takeOnWithdraw: new Set<string>(),
    /** Messages her Send now asked the CLI to take now (its own send-now). */
    sentNow: [] as string[],
    /** How many pictures each written message brought. */
    pictures: [] as number[],
    /** Whether each written message went as the User's own (written as a person's, origin human). */
    byUser: [] as unknown[],
    /** The step running now ends; the CLI takes the next message. */
    finishRunning(): void {
      const done = running;
      running = undefined;
      done?.finish("done");
      takeNext();
    },
    run: async (participant: unknown, prompt: string, _path: unknown, _timeout: unknown, _kind: unknown, signal: AbortSignal | undefined, options: any) => {
      const text = withoutSentTimes(prompt).split("\n").filter(Boolean).at(-1) ?? prompt;
      return await new Promise((resolve) => {
        const entry: Entry = {
          text,
          started: false,
          start: () => { entry.started = true; options?.warm?.onReplyStarted?.(); },
          finish: (how) => resolve(how === "withdrawn"
            ? { participant, ok: false, content: "", error: CLAUDE_WARM_WITHDRAWN_MESSAGE, durationMs: 1 }
            : { participant, ok: true, content: `Done: ${text}`, durationMs: 1 })
        };
        queue.push(entry);
        written.push(text);
        cli.prompts.push(withoutSentTimes(prompt));
        cli.byUser.push(options?.warm?.byUser);
        cli.pictures.push(options?.images?.items.length ?? 0);
        options?.warm?.onWithdrawable?.(async () => {
          if (entry.started || !queue.includes(entry)) return false;
          if (cli.takeOnWithdraw.has(text)) {
            queue.splice(queue.indexOf(entry), 1);
            queue.unshift(entry);
            cli.finishRunning();
            return false;
          }
          queue.splice(queue.indexOf(entry), 1);
          entry.finish("withdrawn");
          return true;
        }, () => { if (!entry.started) cli.sentNow.push(text); });
        options?.warm?.onMessageWritten?.();
        signal?.addEventListener("abort", () => { if (!entry.started) { queue.splice(queue.indexOf(entry), 1); entry.finish("withdrawn"); } }, { once: true });
        takeNext();
      });
    }
  };
  return cli;
}

test("a Claude Code member's queued message held for an edit: it and what follows leave its CLI's queue, what she sends meanwhile waits, and all are written again in order", async () => {
  const participant = chatParticipant("claude-code");
  const conversation = chatConversation([participant]);
  const cli = claudeCli();
  const { service, storage, tempRoot } = testService({ conversation, run: cli.run });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  (chatParts(service).attachments as unknown as { attachmentPath: (chat: string, key: string) => string }).attachmentPath = (_chat, key) => path.join(tempRoot, key);
  const queued = (): ChatMessage[] => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.metadata?.turnQueued);
  const send = async (text: string): Promise<void> => {
    await service.sendMessage({ conversationId: conversation.id, runId: `send-${text}`, content: `@drew ${text}` });
  };
  await send("first");
  await waitFor(() => cli.written.length === 1);
  await send("second");
  await waitFor(() => cli.written.length === 2);
  await send("third");
  await waitFor(() => cli.written.length === 3 && queued().length === 2);
  const second = queued()[0]!.metadata!.sourceMessageId!;
  assert.deepEqual(await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "hold" }), { ok: true, content: "@drew second" });
  await send("fourth");
  await waitFor(() => queued().length === 3);
  cli.finishRunning();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(cli.written, ["@drew first", "@drew second", "@drew third"], "held: nothing more is written, the fourth waits too");
  assert.deepEqual(await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "save", content: "@drew second, edited", inputs: {
    imageAttachments: [{ filename: "shot.png", mimeType: "image/png", dataBase64: PNG }]
  } }), { ok: true });
  await waitFor(() => cli.written.length === 6);
  assert.deepEqual(cli.pictures, [0, 0, 0, 1, 0, 0], "with the picture she added to it");
  assert.deepEqual(cli.written.slice(3), ["@drew second, edited", "@drew third", "@drew fourth"], "written again in the order she sent them");
  assert.ok(cli.prompts.slice(0, 3).every((prompt) => !prompt.split("\n").slice(0, -1).includes("@drew second")), "a later message does not repeat the ones its CLI has");
  assert.ok(cli.prompts.slice(3).every((prompt) => !prompt.split("\n").includes("@drew second")), "what is written again reads her saved text, never the old one");
  for (let step = 0; step < 3; step += 1) cli.finishRunning();
  await waitFor(() => ["second, edited", "third", "fourth"].every((text) => storage.current.messages.some((message: ChatMessage) => message.content === `Done: @drew ${text}`)));
  assert.equal(storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.status === "error").length, 0, "no reply failed");
});

/** A chat with a Claude Code member whose goals run in a process of their own once its live CLI is idle (runClaudeTurn). */
function claudeChatWithGoals() {
  const participant = chatParticipant("claude-code");
  const conversation = chatConversation([participant]);
  const cli = claudeCli();
  const goals: Array<{ prompt: string; objective: string; finish: () => void }> = [];
  const { service, storage, tempRoot } = testService({
    conversation,
    run: (async (...args: Parameters<typeof cli.run>) => {
      const [member, prompt, , , , , options] = args;
      if (!options?.nativeGoal) return cli.run(...args);
      await waitFor(() => !cli.busy());
      options.warm?.onReplyStarted?.();
      await new Promise<void>((finish) => goals.push({ prompt, objective: options.nativeGoal.objective, finish }));
      return { participant: member, ok: true, content: `Goal met: ${options.nativeGoal.objective}`, durationMs: 1 };
    }) as never
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const queued = (): ChatMessage[] => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.metadata?.turnQueued);
  return {
    participant, conversation, cli, goals, service, storage,
    send: (text: string) => service.sendMessage({ conversationId: conversation.id, runId: `send-${text}`, content: `@drew ${text}` }),
    /** Her messages still marked queued, in their order. */
    queued: (): string[] => queued().map((reply) => reply.metadata!.sourceMessageId!),
    edit: (messageId: string, action: "hold" | "save", text?: string) =>
      service.editQueuedMessage({ conversationId: conversation.id, messageId, action, ...(text ? { content: `@drew ${text}` } : {}) })
  };
}

test("a Claude Code member's message made a /goal in its CLI's queue runs as a goal after the CLI's work, and what follows waits for it, hers to edit meanwhile", async () => {
  const { cli, goals, storage, send, queued, edit } = claudeChatWithGoals();
  await send("first");
  await waitFor(() => cli.written.length === 1);
  await send("second");
  await waitFor(() => cli.written.length === 2);
  await send("third");
  await waitFor(() => cli.written.length === 3);
  await send("fourth /goal");
  await waitFor(() => queued().length === 3);
  const [second, third] = queued() as [string, string];
  assert.equal((await edit(second, "hold")).ok, true);
  assert.deepEqual(await edit(second, "save", "/goal second, edited"), { ok: true });
  cli.finishRunning();
  await waitFor(() => goals.length === 1);
  assert.equal(goals[0]!.objective, "second, edited");
  assert.doesNotMatch(goals[0]!.prompt.split("\n").filter(Boolean).at(-1)!, /\/goal/);
  await waitFor(() => !queued().includes(second));
  assert.equal(cli.written.length, 3, "the third waits for the goal");
  assert.equal((await edit(third, "hold")).ok, true, "it waits here, not in the CLI: hers to edit while the goal runs");
  goals[0]!.finish();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(cli.written.length, 3, "held: it does not go as the goal ends");
  assert.deepEqual(await edit(third, "save", "third, edited"), { ok: true });
  await waitFor(() => cli.written.length === 4);
  assert.equal(cli.written[3], "@drew third, edited");
  cli.finishRunning();
  await waitFor(() => goals.length === 2);
  assert.equal(goals[1]!.objective, "fourth");
  assert.doesNotMatch(goals[1]!.prompt.split("\n").filter(Boolean).at(-1)!, /\/goal/);
  goals[1]!.finish();
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === "Goal met: fourth"));
});

test("a /goal taken out of a Claude Code member's queued message: it runs as an ordinary one in its place, before what was sent after it", async () => {
  const { cli, goals, storage, send, queued, edit } = claudeChatWithGoals();
  await send("first");
  await waitFor(() => cli.written.length === 1);
  await send("/goal second");
  await waitFor(() => queued().length === 1);
  await send("third");
  await waitFor(() => queued().length === 2);
  const second = queued()[0]!;
  assert.equal((await edit(second, "hold")).ok, true);
  assert.deepEqual(await edit(second, "save", "second, edited"), { ok: true });
  for (let step = 1; step <= 3; step += 1) {
    await waitFor(() => cli.written.length >= step);
    cli.finishRunning();
  }
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === "Done: @drew third"));
  assert.deepEqual(cli.written, ["@drew first", "@drew second, edited", "@drew third"]);
  assert.equal(goals.length, 0);
});

test("a /goal added to a Claude Code member's message that waits behind another goal: it starts after what is before it, no longer queued, and nothing runs beside it", async () => {
  const { participant, conversation, cli, goals, service, send, queued, edit } = claudeChatWithGoals();
  await send("/goal first");
  await waitFor(() => goals.length === 1);
  await send("second");
  await waitFor(() => queued().length === 1);
  await send("third");
  await waitFor(() => queued().length === 2);
  const third = queued()[1]!;
  // A scheduled task's post into the live CLI, asked after them.
  const post = chatParts(service).turnQueue.reserveParticipantTurn(conversation.id, participant.id, "shared");
  let posted = false;
  void post.wait().then(() => { posted = true; });
  assert.equal((await edit(third, "hold")).ok, true);
  assert.deepEqual(await edit(third, "save", "/goal third, edited"), { ok: true });
  goals[0]!.finish();
  await waitFor(() => cli.written.length === 1);
  await waitFor(() => chatParts(service).activeRuns.waitingRunIds.size === 1);
  assert.equal((await edit(third, "hold")).ok, false, "handed over as a goal: an edit now would not reach it");
  cli.finishRunning();
  await waitFor(() => goals.length === 2);
  assert.equal(goals[1]!.objective, "third, edited");
  await waitFor(() => queued().length === 0);
  assert.equal(chatParts(service).activeRuns.waitingRunIds.size, 0);
  assert.equal(posted, false, "two processes never write the member's session at once");
  goals[1]!.finish();
  await waitFor(() => posted);
  post.release();
});

test("a Claude Code member's queued message its CLI took as she pressed the pencil is not edited, and what came after it goes on in order", async () => {
  const participant = chatParticipant("claude-code");
  const conversation = chatConversation([participant]);
  const cli = claudeCli();
  const { service, storage, tempRoot } = testService({ conversation, run: cli.run });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const queued = (): ChatMessage[] => storage.current.messages.filter((message: ChatMessage) => message.role === "participant" && message.metadata?.turnQueued);
  for (const text of ["first", "second", "third"]) {
    await service.sendMessage({ conversationId: conversation.id, runId: `send-${text}`, content: `@drew ${text}` });
    await waitFor(() => cli.written.length === ["first", "second", "third"].indexOf(text) + 1);
  }
  await waitFor(() => queued().length === 2);
  const second = queued()[0]!.metadata!.sourceMessageId!;
  cli.takeOnWithdraw.add("@drew second");
  const held = await service.editQueuedMessage({ conversationId: conversation.id, messageId: second, action: "hold" });
  assert.equal(held.ok, false);
  assert.equal(held.reason, "This message was already taken.");
  await waitFor(() => cli.written.length === 4);
  assert.equal(cli.written[3], "@drew third", "the one taken out behind it is written again at once");
  cli.finishRunning();
  cli.finishRunning();
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === "Done: @drew third"));
});

test("Send now on a Claude Code member's message in its CLI's queue asks that CLI to take it now (its own send-now); one not in the CLI yet is asked as it is written", async () => {
  const participant = chatParticipant("claude-code");
  const conversation = chatConversation([participant]);
  const cli = claudeCli();
  const { service, storage, tempRoot } = testService({ conversation, run: cli.run });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tempRoot;
  const runOf = (queued: boolean): string => storage.current.messages.find((message: ChatMessage) =>
    message.role === "participant" && message.status === "pending" && Boolean(message.metadata?.turnQueued) === queued)?.metadata?.runId;
  await service.sendMessage({ conversationId: conversation.id, runId: "send-first", content: "@drew first" });
  await waitFor(() => cli.written.length === 1);
  await service.sendMessage({ conversationId: conversation.id, runId: "send-second", content: "@drew second" });
  await waitFor(() => cli.written.length === 2 && Boolean(runOf(true)));
  await service.sendNow(runOf(false), runOf(true));
  assert.deepEqual(cli.sentNow, ["@drew second"]);
  assert.deepEqual(cli.byUser, [true, true], "her messages go to the CLI as a person's, so its send-now can move a running command to the background");
  await service.sendNow(runOf(false));
  assert.deepEqual(cli.sentNow, ["@drew second", "@drew second"], "the composer's send-now names none: the one in the CLI is asked for too, the running one is not");
  const edits = chatParts(service).queueEdits;
  edits.sendNow("not-written-yet");
  const told: string[] = [];
  edits.withdrawable("not-written-yet", async () => false, () => told.push("asked"));
  assert.deepEqual(told, [], "not in its CLI yet: nothing to ask");
  chatParts(service).activeRuns.promptSentRunIds.add("not-written-yet");
  edits.written("not-written-yet");
  edits.written("not-written-yet");
  assert.deepEqual(told, ["asked"], "asked once, as it is written");
  cli.finishRunning();
  cli.finishRunning();
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.content === "Done: @drew second"));
});

test("a turn made before her edit reads her queued message in the chat as she saved it", async () => {
  const participant = chatParticipant("claude-code");
  const conversation = chatConversation([participant]);
  const at = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString();
  conversation.messages.push({ id: "second", role: "user", content: "second", createdAt: at(1), status: "done" }, { id: "third", role: "user", content: "third", createdAt: at(2), status: "done" });
  const { service, storage } = testService({ conversation });
  const copy = structuredClone(storage.current);
  Object.assign(storage.current.messages.find((message: ChatMessage) => message.id === "second"), { content: "second, edited", metadata: { editedAt: at(3) } });
  const prepared = await chatParts(service as any).promptContext.preparePromptContextForRun(structuredClone(storage.current), copy, participant, copy.messages.at(-1)!, { type: "timeline" }, false);
  assert.match(prepared.block, /second, edited/);
  assert.doesNotMatch(prepared.block, /^second$/m);
});
