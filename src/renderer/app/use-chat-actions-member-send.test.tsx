import assert from "node:assert/strict";
import test from "node:test";
import type { SetStateAction } from "react";
import { act, create } from "react-test-renderer";

import type { ChatMessage, Conversation, ConversationMessagePageInfo, ConversationUpdate, SendChatMessageRequest, StartReviewResult } from "../../shared/types";
import {
  buildOptimisticUserMessage,
  isOptimisticSendContent,
  recordOptimisticMessage,
  withOptimisticMessages
} from "./optimistic-messages";
import type { AppState } from "./app-state";
import { useAppEffects } from "./use-app-effects";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import type { ConversationActions } from "./use-conversation-actions";

const conversation = {
  id: "chat-sessions",
  title: "Login bug",
  kind: "chat",
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  messages: [],
  findings: [],
  metadata: { participants: [{ id: "p-drew", handle: "drew", roleConfigId: "generic-participant", kind: "codex-cli" }] }
};

function harness(answer: (request: SendChatMessageRequest) => Promise<StartReviewResult>) {
  const requests: SendChatMessageRequest[] = [];
  (globalThis as { window?: unknown }).window = {
    consensus: { sendChatMessage: (request: SendChatMessageRequest) => { requests.push(request); return answer(request); } }
  };
  let draft = "the main composer's own draft";
  let error: string | undefined;
  const state = {
    conversation,
    chatMessageDraft: draft,
    progressLogRef: { current: [] },
    setChatMessageDraftForConversation: (_conversationId: string, value: SetStateAction<string>) => {
      draft = typeof value === "function" ? value(draft) : value;
    },
    setConversation: () => undefined,
    setMessagePage: () => undefined,
    setError: (value: string | undefined) => { error = value; },
    setWarnings: () => undefined,
    settings: { providers: [] },
    setSettings: () => undefined
  } as unknown as AppState;
  let actions: ChatActions | undefined;
  function Harness(): null {
    actions = useChatActions(state, {} as ConversationActions);
    return null;
  }
  const renderer = create(<Harness />);
  return { requests, renderer, actions: () => actions!, draft: () => draft, error: () => error };
}

test("a member panel's message goes to exactly that member and leaves the main composer's draft alone", async () => {
  const h = harness(() => Promise.reject(new Error("stop after the request")));
  let sent: boolean | undefined;
  await act(async () => {
    sent = await h.actions().sendChatMessage({ content: "Also check logout", targetParticipantIds: ["p-drew"], skillMentions: [] });
  });
  assert.equal(sent, false);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0]!.targetParticipantIds, ["p-drew"]);
  assert.equal(h.requests[0]!.content, "Also check logout");
  assert.equal(h.requests[0]!.chatThreadRootId, undefined);
  assert.equal(h.draft(), "the main composer's own draft", "neither cleared before the send nor restored over after it failed");
  assert.equal(h.error(), "stop after the request");
  h.renderer.unmount();
});

test("a message from the main composer names no targets", async () => {
  const h = harness(() => Promise.reject(new Error("stop")));
  await act(async () => { await h.actions().sendChatMessage({ content: "Fix the login bug" }); });
  assert.equal("targetParticipantIds" in h.requests[0]!, false);
  h.renderer.unmount();
});

test("the sessions view's main composer writes to the main session by id, from its own draft", async () => {
  let release!: () => void;
  const h = harness(() => new Promise((_resolve, reject) => { release = () => reject(new Error("stop")); }));
  let pending: Promise<boolean> | undefined;
  act(() => { pending = h.actions().sendChatMessage({ content: "@drew please look", targetParticipantIds: ["p-main"], fromMainComposer: true }); });
  assert.deepEqual(h.requests[0]!.targetParticipantIds, ["p-main"], "to the main session whatever the text names");
  assert.equal(h.draft(), "", "the main composer's draft is this message's: cleared while it is sent");
  await act(async () => { release(); await pending; });
  assert.equal(h.draft(), "the main composer's own draft", "and given back when the send failed");
  h.renderer.unmount();
});

test("sending a message shows it immediately in the conversation, passes its messageId, and rolls back on failure", async () => {
  const requests: SendChatMessageRequest[] = [];
  let rejectSend!: (reason: Error) => void;
  (globalThis as { window?: unknown }).window = {
    consensus: {
      sendChatMessage: (request: SendChatMessageRequest) => {
        requests.push(request);
        return new Promise<StartReviewResult>((_resolve, reject) => { rejectSend = reject; });
      }
    }
  };
  let currentConversation: any = { ...conversation, messages: [] };
  const optimisticMessagesRef = { current: new Map() };
  const state = {
    get conversation() { return currentConversation; },
    chatMessageDraft: "instant message",
    progressLogRef: { current: [] },
    optimisticMessagesRef,
    setChatMessageDraftForConversation: () => undefined,
    setConversation: (update: SetStateAction<any>) => {
      currentConversation = typeof update === "function" ? update(currentConversation) : update;
    },
    setMessagePage: () => undefined,
    setError: () => undefined,
    setWarnings: () => undefined,
    settings: { providers: [] },
    setSettings: () => undefined
  } as unknown as AppState;
  let actions: ChatActions | undefined;
  function Harness(): null {
    actions = useChatActions(state, {} as ConversationActions);
    return null;
  }
  const renderer = create(<Harness />);
  let pending!: Promise<boolean>;
  act(() => { pending = actions!.sendChatMessage({ content: "instant message", fromMainComposer: true }); });
  assert.equal(currentConversation.messages.length, 1, "user message renders before IPC resolves");
  assert.equal(currentConversation.messages[0].content, "instant message");
  assert.equal(currentConversation.messages[0].id, requests[0]!.messageId, "IPC receives the same messageId for reconciliation");
  assert.equal(optimisticMessagesRef.current.get(conversation.id)?.length, 1);

  await act(async () => { rejectSend(new Error("failed")); assert.equal(await pending, false); });
  assert.equal(currentConversation.messages.length, 0, "optimistic bubble rolls back when send fails");
  assert.equal(optimisticMessagesRef.current.size, 0);
  renderer.unmount();
});

test("useAppEffects keeps an in-flight optimistic bubble at the end and preserves 80-of-81 pagination across deltas and snapshots", () => {
  const persisted: ChatMessage[] = Array.from({ length: 80 }, (_, index) => ({
    id: `m-${index + 2}`,
    role: "user",
    content: `msg ${index + 2}`,
    createdAt: new Date(Date.parse("2026-12-01T10:00:00.000Z") + index * 1000).toISOString(),
    status: "done"
  }));
  const optimisticMessagesRef = { current: new Map<string, ChatMessage[]>() };
  const optimistic = buildOptimisticUserMessage({ id: "opt-1", content: "in flight" });
  recordOptimisticMessage(optimisticMessagesRef.current, conversation.id, optimistic);

  let currentConversation: Conversation = withOptimisticMessages(
    { ...conversation, messages: persisted } as unknown as Conversation,
    optimisticMessagesRef.current.get(conversation.id)
  );
  let currentPage: ConversationMessagePageInfo | undefined = {
    totalMessages: 81,
    hasMoreBefore: true,
    oldestSequence: 1,
    newestSequence: 80
  };
  let onUpdated: ((update: ConversationUpdate) => void) | undefined;
  const noop = () => undefined;
  (globalThis as { document?: unknown }).document = {
    visibilityState: "visible",
    hasFocus: () => true,
    addEventListener: noop,
    removeEventListener: noop,
    documentElement: { classList: { toggle: noop, remove: noop } }
  };
  (globalThis as { window?: unknown }).window = {
    localStorage: { setItem: noop, getItem: () => null },
    addEventListener: noop,
    removeEventListener: noop,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: noop,
    setTimeout: () => 0,
    clearTimeout: noop,
    consensus: {
      onConversationDeleted: () => noop,
      onReviewProgress: () => noop,
      onConversationUpdated: (listener: (update: ConversationUpdate) => void) => {
        onUpdated = listener;
        return noop;
      }
    }
  };
  const makeState = (): AppState => ({
    conversation: currentConversation,
    setConversation: (next: SetStateAction<Conversation | undefined>) => {
      currentConversation = (typeof next === "function" ? next(currentConversation) : next) as Conversation;
    },
    messagePage: currentPage,
    setMessagePage: (next: SetStateAction<ConversationMessagePageInfo | undefined>) => {
      currentPage = typeof next === "function" ? next(currentPage) : next;
    },
    optimisticMessagesRef,
    summaries: [],
    setSummaries: noop,
    progressLogRef: { current: [] },
    setProgressLog: noop,
    activityRevisionByConversationRef: { current: {} },
    setUnreadConversationIds: noop,
    lastViewedAtRef: { current: {} },
    railViewRef: { current: "chats" },
    sidebarCollapsed: false,
    clearChatMessageDraft: noop,
    setSelectedThreadId: noop,
    setFocusedThreadId: noop,
    setChatAddParticipantDraft: noop,
    setSelectedChatParticipantConfigIds: noop,
    settings: { providers: [], chatParticipantConfigs: [] }
  } as unknown as AppState);

  function Harness(): null {
    useAppEffects(makeState(), async () => undefined, async () => undefined);
    return null;
  }

  let renderer!: ReturnType<typeof create>;
  act(() => { renderer = create(<Harness />); });
  assert.equal(currentConversation.messages.length, 81, "80 persisted + 1 optimistic bubble rendered");
  assert.equal(currentPage?.hasMoreBefore, true, "mounted pagination effect ignores uncommitted optimistic bubbles");

  const deltaUpdate: ConversationUpdate = {
    ...conversation,
    messages: persisted,
    messageDelta: { tailCount: 80, totalMessages: 81, removedIds: [] }
  } as unknown as ConversationUpdate;
  act(() => {
    onUpdated!(deltaUpdate);
    renderer.update(<Harness />);
  });
  assert.equal(currentConversation.messages.at(-1)?.id, "opt-1", "optimistic bubble stays at the end, never above the delta tail");
  assert.equal(currentPage?.hasMoreBefore, true, "pagination stays anchored to persisted 80-of-81 count");
  assert.equal(optimisticMessagesRef.current.get(conversation.id)?.length, 1, "not pruned until backend payload includes its id");

  // A subsequent full snapshot before commit still keeps opt-1 until the backend includes it.
  const fullUpdate = { ...conversation, messages: [...persisted] } as unknown as ConversationUpdate;
  act(() => {
    onUpdated!(fullUpdate);
    renderer.update(<Harness />);
  });
  assert.equal(currentConversation.messages.at(-1)?.id, "opt-1");
  renderer.unmount();

  // Image-only sends and fenced-code /compact commands do not render optimistic bubbles.
  assert.equal(isOptimisticSendContent("", true, false, false), false);
  assert.equal(isOptimisticSendContent("```\ncode\n```\n@claude /compact", false, false, false), false);
});
