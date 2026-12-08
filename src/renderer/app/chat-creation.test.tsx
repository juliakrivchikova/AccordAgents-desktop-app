import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react-test-renderer";
import type { Conversation, StartReviewResult } from "../../shared/types";
import { deferred, conversation, harness } from "./chat-creation.test-helpers";

test("Stop while the chat is being made preserves the draft and unlocks retry", async () => {
  const h = await harness();
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  assert.ok(h.runId(), h.state().error);
  // New chat stays on screen while the chat is made (no card, no blank
  // frame, the User 2026-11-22), and says nothing over its composer (the
  // User 2026-11-26: the "Creating your chat" line is gone).
  assert.equal(h.renderer.toJSON(), null);
  await act(async () => { await h.navigation().cancelReview(); });
  await act(async () => { h.creation.reject(new Error("Chat creation cancelled.")); assert.equal(await pending, false); });
  assert.equal(h.state().busy, false);
  assert.equal(h.state().question, "Draft must survive");
  assert.deepEqual(h.state().newChatRepoFileMentions, [{ path: "src/main.ts" }]);
  assert.equal(h.state().startingChatRef.current, false);
  assert.deepEqual(h.calls, ["create", `stop:${h.runId()}`]);
  await act(async () => { h.renderer.unmount(); });
});

test("a send that waits for the CLI check shows at once, and Stop meanwhile makes no chat", async () => {
  const h = await harness();
  const agents = h.state().agents;
  await act(async () => { h.state().setAgents(agents.map((agent) => ({ ...agent, lastCheckedAt: "2026-09-13T00:00:00.000Z" }))); });
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  assert.deepEqual(h.calls, ["detect"]);
  // Enter shows at once (the User, 2026-11-22): the send is busy while New
  // chat, with its choices, stays on screen; no run exists in main yet.
  assert.equal(h.state().busy, true);
  assert.equal(h.state().currentRunId, undefined);
  assert.equal(h.renderer.toJSON(), null, "New chat stays: no creation card over it");
  await act(async () => { await h.navigation().cancelReview(); });
  await act(async () => { h.detect.resolve(agents); assert.equal(await pending, false); });
  assert.deepEqual(h.calls, ["detect"], "Stop makes no chat and asks main for nothing");
  assert.equal(h.state().busy, false);
  assert.equal(h.state().question, "Draft must survive");
  assert.equal(h.state().startingChatRef.current, false);
  await act(async () => { h.renderer.unmount(); });
});

test("Stop after persistence but before the create reply never dispatches the first message", async () => {
  const h = await harness();
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  await act(async () => { await h.navigation().cancelReview(); });
  await act(async () => { h.creation.resolve({ conversation: conversation(), warnings: [] }); assert.equal(await pending, false); });
  assert.equal(h.state().conversation, undefined);
  assert.equal(h.state().question, "Draft must survive");
  assert.deepEqual(h.calls, ["create", `stop:${h.runId()}`, "archive-if-empty"]);
  await act(async () => { h.renderer.unmount(); });
});

test("a send failure after persistence keeps the delivered message and does not archive the chat", async () => {
  const h = await harness();
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  await act(async () => { h.creation.resolve({ conversation: conversation(), warnings: [] }); });
  const delivered = conversation();
  delivered.messages.push({ id: "user-message", role: "user", content: "Draft must survive", createdAt: delivered.createdAt });
  h.saved(delivered);
  await act(async () => { h.sent.reject(new Error("failed after ingest")); assert.equal(await pending, false); });
  assert.equal(h.state().conversation?.messages[0].id, "user-message");
  assert.equal(h.state().error, "failed after ingest");
  assert.equal(h.state().conversation?.metadata.archived, undefined);
  await act(async () => { h.renderer.unmount(); });
});

test("successful creation sends once, clears the draft, and a duplicate Start cannot join it", async () => {
  const h = await harness();
  await act(async () => {
    h.state().setNewChatFolder({ repoPath: "/project" });
    h.state().setSelectedChatParticipantRuntimeOverrides({ "__new-chat-main-session__": { reasoningEffort: "low" } });
    h.state().setNewChatMainSessionOverrideFor("codex-cli\u0000");
  });
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  await act(async () => { assert.equal(await h.actions().startChat(), false); });
  await act(async () => { h.creation.resolve({ conversation: conversation(), warnings: [] }); });
  await act(async () => { h.sent.resolve({ conversation: conversation(), warnings: [] }); assert.equal(await pending, true); });
  assert.deepEqual(h.calls, ["create", `send:${h.runId()}`]);
  assert.equal(h.state().conversation?.id, "created");
  assert.equal(h.state().question, "");
  assert.equal(h.state().newChatFolder, undefined, "what was chosen on New chat was for that chat");
  assert.deepEqual(h.state().selectedChatParticipantRuntimeOverrides, {});
  assert.equal(h.state().newChatMainSessionOverrideFor, undefined);
  assert.equal(h.state().busy, false);
  assert.equal(h.state().chatCreationRef.current, undefined);
  await act(async () => { h.renderer.unmount(); });
});

// The User, 2026-11-22: a "Loading chat" card flashed for a tenth of a second
// on every open. A quick open keeps the screen as it was; a slow one shows
// only a thin bar.
test("opening a chat shows no loading card: the screen stays, then only a bar if the wait lasts", async () => {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  let loading!: Promise<void>;
  await act(async () => { loading = h.navigation().openConversation("slow"); });
  assert.equal(h.state().openingConversationId, "slow");
  assert.equal(h.renderer.toJSON(), null, "the New chat screen stays: no panel, no card");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
  const shown = JSON.stringify(h.renderer.toJSON());
  assert.doesNotMatch(shown, /app-loading-state/);
  assert.equal(h.renderer.root.findAll((node) => node.props?.role === "progressbar").length, 1, "a slow open shows the bar");
  await act(async () => { h.opened.resolve({ conversation: { ...conversation(), id: "slow" } }); await loading; });
  assert.equal(h.state().conversation?.id, "slow");
  await act(async () => { h.renderer.unmount(); });
});

// The User, 2026-10-07: "I'm on one screen and it throws me to another". A card
// answered in one chat landed seconds later and replaced the chat opened since.
test("a late card answer never takes the screen back from the chat opened since", async () => {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  const answer = deferred<StartReviewResult>();
  const chat = (id: string): Conversation => ({ ...conversation(), id, title: id });
  Object.assign(window.consensus, {
    openConversation: async (id: string) => ({ conversation: chat(id) }),
    respondToChatChoice: () => answer.promise
  });
  await act(async () => { await h.navigation().openConversation("chat-a"); });
  assert.equal(h.state().conversation?.id, "chat-a");
  let pending!: Promise<void>;
  await act(async () => { pending = h.actions().respondToChatChoice("message-1", "choice-1", { cancel: true }); });
  await act(async () => { await h.navigation().openConversation("chat-b"); });
  assert.equal(h.state().conversation?.id, "chat-b");
  await act(async () => { answer.resolve({ conversation: { ...chat("chat-a"), title: "answered" }, warnings: ["about chat A"] }); await pending; });
  assert.equal(h.state().conversation?.id, "chat-b");
  assert.deepEqual(h.state().warnings, []);
  await act(async () => { h.renderer.unmount(); });
});

test("a card answer that lands while its chat is still open updates that chat", async () => {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  const chat = (id: string): Conversation => ({ ...conversation(), id, title: id });
  Object.assign(window.consensus, {
    openConversation: async (id: string) => ({ conversation: chat(id) }),
    respondToChatChoice: async () => ({ conversation: { ...chat("chat-a"), title: "answered" }, warnings: [] })
  });
  await act(async () => { await h.navigation().openConversation("chat-a"); });
  await act(async () => { await h.actions().respondToChatChoice("message-1", "choice-1", { cancel: true }); });
  assert.equal(h.state().conversation?.title, "answered");
  await act(async () => { h.renderer.unmount(); });
});

test("a rename while the chat's member is answering changes only the open chat's name; its live reply stays", async () => {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  const live: Conversation = { ...conversation(), id: "chat-a", title: "Old name",
    metadata: { running: true, activeRunIds: ["run-1"], participants: [] },
    messages: [{ id: "reply-1", role: "participant", participantId: "member-1", content: "Half of an answer", status: "pending",
      createdAt: "2026-09-13T00:00:01.000Z", metadata: { runId: "run-1" } }] };
  const renamed: Array<{ conversationId: string; title: string }> = [];
  Object.assign(window.consensus, {
    openConversation: async () => ({ conversation: live }),
    renameChatConversation: async (request: { conversationId: string; title: string }) => {
      renamed.push(request);
      return { conversationId: request.conversationId, title: "New name" };
    }
  });
  await act(async () => { await h.navigation().openConversation("chat-a"); });
  const before = h.state().conversation!;
  let ok = false;
  await act(async () => { ok = await h.actions().renameChatConversation("New name"); });
  assert.equal(ok, true);
  assert.deepEqual(renamed, [{ conversationId: "chat-a", title: "New name" }]);
  const after = h.state().conversation!;
  assert.equal(after.title, "New name");
  assert.equal(after.messages, before.messages, "the live reply is left as shown");
  assert.equal(after.metadata, before.metadata, "and so is the run state");
  assert.equal(h.state().error, undefined);
  await act(async () => { h.renderer.unmount(); });
});

test("a chat opened from the sidebar while the new chat is being created stays on screen", async () => {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  let opening!: Promise<void>;
  await act(async () => { opening = h.navigation().openConversation("other"); });
  await act(async () => { h.opened.resolve({ conversation: { ...conversation(), id: "other", title: "other" } }); await opening; });
  assert.equal(h.state().conversation?.id, "other");
  await act(async () => { h.creation.resolve({ conversation: conversation(), warnings: [] }); });
  await act(async () => { h.sent.resolve({ conversation: conversation(), warnings: [] }); assert.equal(await pending, true); });
  assert.equal(h.state().conversation?.id, "other");
  await act(async () => { h.renderer.unmount(); });
});

test("a remote edit arriving before the open reply survives installation of an older window", async () => {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  try {
    const base = conversation();
    const row = { id: "reply", role: "participant" as const, content: "original", createdAt: base.createdAt };
    let opening!: Promise<void>;
    await act(async () => { opening = h.navigation().openConversation(base.id); });
    await act(async () => {
      h.announce({ ...base, revision: 12, messages: [{ ...row, content: "edited on another device" }],
        messageDelta: { tailCount: 1, totalMessages: 1, removedIds: [] } });
      h.opened.resolve({ conversation: { ...base, messages: [row] }, revision: 11 });
      await opening;
    });
    assert.equal(h.state().conversation?.messages[0]?.content, "edited on another device");
    assert.equal(h.state().messagePage?.totalMessages, 1);
  } finally {
    await act(async () => { h.renderer.unmount(); });
  }
});
