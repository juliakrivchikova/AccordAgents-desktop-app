import assert from "node:assert/strict";
import test from "node:test";
import type { SetStateAction } from "react";
import { act, create } from "react-test-renderer";

import type { Conversation } from "../../shared/types";
import { useAppState, type AppState } from "./app-state";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import { draftKey, isEmptyDraftList, setStoredDraft, storedDraft } from "./composer-draft-store";
import { NEW_CHAT_FOLDER_KEY, type NewChatFolder } from "./new-chat-draft";
import { useChatComposerImages, type PendingChatImage } from "../components/chat/use-chat-composer-images";
import { useConversationActions, type ConversationActions } from "./use-conversation-actions";
import { DEFAULT_SETTINGS } from "./constants";

function chat(id: string): Conversation {
  return {
    id,
    title: id,
    kind: "chat",
    createdAt: "2026-10-17T00:00:00.000Z",
    updatedAt: "2026-10-17T00:00:00.000Z",
    messages: [],
    findings: [],
    metadata: {}
  } as unknown as Conversation;
}

function installMemoryLocalStorage(): void {
  const values = new Map<string, string>();
  (globalThis as any).window = {
    ...((globalThis as any).window ?? {}),
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)); },
      removeItem: (key: string) => { values.delete(key); }
    }
  };
}

test("each chat keeps its own unsent text while the User switches between chats", () => {
  installMemoryLocalStorage();
  let state: AppState | undefined;
  function Harness(): null {
    state = useAppState();
    return null;
  }
  const renderer = create(<Harness />);
  const current = (): AppState => {
    assert.ok(state);
    return state;
  };

  act(() => { current().setConversation(chat("chat-a")); });
  act(() => { current().setChatMessageDraft("typed in A"); });
  assert.equal(current().chatMessageDraft, "typed in A");

  act(() => { current().setConversation(chat("chat-b")); });
  assert.equal(current().chatMessageDraft, "", "another chat starts empty");
  act(() => { current().setChatMessageDraft((value) => value + "typed in B"); });

  act(() => { current().setConversation(chat("chat-a")); });
  assert.equal(current().chatMessageDraft, "typed in A", "coming back shows the text typed there");
  act(() => { current().setChatComposerFileMentions([{ path: "src/a.ts" }]); });
  act(() => { current().setConversation(chat("chat-b")); });
  assert.deepEqual(current().chatComposerFileMentions, [], "another chat has none of A's picks");
  act(() => { current().setConversation(chat("chat-a")); });
  assert.deepEqual(current().chatComposerFileMentions, [{ path: "src/a.ts" }], "A's picks come back with its text");

  act(() => { current().setConversation(undefined); });
  assert.equal(current().chatMessageDraft, "", "no open chat has no draft");
  act(() => { current().setChatMessageDraft("typed with no chat open"); });

  act(() => { current().setConversation(chat("chat-b")); });
  assert.equal(current().chatMessageDraft, "typed in B", "text typed with no chat open never lands in a chat");

  act(() => { current().setChatMessageDraftForConversation("chat-a", "set for A while B is open"); });
  act(() => { current().setChatComposerSkillMentions([{ frontmatterName: "review-skill" } as never]); });
  assert.equal(current().chatMessageDraft, "typed in B");
  assert.equal(current().chatComposerSkillMentions.length, 1);
  act(() => { current().clearChatMessageDraft("chat-b"); });
  assert.equal(current().chatMessageDraft, "");
  assert.equal(current().chatComposerSkillMentions.length, 0, "deleting a chat forgets its picks too");
  act(() => { current().setConversation(chat("chat-a")); });
  assert.equal(current().chatMessageDraft, "set for A while B is open");
  act(() => { current().setQuestion("typed on New chat"); });
  renderer.unmount();

  // The window drawn again (another screen, the app opened again): every
  // draft is where it was typed.
  state = undefined;
  const again = create(<Harness />);
  act(() => { current().setConversation(chat("chat-a")); });
  assert.equal(current().chatMessageDraft, "set for A while B is open");
  assert.deepEqual(current().chatComposerFileMentions, [{ path: "src/a.ts" }]);
  assert.equal(current().question, "typed on New chat");
  again.unmount();
});

test("a failed send restores the draft into the chat it was typed in, not the chat open now", async () => {
  let rejectSend: ((reason: Error) => void) | undefined;
  (globalThis as any).window = {
    consensus: {
      sendChatMessage: () => new Promise((_, reject) => {
        rejectSend = reject;
      })
    }
  };
  const drafts: Record<string, string> = { "chat-a": "typed in A" };
  const state = {
    conversation: chat("chat-a"),
    get chatMessageDraft() { return drafts[state.conversation.id] ?? ""; },
    progressLogRef: { current: [] },
    setChatMessageDraft: () => { throw new Error("send must name the chat it clears or restores"); },
    setChatMessageDraftForConversation: (conversationId: string, value: SetStateAction<string>) => {
      const previous = drafts[conversationId] ?? "";
      drafts[conversationId] = typeof value === "function" ? value(previous) : value;
    },
    setConversation: () => undefined,
    setError: () => undefined,
    setWarnings: () => undefined
  } as unknown as AppState & { conversation: { id: string } };
  let actions: ChatActions | undefined;
  function Harness(): null {
    actions = useChatActions(state, {} as ConversationActions);
    return null;
  }
  const renderer = create(<Harness />);
  let sendPromise: Promise<boolean> | undefined;
  act(() => {
    sendPromise = actions?.sendChatMessage();
  });
  assert.equal(drafts["chat-a"], "");

  (state as { conversation: unknown }).conversation = chat("chat-b");
  rejectSend?.(new Error("Claude Code was not detected."));
  await act(async () => {
    await sendPromise;
  });

  assert.equal(drafts["chat-a"], "typed in A");
  assert.equal(drafts["chat-b"] ?? "", "", "the chat opened meanwhile must not receive A's text");
  renderer.unmount();
});

test("a picture removed in one thread's composer leaves another thread's draft alone after the switch", () => {
  // Codex review, 2026-11-30: with equal picture counts the composer kept the
  // first thread's setter, and a picture pasted in B went to A.
  const picture = (id: string): PendingChatImage => ({ id, filename: `${id}.png`, mimeType: "image/png", sizeBytes: 1, dataBase64: "AA==", status: "ready" });
  setStoredDraft(draftKey("images", "thread:c:a"), [picture("a")], [] as PendingChatImage[], isEmptyDraftList);
  setStoredDraft(draftKey("images", "thread:c:b"), [picture("b")], [] as PendingChatImage[], isEmptyDraftList);
  let images: ReturnType<typeof useChatComposerImages> | undefined;
  function Harness(props: { composer: string }): null {
    images = useChatComposerImages(props.composer);
    return null;
  }
  const renderer = create(<Harness composer="thread:c:a" />);
  act(() => { renderer.update(<Harness composer="thread:c:b" />); });
  act(() => { images?.removePendingImage("b"); });
  assert.deepEqual(storedDraft(draftKey("images", "thread:c:b"), [] as PendingChatImage[]), []);
  assert.deepEqual(storedDraft(draftKey("images", "thread:c:a"), [] as PendingChatImage[]).map((image) => image.id), ["a"]);
  renderer.unmount();
});

const MAIN = "__new-chat-main-session__";

/** App's state and its New chat actions over a bridge that opens each chat in
 *  a folder of its own name and answers every folder with its branch. */
function newChatHarness() {
  installMemoryLocalStorage();
  Object.assign((globalThis as any).window, {
    setTimeout,
    consensus: {
      getSettings: async () => ({ ...DEFAULT_SETTINGS, lastRepoPath: "/remembered" }),
      detectAgents: async () => [],
      listConversations: async () => [],
      inspectRepo: async (path: string) => ({ repoPath: path, isRepo: true, currentBranch: `main-of-${path}`, branches: [], statusLines: [] }),
      updateLastRepoPath: async () => undefined,
      openConversation: async (id: string) => ({ conversation: { ...chat(id), repoPath: `/${id}` } })
    }
  });
  (globalThis as any).requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0);
  let state: AppState | undefined;
  let actions: ConversationActions | undefined;
  const Harness = (): null => {
    state = useAppState();
    actions = useConversationActions(state);
    return null;
  };
  return {
    Harness,
    state: (): AppState => { assert.ok(state); return state; },
    /** Opens a chat, then comes back through New chat. */
    away: async (chatId: string) => {
      await act(async () => { await actions?.openConversation(chatId); });
      assert.equal(state?.conversation?.id, chatId);
      await act(async () => { await actions?.newChatSession(); });
    },
    act: async (step: (state: AppState, actions: ConversationActions) => unknown) => {
      await act(async () => { await step(state!, actions!); });
    }
  };
}

test("New chat comes back in its own folder and branch with what was chosen on it; with nothing unsent, in the open chat's", async () => {
  const h = newChatHarness();
  const renderer = create(<h.Harness />);
  await h.act((state) => { state.setQuestion(""); });

  // She picks a folder and the main session's provider, model, effort and mode.
  await h.act((state, actions) => {
    actions.chooseNewChatFolder("/a");
    state.setNewChatMainSessionProvider({ kind: "claude-code" });
    state.setSelectedChatParticipantRuntimeOverrides({ [MAIN]: { model: "haiku", reasoningEffort: "low", agentMode: "plan" } });
    state.setNewChatMainSessionOverrideFor("claude-code\u0000");
  });
  await h.away("chat-b");
  assert.equal(h.state().repoPath, "/a", "not the open chat's folder");
  assert.equal(h.state().repoInfo?.currentBranch, "main-of-/a", "that folder's branch");
  assert.deepEqual(h.state().newChatMainSessionProvider, { kind: "claude-code" });
  assert.deepEqual(h.state().selectedChatParticipantRuntimeOverrides[MAIN], { model: "haiku", reasoningEffort: "low", agentMode: "plan" });
  assert.equal(h.state().newChatMainSessionOverrideFor, "claude-code\u0000");

  // Without a folder is a choice too.
  await h.act((_state, actions) => { actions.chooseNewChatFolder(""); });
  await h.away("chat-b");
  assert.equal(h.state().repoPath, "");

  // Nothing chosen and nothing unsent: the open chat's folder, as before.
  await h.act((state) => {
    state.setNewChatFolder(undefined);
    state.setNewChatMainSessionProvider(undefined);
    state.setSelectedChatParticipantRuntimeOverrides({});
  });
  await h.away("chat-b");
  assert.equal(h.state().repoPath, "/chat-b");

  // Text typed there keeps that folder when she comes back from another chat.
  await h.act((state) => { state.setQuestion("fix the login"); });
  await h.away("chat-c");
  assert.equal(h.state().repoPath, "/chat-b");

  // A project's New chat with nothing unsent replaces an earlier folder pick and is no choice to keep.
  await h.act((_state, actions) => { actions.chooseNewChatFolder("/a"); });
  await h.act((state) => { state.setQuestion(""); });
  await h.act((_state, actions) => actions.newProjectSession("/project"));
  assert.equal(h.state().repoPath, "/project");
  await h.away("chat-c");
  assert.equal(h.state().repoPath, "/chat-c");

  // A branch switched there keeps its folder with nothing unsent.
  await h.act((_state, actions) => { actions.keepNewChatBranch(); });
  await h.away("chat-b");
  assert.equal(h.state().repoPath, "/chat-c");
  renderer.unmount();
});

test("after the app opens again New chat has its folder, even without one, and what was chosen on it", async () => {
  const h = newChatHarness();
  let renderer = create(<h.Harness />);
  await h.act((state, actions) => {
    actions.chooseNewChatFolder("/a");
    state.setNewChatMainSessionProvider({ kind: "codex-cli" });
    state.setSelectedChatParticipantRuntimeOverrides({ [MAIN]: { reasoningEffort: "high" } });
  });
  renderer.unmount();

  renderer = create(<h.Harness />);
  await h.act((_state, actions) => actions.refreshAll());
  assert.equal(h.state().repoPath, "/a", "not the remembered folder");
  assert.equal(h.state().repoInfo?.currentBranch, "main-of-/a");
  assert.deepEqual(h.state().newChatMainSessionProvider, { kind: "codex-cli" });
  assert.deepEqual(h.state().selectedChatParticipantRuntimeOverrides[MAIN], { reasoningEffort: "high" });

  await h.act((_state, actions) => { actions.chooseNewChatFolder(""); });
  renderer.unmount();
  renderer = create(<h.Harness />);
  await h.act((_state, actions) => actions.refreshAll());
  assert.equal(h.state().repoPath, "", "without a folder, as she left it");
  renderer.unmount();

  // Drafts that load after the window is drawn: the folder is read as the
  // app settles, not only when it is first drawn.
  setStoredDraft<NewChatFolder | undefined>(NEW_CHAT_FOLDER_KEY, undefined, undefined, (value) => value === undefined);
  renderer = create(<h.Harness />);
  await h.act(() => { setStoredDraft<NewChatFolder | undefined>(NEW_CHAT_FOLDER_KEY, { repoPath: "/late" }, undefined, (value) => value === undefined); });
  await h.act((_state, actions) => actions.refreshAll());
  assert.equal(h.state().repoPath, "/late");
  renderer.unmount();
});
