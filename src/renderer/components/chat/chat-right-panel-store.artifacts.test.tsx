import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getChatSlotPanel, resetChatSlotPanelStoreForTests, setChatSlotPanel } from "./chat-right-panel-store";
import { useChatLocalFileOpen } from "./use-chat-local-file-open";
import { useConversationActions } from "../../app/use-conversation-actions";
import type { AppState } from "../../app/app-state";
import { useArtifacts, type ArtifactsState } from "../artifacts/use-artifacts";
import { resetStorage } from "./chat-right-panel-store.test-helpers";

assert.equal(
  (globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  true,
  "Run with --import ./scripts/renderer-jsdom-setup.mjs"
);

test("Artifacts button remembers last document on close/reopen, tracks loading state, and ignores late file opens from another chat", async () => {
  resetStorage();
  let resolveListA: ((value: { ok: true; value: Array<{ id: string }> }) => void) | undefined;
  let resolveInspectA: ((value: { absolutePath: string; insideWorkspace: boolean }) => void) | undefined;
  (window as unknown as { consensus: unknown }).consensus = {
    listArtifacts: ({ conversationId }: { conversationId: string }) => new Promise((resolve) => {
      if (conversationId === "A") resolveListA = resolve;
    }),
    onArtifactsUpdated: () => () => undefined,
    inspectLocalFile: () => new Promise((resolve) => {
      resolveInspectA = resolve;
    })
  };

  let latestArtifacts: ArtifactsState | undefined;
  let requestOpenFileA: ((ref: { path: string }) => void) | undefined;

  function Harness(props: { conversationId: string }): null {
    const artifacts = useArtifacts(props.conversationId);
    const localOpen = useChatLocalFileOpen({
      conversationId: props.conversationId,
      repoFileOpenAction: "panel",
      repoFileExternalOpenAction: null,
      setRepoFileOpenPreference: async () => undefined,
      setRepoFileExternalOpenPreference: async () => undefined,
      openInPanel: (ref) => artifacts.openFile({ path: ref.absolutePath ?? ref.path })
    });
    latestArtifacts = artifacts;
    if (props.conversationId === "A") {
      requestOpenFileA = localOpen.localFileLinkContext.requestOpenFile;
    }
    return null;
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  try {
    setChatSlotPanel("B", { kind: "members" });
    await act(async () => { root.render(<Harness key="A" conversationId="A" />); });
    assert.equal(latestArtifacts?.loading, true, "loading stays true until listArtifacts resolves");

    await act(async () => {
      resolveListA?.({ ok: true, value: [{ id: "art-1" }] });
      await Promise.resolve();
    });
    assert.equal(latestArtifacts?.loading, false);

    // Open doc -> close -> reopen via openPanel returns to same doc; Back clears it.
    await act(async () => { latestArtifacts?.openArtifact("art-1"); });
    assert.equal(latestArtifacts?.selectedId, "art-1");
    await act(async () => { latestArtifacts?.closePanel(); });
    assert.equal(latestArtifacts?.panelOpen, false);
    await act(async () => { latestArtifacts?.openPanel(); });
    assert.equal(latestArtifacts?.panelOpen, true);
    assert.equal(latestArtifacts?.selectedId, "art-1");
    await act(async () => { latestArtifacts?.selectArtifact(undefined); });
    await act(async () => { latestArtifacts?.closePanel(); });
    await act(async () => { latestArtifacts?.openPanel(); });
    assert.equal(latestArtifacts?.selectedId, undefined);

    // Start inspectLocalFile in chat A, then switch to chat B before it resolves.
    await act(async () => { requestOpenFileA?.({ path: "src/a.ts" }); });
    await act(async () => { root.render(<Harness key="B" conversationId="B" />); });
    await act(async () => {
      resolveInspectA?.({ absolutePath: "/repo/src/a.ts", insideWorkspace: true });
      await Promise.resolve();
    });

    assert.deepEqual(getChatSlotPanel("B"), { kind: "members" }, "late inspectLocalFile from A must not overwrite B");
    assert.equal(latestArtifacts?.panelOpen, false);

    // Restored artifact document D after restart -> open file -> click Artifacts button returns to D.
    await act(async () => {
      setChatSlotPanel("D", { kind: "artifacts", selectedId: "doc-d" });
      resetChatSlotPanelStoreForTests();
      root.render(<Harness key="D" conversationId="D" />);
    });
    assert.equal(latestArtifacts?.selectedId, "doc-d");
    await act(async () => { latestArtifacts?.openFile({ path: "/repo/readme.md" }); });
    assert.equal(latestArtifacts?.fileTarget?.kind, "file");
    await act(async () => { latestArtifacts?.openPanel(); });
    assert.equal(latestArtifacts?.panelOpen, true);
    assert.equal(latestArtifacts?.selectedId, "doc-d");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    resetStorage();
  }
});

test("pagination lookup preserves saved thread on chat switch or IPC error, clears on confirmed missing, and clears loading on same-chat click", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  }) as typeof requestAnimationFrame;
  try {
    type ListArgs = { conversationId: string; aroundMessageId?: string; beforeSequence?: number };
    type ListResult = { messages: Array<{ id: string; createdAt: string }>; hasMoreBefore: boolean; oldestSequence?: number; newestSequence?: number };
    const resolvers: Array<{ args: ListArgs; resolve: (value: ListResult) => void; reject: (error: Error) => void }> = [];
    (window as unknown as { consensus: unknown }).consensus = {
      listConversationMessages: (args: ListArgs) => new Promise<ListResult>((resolve, reject) => {
        resolvers.push({ args, resolve, reject });
      }),
      openConversation: async (id: string) => ({
        conversation: { id, kind: "chat", title: id, updatedAt: "2026-12-04T00:00:00Z", messages: [], participants: [], metadata: {} },
        messagePage: { hasMoreBefore: true, oldestSequence: 900, newestSequence: 1000, totalCount: 1000 }
      })
    };

    let currentConversation: { id: string; kind: "chat"; title: string; updatedAt: string; messages: Array<{ id: string }>; participants: []; metadata: Record<string, unknown> } = {
      id: "A", kind: "chat", title: "A", updatedAt: "2026-12-04T00:00:00Z", messages: [{ id: "m-new" }], participants: [], metadata: {}
    };
    let messagePage: { hasMoreBefore: boolean; oldestSequence?: number; newestSequence?: number; totalCount: number } | undefined = {
      hasMoreBefore: true, oldestSequence: 100, newestSequence: 180, totalCount: 180
    };
    let olderMessagesLoading = false;
    const openConversationRequestRef = { current: 1 };
    const openConversationTargetRef: { current: string | undefined } = { current: "A" };
    const chatMessageFocusNonceRef = { current: 0 };
    const lastViewedAtRef = { current: {} };

    let lastError: string | undefined;
    const fakeState = {
      get conversation() { return currentConversation; },
      get messagePage() { return messagePage; },
      get olderMessagesLoading() { return olderMessagesLoading; },
      openConversationRequestRef,
      openConversationTargetRef,
      chatMessageFocusNonceRef,
      lastViewedAtRef,
      setConversation: (updater: unknown) => {
        currentConversation = typeof updater === "function" ? (updater as (c: typeof currentConversation) => typeof currentConversation)(currentConversation) : updater as typeof currentConversation;
      },
      setMessagePage: (updater: unknown) => {
        messagePage = typeof updater === "function" ? (updater as (p: typeof messagePage) => typeof messagePage)(messagePage) : updater as typeof messagePage;
      },
      setOlderMessagesLoading: (next: boolean) => { olderMessagesLoading = next; },
      setOpeningConversationId: () => undefined,
      setChatMessageFocusRequest: () => undefined,
      setError: (err: string | undefined) => { lastError = err; },
      setWarnings: () => undefined,
      setKind: () => undefined,
      setSelectedThreadId: () => undefined,
      setFocusedThreadId: () => undefined,
      setDecisionAnswers: () => undefined,
      setResolvedDecisionThreads: () => undefined,
      setClarificationDrafts: () => undefined,
      setPendingClarifications: () => undefined,
      setPlanItemReviewDrafts: () => undefined,
      setPlanCorrectionDraft: () => undefined,
      setLastViewedAtByConversation: () => undefined,
      setUnreadConversationIds: () => undefined
    } as unknown as AppState;

    const actions = useConversationActions(fakeState);

    // 1. Clicking the already-active chat A while older messages load must NOT strand olderMessagesLoading = true.
    const loadA = actions.loadOlderConversationMessages();
    assert.equal(olderMessagesLoading, true);
    await actions.openConversation("A");
    resolvers.shift()?.resolve({ messages: [], hasMoreBefore: true, oldestSequence: 50, newestSequence: 99 });
    await loadA;
    assert.equal(olderMessagesLoading, false, "same-chat click must allow pending load to clear olderMessagesLoading");

    // 2. Switching A -> B while A looks up a thread must NOT call onNotFound and must NOT overwrite B's messagePage.
    let notFoundCalls = 0;
    const lookupA = actions.loadConversationMessagePageForMessage("m-old-a", { onNotFound: () => { notFoundCalls += 1; } });
    assert.equal(olderMessagesLoading, true);
    const openB = actions.openConversation("B");
    resolvers.shift()?.resolve({ messages: [], hasMoreBefore: false, oldestSequence: undefined, newestSequence: undefined });
    assert.equal(await lookupA, false);
    assert.equal(notFoundCalls, 0, "cancelled lookup on chat switch must not clear A's saved thread");
    await openB;
    assert.equal(lastError, undefined);
    assert.equal(currentConversation.id, "B");
    assert.equal(messagePage?.oldestSequence, 900);
    assert.equal(olderMessagesLoading, false);

    // 3. Temporary IPC error must NOT call onNotFound.
    const errorLookup = actions.loadConversationMessagePageForMessage("m-temp", { onNotFound: () => { notFoundCalls += 1; } });
    resolvers.shift()?.reject(new Error("transient ipc error"));
    assert.equal(await errorLookup, false);
    assert.equal(notFoundCalls, 0, "IPC failure must not clear saved thread");
    assert.equal(olderMessagesLoading, false);

    // 4. Confirmed missing message while still on B DOES call onNotFound.
    const missingLookup = actions.loadConversationMessagePageForMessage("m-gone", { onNotFound: () => { notFoundCalls += 1; } });
    resolvers.shift()?.resolve({ messages: [], hasMoreBefore: false, oldestSequence: undefined, newestSequence: undefined });
    assert.equal(await missingLookup, false);
    assert.equal(notFoundCalls, 1, "confirmed missing thread must trigger onNotFound");
    assert.equal(olderMessagesLoading, false);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
  }
});
