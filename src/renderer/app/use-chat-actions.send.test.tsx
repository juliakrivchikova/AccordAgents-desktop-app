import assert from "node:assert/strict";
import test from "node:test";
import type { SetStateAction } from "react";
import { act, create } from "react-test-renderer";
import { toast } from "sonner";
import type { AppState } from "./app-state";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import { LOADING_NOTICE_DELAY_MS as FORK_NOTICE_DELAY_MS } from "./later-loading-notice";
import { takeComposerFocusRequest } from "./composer-focus-request";
import type { ConversationActions } from "./use-conversation-actions";
import { readyAgent, settings } from "./use-chat-actions.test-helpers";

test("existing chat send clears immediately and restores the composer draft on failure", async () => {
  let rejectSend: ((reason: Error) => void) | undefined;
  (globalThis as any).window = {
    consensus: {
      sendChatMessage: () => new Promise((_, reject) => {
        rejectSend = reject;
      })
    }
  };
  let draft = "draft must survive unavailable provider";
  let error: string | undefined;
  const state = {
    conversation: {
      id: "conversation-1",
      title: "Existing chat",
      kind: "chat",
      createdAt: "2026-07-13T00:00:00.000Z",
      updatedAt: "2026-07-13T00:00:00.000Z",
      messages: [],
      findings: [],
      metadata: {}
    },
    chatMessageDraft: draft,
    progressLogRef: { current: [] },
    setChatMessageDraft: (value: SetStateAction<string>) => {
      draft = typeof value === "function" ? value(draft) : value;
      state.chatMessageDraft = draft;
    },
    setChatMessageDraftForConversation: (conversationId: string, value: SetStateAction<string>) => {
      assert.equal(conversationId, "conversation-1");
      state.setChatMessageDraft(value);
    },
    setConversation: () => undefined,
    setError: (value: string | undefined) => { error = value; },
    setWarnings: () => undefined
  } as unknown as AppState;
  const conversationActions = {} as ConversationActions;
  let actions: ChatActions | undefined;

  function Harness(): null {
    actions = useChatActions(state, conversationActions);
    return null;
  }

  const renderer = create(<Harness />);
  let sendPromise: Promise<boolean> | undefined;
  let sent: boolean | undefined;
  act(() => {
    sendPromise = actions?.sendChatMessage();
  });

  assert.equal(draft, "", "the sent draft should clear before the send IPC resolves");

  rejectSend?.(new Error("Claude Code was not detected."));
  await act(async () => {
    sent = await sendPromise;
  });

  assert.equal(sent, false);
  assert.equal(draft, "draft must survive unavailable provider");
  assert.equal(error, "Claude Code was not detected.");

  draft = "second draft";
  state.chatMessageDraft = draft;
  act(() => {
    sendPromise = actions?.sendChatMessage();
  });
  state.setChatMessageDraft("new text typed while sending");
  rejectSend?.(new Error("Claude Code was not detected."));
  await act(async () => {
    sent = await sendPromise;
  });

  assert.equal(sent, false);
  assert.equal(draft, "new text typed while sending", "a failed send must not overwrite a newer draft");

  // After async dictation, the draft store already holds the merged text even
  // though state.chatMessageDraft in the closure is still the pre-dictation text.
  draft = "stale prefix dictated tail";
  state.chatMessageDraft = "stale prefix";
  act(() => {
    sendPromise = actions?.sendChatMessage({ content: "stale prefix dictated tail", fromMainComposer: true });
  });
  assert.equal(draft, "");
  rejectSend?.(new Error("Claude Code was not detected."));
  await act(async () => {
    sent = await sendPromise;
  });
  assert.equal(sent, false);
  assert.equal(draft, "stale prefix dictated tail");
  renderer.unmount();
});

test("startChat uses content override when provided and restores it if creation fails", async () => {
  let createdTitle: string | undefined;
  let sentContent: string | undefined;
  (globalThis as any).window = {
    consensus: {
      createChatConversation: async (request: { title: string }) => {
        createdTitle = request.title;
        return {
          conversation: {
            id: "created-1", title: request.title, kind: "chat",
            createdAt: "2026-07-13T00:00:00.000Z", updatedAt: "2026-07-13T00:00:00.000Z",
            messages: [], findings: [], metadata: {}
          },
          warnings: []
        };
      },
      sendChatMessage: async (request: { content: string }) => {
        sentContent = request.content;
        throw new Error("send failed");
      },
      setChatArchived: async () => ({
        id: "created-1", title: "x", kind: "chat",
        createdAt: "2026-07-13T00:00:00.000Z", updatedAt: "2026-07-13T00:00:00.000Z",
        messages: [], findings: [], metadata: { archived: true }
      })
    }
  };
  let question = "";
  const state = {
    question,
    agents: [readyAgent("claude-code")],
    settings: settings(),
    selectedChatParticipantConfigIds: new Set<string>(),
    selectedChatParticipantRuntimeOverrides: {},
    startingChatRef: { current: false },
    chatCreationRef: { current: undefined },
    openConversationRequestRef: { current: 0 },
    openConversationTargetRef: { current: undefined },
    optimisticMessagesRef: { current: new Map() },
    progressLogRef: { current: [] },
    lastViewedAtRef: { current: {} },
    railViewRef: { current: "chats" },
    repoPath: "",
    setQuestion: (value: string) => { question = value; },
    setConversation: () => undefined,
    setUnreadConversationIds: () => undefined,
    setError: () => undefined,
    setWarnings: () => undefined,
    setCurrentRunId: () => undefined,
    setBusy: () => undefined
  } as unknown as AppState;
  let actions: ChatActions | undefined;
  function Harness(): null {
    actions = useChatActions(state, {
      refreshAgents: async () => [readyAgent("claude-code")],
      refreshConversations: async () => undefined
    } as unknown as ConversationActions);
    return null;
  }
  const renderer = create(<Harness />);
  let started: boolean | undefined;
  await act(async () => {
    started = await actions?.startChat({ content: "Voice prompt for new chat" });
  });
  assert.equal(started, false);
  assert.equal(createdTitle, "Voice prompt for new chat");
  assert.equal(sentContent, "Voice prompt for new chat");
  assert.equal(question, "Voice prompt for new chat");
  renderer.unmount();
});

test("Fork to new chat says it is on its way when making the chat takes a moment, and takes that away once it opens or fails", async () => {
  // sonner removes a dismissed toast on the next frame.
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= (callback: () => void) => setTimeout(callback, 0);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const shown = () => toast.getToasts().filter((item) => "title" in item && item.title === "Forking to a new chat…").length;
  let makeChat: () => Promise<unknown> = async () => ({ conversation: { id: "fork-1" }, warnings: [] });
  (globalThis as any).window = { consensus: { createChatConversation: () => makeChat() } };
  let error: string | undefined;
  const opened: string[] = [];
  let openWhileForking: () => void = () => undefined;
  const state = {
    conversation: { id: "source", kind: "chat", metadata: { participants: [] }, messages: [] },
    startingChatRef: { current: false },
    openConversationRequestRef: { current: 0 },
    openConversationTargetRef: { current: "source" },
    railViewRef: { current: "chats" },
    lastViewedAtRef: { current: {} },
    setUnreadConversationIds: () => undefined,
    setError: (value: string | undefined) => { error = value; },
    setSummaries: () => undefined,
    setRailView: () => undefined
  } as unknown as AppState;
  let actions: ChatActions | undefined;
  function Harness(): null {
    actions = useChatActions(state, {
      openConversation: async (id: string) => { state.openConversationRequestRef.current += 1; opened.push(id); openWhileForking(); },
      refreshConversations: async () => undefined
    } as unknown as ConversationActions);
    return null;
  }
  const renderer = create(<Harness />);

  // At once: nothing flashes by; the new chat's composer is asked to take the keyboard.
  await act(async () => { assert.equal(await actions!.forkChatParticipantToNewChat("member"), true); });
  await sleep(FORK_NOTICE_DELAY_MS + 50);
  assert.equal(shown(), 0, "a fork that opens at once says nothing");
  assert.deepEqual(opened, ["fork-1"]);
  assert.equal(takeComposerFocusRequest("fork-1"), true);

  // A moment: said while it waits, gone once the chat is made.
  makeChat = async () => { await sleep(FORK_NOTICE_DELAY_MS + 150); return { conversation: { id: "fork-2" }, warnings: [] }; };
  let forked: Promise<boolean> | undefined;
  act(() => { forked = actions!.forkChatParticipantToNewChat("member"); });
  await sleep(FORK_NOTICE_DELAY_MS + 50);
  assert.equal(shown(), 1, "said while the chat is being made");
  await act(async () => { assert.equal(await forked, true); });
  await sleep(20);
  assert.equal(shown(), 0, "gone once it is made");
  assert.deepEqual(opened, ["fork-1", "fork-2"]);

  // Refused after a moment: the notice goes, the reason stays in the chat's error.
  makeChat = async () => { await sleep(FORK_NOTICE_DELAY_MS + 150); throw new Error("@member cannot be forked to a new chat: Codex CLI requires sign-in."); };
  act(() => { forked = actions!.forkChatParticipantToNewChat("member"); });
  await sleep(FORK_NOTICE_DELAY_MS + 50);
  assert.equal(shown(), 1);
  await act(async () => { assert.equal(await forked, false); });
  await sleep(20);
  assert.equal(shown(), 0, "gone when it was refused");
  assert.match(String(error), /cannot be forked to a new chat/);
  assert.deepEqual(opened, ["fork-1", "fork-2"], "nothing opened");

  // She opened another chat before the fork's opened: its composer is not asked later.
  makeChat = async () => ({ conversation: { id: "fork-3" }, warnings: [] });
  openWhileForking = () => { state.openConversationRequestRef.current += 2; };
  await act(async () => { assert.equal(await actions!.forkChatParticipantToNewChat("member"), true); });
  assert.equal(takeComposerFocusRequest("fork-3"), false, "the request was dropped");
  renderer.unmount();
});
