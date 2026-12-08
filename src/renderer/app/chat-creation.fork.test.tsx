import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react-test-renderer";
import type { Conversation } from "../../shared/types";
import { toast } from "sonner";
import { takeComposerFocusRequest } from "./composer-focus-request";
import { upsertConversationSummary } from "./conversation-summaries";
import { conversation, harness } from "./chat-creation.test-helpers";

// Without a Toaster on screen, sonner keeps every notice until it is dismissed by id.
function clearNotices(): void {
  for (const item of toast.getToasts()) toast.dismiss(item.id);
}

// Fork to new chat takes up to a second or so to make its chat. What she
// opened meanwhile is her later choice: the fork does not replace it nor take
// its keyboard; it is listed and a notice offers to open it. Driven through
// the app's own navigation (sidebar, Settings, Back), as App.tsx
// wires it.
async function forkHarness() {
  globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(0), 0) as unknown as number;
  const h = await harness();
  const chat = (id: string): Conversation => ({ ...conversation(), id, title: id });
  const fork: Conversation = { ...chat("fork"), title: "source (fork)" };
  Object.assign(window.consensus, {
    openConversation: async (id: string) => ({ conversation: id === "fork" ? fork : chat(id) }),
    listConversations: async () => upsertConversationSummary([], fork)
  });
  await act(async () => { await h.navigation().openConversation("source"); });
  assert.equal(h.state().conversation?.id, "source");
  clearNotices();
  // Nothing left over from an earlier test.
  takeComposerFocusRequest("fork");
  let pending!: Promise<boolean>;
  const startFork = async () => {
    await act(async () => {
      pending = h.actions().forkChatParticipantToNewChat("member", { openChat: (id) => h.appNavigation().openChat(id) });
    });
  };
  const finishFork = async (outcome: "made" | "refused" = "made") => {
    await act(async () => {
      if (outcome === "made") h.creation.resolve({ conversation: fork, warnings: [] });
      else h.creation.reject(new Error("@member cannot be forked to a new chat: Codex CLI requires sign-in."));
      await pending;
    });
    return pending;
  };
  // What it says once made or refused (the "Forking…" notice is checked elsewhere).
  const notices = () => toast.getToasts().filter((item) => "title" in item && (item as { type?: string }).type !== "loading").map((item) => ({
    type: (item as { type?: string }).type, title: (item as { title?: unknown }).title,
    action: (item as { action?: { label?: unknown } }).action?.label
  }));
  const clickOpen = async () => {
    const notice = toast.getToasts().find((item) => "title" in item && item.title === "Forked to a new chat: source (fork)") as { action?: { onClick: (event: unknown) => void } } | undefined;
    assert.ok(notice?.action, "the notice offers Open");
    // A click on Open puts the keyboard on the notice's button; sonner would
    // hand it back to what had it before once the notice goes, over the
    // fork's composer. Open lets go of it first.
    const toaster = document.createElement("ol");
    toaster.dataset.sonnerToaster = "true";
    const button = document.createElement("button");
    toaster.append(button);
    document.body.append(toaster);
    button.focus();
    assert.equal(document.activeElement, button);
    await act(async () => { notice.action!.onClick({}); await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.notEqual(document.activeElement, button, "the notice's button lets go of the keyboard");
    toaster.remove();
  };
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { h, fork, startFork, finishFork, notices, clickOpen, settle };
}

test("a fork made after she opened another chat leaves that chat on screen with its keyboard, lists the fork and offers to open it", async () => {
  const f = await forkHarness();
  await f.startFork();
  await act(async () => { f.h.appNavigation().openChat("other"); });
  await f.settle();
  assert.equal(await f.finishFork(), true);
  assert.equal(f.h.state().conversation?.id, "other", "the chat she opened stays");
  assert.equal(f.h.state().railView, "chats");
  assert.equal(f.h.state().startingChatRef.current, false, "a new chat may start");
  assert.equal(takeComposerFocusRequest("fork"), undefined, "the fork's composer is not asked to take the keyboard");
  assert.ok(f.h.state().summaries.some((summary) => summary.id === "fork"), "the fork is listed");
  assert.deepEqual(f.notices(), [{ type: "success", title: "Forked to a new chat: source (fork)", action: "Open" }]);
  // Open, from the notice: the fork opens with its keyboard, as the sidebar opens a chat.
  await f.clickOpen();
  assert.equal(f.h.state().conversation?.id, "fork");
  assert.ok(takeComposerFocusRequest("fork"));
  clearNotices();
  await act(async () => { f.h.renderer.unmount(); });
});

test("a fork made after she went to New chat or Settings leaves her there; Open takes her to it", async () => {
  for (const leave of ["new chat", "settings"] as const) {
    const f = await forkHarness();
    await f.startFork();
    await act(async () => {
      if (leave === "new chat") await f.h.navigation().newChatSession();
      else f.h.appNavigation().openSettingsSection("general");
    });
    await f.settle();
    assert.equal(await f.finishFork(), true, leave);
    assert.equal(f.h.state().railView, leave === "new chat" ? "chats" : leave, leave);
    assert.equal(f.h.state().conversation?.id, leave === "new chat" ? undefined : "source", leave);
    assert.equal(takeComposerFocusRequest("fork"), undefined, leave);
    assert.deepEqual(f.notices(), [{ type: "success", title: "Forked to a new chat: source (fork)", action: "Open" }], leave);
    await f.clickOpen();
    assert.deepEqual({ railView: f.h.state().railView, open: f.h.state().conversation?.id, keyboard: Boolean(takeComposerFocusRequest("fork")) },
      { railView: "chats", open: "fork", keyboard: true }, `${leave}: Open shows the fork in Chats with its keyboard`);
    clearNotices();
    await act(async () => { f.h.renderer.unmount(); });
  }
});

test("Open on a fork's notice never leaves its keyboard request behind for a later visit", async () => {
  const f = await forkHarness();
  await f.startFork();
  await act(async () => { f.h.appNavigation().openChat("other"); });
  await f.settle();
  await f.finishFork();
  // Open, then another chat before the fork has loaded: the fork's request goes.
  const notice = toast.getToasts().find((item) => "title" in item && item.title === "Forked to a new chat: source (fork)") as { action: { onClick: (event: unknown) => void } };
  await act(async () => {
    notice.action.onClick({});
    f.h.appNavigation().openChat("third");
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(f.h.state().conversation?.id, "third");
  assert.equal(takeComposerFocusRequest("fork"), undefined, "dropped when another chat opened");
  clearNotices();
  await act(async () => { f.h.renderer.unmount(); });
});

test("a fork she stayed for opens with its keyboard, also after Settings and back, or a click on her chat", async () => {
  for (const meanwhile of ["nothing", "Settings and back", "the same chat clicked"] as const) {
    const f = await forkHarness();
    await f.startFork();
    const nav = () => f.h.appNavigation();
    if (meanwhile === "Settings and back") {
      await act(async () => { nav().openSettingsSection("general"); });
      await act(async () => { nav().returnToChats(); });
    }
    if (meanwhile === "the same chat clicked") await act(async () => { nav().openChat("source"); });
    await f.settle();
    assert.equal(f.h.state().conversation?.id, "source", `${meanwhile}: back on her chat`);
    assert.equal(await f.finishFork(), true, meanwhile);
    assert.equal(f.h.state().conversation?.id, "fork", meanwhile);
    assert.equal(f.h.state().railView, "chats", meanwhile);
    assert.ok(takeComposerFocusRequest("fork"), meanwhile);
    assert.deepEqual(f.notices(), [], `${meanwhile}: no notice, the chat itself is on screen`);
    await act(async () => { f.h.renderer.unmount(); });
  }
});

test("a chat she made herself is not unread: New chat, a fork she stayed for, and one made after she left; what comes after still is", async () => {
  // New chat: the app announces the chat while it is made, before it is on screen.
  const h = await harness();
  const made = conversation();
  let pending!: Promise<boolean>;
  await act(async () => { pending = h.actions().startChat(); });
  await act(async () => { h.announce(made); });
  await act(async () => { h.creation.resolve({ conversation: made, warnings: [] }); });
  const sent = { ...made, updatedAt: "2026-09-13T00:00:01.000Z" };
  await act(async () => { h.announce(sent); h.sent.resolve({ conversation: sent, warnings: [] }); assert.equal(await pending, true); });
  assert.equal(h.state().conversation?.id, "created");
  // She goes elsewhere: her own chat has no dot.
  await act(async () => { h.state().setConversation({ ...conversation(), id: "elsewhere" }); });
  assert.equal(h.state().unreadConversationIds.has("created"), false, "New chat: nothing in it she has not seen");
  // A member's reply after she left is news.
  await act(async () => { h.announce({ ...made, updatedAt: "2026-09-13T00:00:09.000Z" }); });
  assert.equal(h.state().unreadConversationIds.has("created"), true, "a reply after she left");
  await act(async () => { h.renderer.unmount(); });

  for (const stayed of [true, false]) {
    const f = await forkHarness();
    await f.startFork();
    if (!stayed) {
      await act(async () => { f.h.appNavigation().openChat("other"); });
      await f.settle();
    }
    // Announced while it is made, before she could have opened it.
    await act(async () => { f.h.announce(f.fork); });
    assert.equal(await f.finishFork(), true);
    // Announced again once made (the server's copy of it, the same moment).
    await act(async () => { f.h.announce(f.fork); });
    await act(async () => { f.h.appNavigation().openChat("third"); });
    await f.settle();
    assert.equal(f.h.state().conversation?.id, "third");
    assert.equal(f.h.state().unreadConversationIds.has("fork"), false, stayed ? "a fork she stayed for" : "a fork made after she left");
    await act(async () => { f.h.announce({ ...f.fork, updatedAt: "2026-09-13T00:00:09.000Z" }); });
    assert.equal(f.h.state().unreadConversationIds.has("fork"), true, `${stayed ? "stayed" : "left"}: what comes after is news`);
    clearNotices();
    await act(async () => { f.h.renderer.unmount(); });
  }
});

test("a fork refused after she went elsewhere says so by a notice, not in the chat she opened", async () => {
  const f = await forkHarness();
  await f.startFork();
  await act(async () => { f.h.appNavigation().openChat("other"); });
  await f.settle();
  assert.equal(await f.finishFork("refused"), false);
  assert.equal(f.h.state().conversation?.id, "other");
  assert.equal(f.h.state().error, undefined);
  assert.equal(f.h.state().startingChatRef.current, false);
  assert.deepEqual(f.notices(), [{ type: "error", title: "@member cannot be forked to a new chat: Codex CLI requires sign-in.", action: undefined }]);
  clearNotices();
  await act(async () => { f.h.renderer.unmount(); });
  // Stayed: in the chat's error, as before.
  const g = await forkHarness();
  await g.startFork();
  assert.equal(await g.finishFork("refused"), false);
  assert.equal(g.h.state().conversation?.id, "source");
  assert.match(String(g.h.state().error), /cannot be forked to a new chat/);
  assert.deepEqual(g.notices(), []);
  await act(async () => { g.h.renderer.unmount(); });
});
