import assert from "node:assert/strict";
import test from "node:test";
import type { SetStateAction } from "react";
import { act, create } from "react-test-renderer";

import type { Conversation } from "../../shared/types";
import { useAppState, type AppState } from "./app-state";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import { draftKey, isEmptyDraftList, setStoredDraft, storedDraft } from "./composer-draft-store";
import { useChatComposerImages, type PendingChatImage } from "../components/chat/use-chat-composer-images";
import type { ConversationActions } from "./use-conversation-actions";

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
