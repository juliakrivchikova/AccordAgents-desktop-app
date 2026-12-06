import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import {
  CHAT_RIGHT_PANEL_MAX,
  CHAT_RIGHT_PANEL_STORAGE_KEY,
  clearChatSlotPanel,
  getChatSlotPanel,
  parseStoredChatPanels,
  resetChatSlotPanelStoreForTests,
  serializeStoredChatPanels,
  setChatSlotPanel,
  touchChatSlotPanel,
  type PersistedChatSlotPanel
} from "./chat-right-panel-store";
import { useChatRightPanel, type ChatRightPanelState } from "./use-chat-right-panel";
import { useChatLocalFileOpen } from "./use-chat-local-file-open";
import { useConversationActions } from "../../app/use-conversation-actions";
import type { AppState } from "../../app/app-state";
import { useArtifacts, type ArtifactsState } from "../artifacts/use-artifacts";
import { storedDraftImages } from "./use-chat-composer-images";
import {
  CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY,
  CHAT_THREAD_DEFAULT_WIDTH,
  readStoredSidePanelWidth,
  writeStoredSidePanelWidth
} from "../../lib/chat-split-sizing";

assert.equal(
  (globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  true,
  "Run with --import ./scripts/renderer-jsdom-setup.mjs"
);

function resetStorage(): void {
  window.localStorage.clear();
  resetChatSlotPanelStoreForTests();
}

test("parseStoredChatPanels validates all panel kinds, drops malformed entries and enforces LRU cap", () => {
  const entries = new Map<string, PersistedChatSlotPanel>([
    ["c-members", { kind: "members" }],
    ["c-member", { kind: "member", participantId: "p-1" }],
    ["c-accord", { kind: "accord", launchId: "l-1" }],
    ["c-task", { kind: "task", taskId: "t-1" }],
    ["c-thread", { kind: "thread", rootId: "m-1" }],
    ["c-artifacts-list", { kind: "artifacts" }],
    ["c-artifacts-doc", { kind: "artifacts", selectedId: "a-1" }],
    ["c-file", { kind: "file", path: "/repo/a.ts", line: 12, column: 3, returnThreadRootId: "m-2" }]
  ]);
  const roundTripped = parseStoredChatPanels(serializeStoredChatPanels(entries));
  assert.deepEqual(Array.from(roundTripped.entries()), Array.from(entries.entries()));

  const malformed = parseStoredChatPanels(JSON.stringify([
    ["", { kind: "members" }],
    ["bad-member", { kind: "member" }],
    ["bad-file", { kind: "file", path: "" }],
    ["bad-kind", { kind: "attachment", dataUrl: "data:image/png;base64,abc" }],
    ["ok-file", { kind: "file", path: "/repo/b.ts", line: -5, column: 2.5 }]
  ]));
  assert.deepEqual(Array.from(malformed.entries()), [["ok-file", { kind: "file", path: "/repo/b.ts" }]]);

  assert.equal(parseStoredChatPanels("{broken json").size, 0);

  const many = new Map<string, PersistedChatSlotPanel>();
  for (let i = 0; i < CHAT_RIGHT_PANEL_MAX + 5; i += 1) {
    many.set(`chat-${i}`, { kind: "members" });
  }
  const capped = parseStoredChatPanels(serializeStoredChatPanels(many));
  assert.equal(capped.size, CHAT_RIGHT_PANEL_MAX);
  assert.equal(capped.has("chat-0"), false);
  assert.equal(capped.has(`chat-${CHAT_RIGHT_PANEL_MAX + 4}`), true);
});

test("switching chat A -> chat B -> chat A restores right panel and artifacts per chat and across restarts", async () => {
  resetStorage();
  const pendingLists = new Map<string, Array<(value: { ok: true; value: Array<{ id: string; title: string }> }) => void>>();
  (window as unknown as { consensus: unknown }).consensus = {
    listArtifacts: ({ conversationId }: { conversationId: string }) => new Promise((resolve) => {
      const queue = pendingLists.get(conversationId) ?? [];
      queue.push(resolve);
      pendingLists.set(conversationId, queue);
    }),
    onArtifactsUpdated: () => () => undefined
  };

  let latestRight: ChatRightPanelState | undefined;
  let latestArtifacts: ArtifactsState | undefined;
  const renderSnapshots: Array<{ id: string; rightKind?: string; artifactsOpen: boolean; selectedId?: string; artifactCount: number }> = [];

  function Harness(props: { conversationId: string }): null {
    const right = useChatRightPanel(props.conversationId);
    const artifacts = useArtifacts(props.conversationId);
    latestRight = right;
    latestArtifacts = artifacts;
    renderSnapshots.push({
      id: props.conversationId,
      rightKind: right.panel?.kind,
      artifactsOpen: artifacts.panelOpen,
      selectedId: artifacts.selectedId,
      artifactCount: artifacts.artifacts.length
    });
    return null;
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  try {
    // Mount chat A and open right sidebar (members with transient addAgent trigger).
    await act(async () => { root.render(<Harness key="A" conversationId="A" />); });
    assert.equal(latestRight?.panel, undefined);

    await act(async () => { latestRight?.openAgentsToAdd(); });
    assert.equal(latestRight?.panel?.kind, "members");
    assert.ok(latestRight?.panel?.kind === "members" && latestRight.panel.addAgent !== undefined);

    // Switch to chat B (closed by default): must not inherit chat A's open panel.
    renderSnapshots.length = 0;
    await act(async () => { root.render(<Harness key="B" conversationId="B" />); });
    assert.equal(renderSnapshots[0]?.id, "B");
    assert.equal(renderSnapshots[0]?.rightKind, undefined);
    assert.equal(renderSnapshots[0]?.artifactsOpen, false);

    // Return to chat A: members panel is open on the very first render, without replaying addAgent.
    renderSnapshots.length = 0;
    await act(async () => { root.render(<Harness key="A" conversationId="A" />); });
    assert.equal(renderSnapshots[0]?.id, "A");
    assert.equal(renderSnapshots[0]?.rightKind, "members");
    assert.deepEqual(latestRight?.panel, { kind: "members" });

    // Open a member session with focus in chat A; returning later keeps the member open without stale focus.
    await act(async () => { latestRight?.openMember("p-codex", "msg-99"); });
    assert.equal(latestRight?.panel?.kind, "member");
    assert.equal(latestRight?.panel?.kind === "member" ? latestRight.panel.focus?.messageId : undefined, "msg-99");

    // In chat B, open an artifact document; mutual exclusion keeps rightPanel undefined.
    await act(async () => { root.render(<Harness key="B" conversationId="B" />); });
    await act(async () => { latestArtifacts?.openArtifact("art-42"); });
    assert.equal(latestArtifacts?.panelOpen, true);
    assert.equal(latestArtifacts?.selectedId, "art-42");
    assert.equal(latestRight?.panel, undefined);

    // Calling rightPanel.close() while artifacts is open must NOT close artifacts.
    await act(async () => { latestRight?.close(); });
    assert.equal(latestArtifacts?.panelOpen, true);
    assert.equal(latestArtifacts?.selectedId, "art-42");

    // Calling artifacts.closePanel() while chat A's member panel is open must NOT close member panel.
    await act(async () => { root.render(<Harness key="A" conversationId="A" />); });
    assert.deepEqual(latestRight?.panel, { kind: "member", participantId: "p-codex" });
    await act(async () => { latestArtifacts?.closePanel(); });
    assert.deepEqual(latestRight?.panel, { kind: "member", participantId: "p-codex" });

    // Late listArtifacts resolution for chat A does not overwrite chat B after switching.
    await act(async () => { root.render(<Harness key="B" conversationId="B" />); });
    await act(async () => {
      for (const resolve of pendingLists.get("A") ?? []) {
        resolve({ ok: true, value: [{ id: "stale-a", title: "Stale" }] });
      }
      await Promise.resolve();
    });
    assert.equal(latestArtifacts?.artifacts.length, 0);

    // Simulate app restart: clear in-memory store cache and remount both chats.
    await act(async () => { root.unmount(); });
    resetChatSlotPanelStoreForTests();
    const restartedRoot = createRoot(host);
    try {
      await act(async () => { restartedRoot.render(<Harness key="A" conversationId="A" />); });
      assert.deepEqual(latestRight?.panel, { kind: "member", participantId: "p-codex" });
      assert.equal(latestArtifacts?.panelOpen, false);

      await act(async () => { restartedRoot.render(<Harness key="B" conversationId="B" />); });
      assert.equal(latestRight?.panel, undefined);
      assert.equal(latestArtifacts?.panelOpen, true);
      assert.equal(latestArtifacts?.selectedId, "art-42");
    } finally {
      await act(async () => { restartedRoot.unmount(); });
    }
  } finally {
    host.remove();
    resetStorage();
  }
});

test("attachments stay in memory across switches without bloating localStorage, and deletion clears state", () => {
  resetStorage();
  setChatSlotPanel("chat-img", { kind: "members" });
  assert.deepEqual(getChatSlotPanel("chat-img"), { kind: "members" });

  setChatSlotPanel("chat-img", {
    kind: "attachment",
    target: { kind: "attachment", attachmentId: "att-1", filename: "shot.png", dataUrl: "data:image/png;base64,AAA" }
  });
  assert.equal(getChatSlotPanel("chat-img")?.kind, "attachment");
  assert.equal((window.localStorage.getItem(CHAT_RIGHT_PANEL_STORAGE_KEY) ?? "").includes("data:image"), false);

  // After a simulated restart, attachment is gone and the earlier replaced members panel is not revived.
  resetChatSlotPanelStoreForTests();
  assert.equal(getChatSlotPanel("chat-img"), undefined);

  setChatSlotPanel("chat-del", { kind: "task", taskId: "task-7" });
  clearChatSlotPanel("chat-del");
  assert.equal(getChatSlotPanel("chat-del"), undefined);
  resetStorage();
});

test("blocked localStorage keeps in-memory panel updates for the current session", () => {
  resetStorage();
  const proto = window.Storage.prototype;
  const originalSetItem = proto.setItem;
  let attempts = 0;
  proto.setItem = function failingSetItem() {
    attempts += 1;
    throw new Error("QuotaExceededError");
  };
  try {
    setChatSlotPanel("chat-quota", { kind: "members" });
    assert.equal(attempts, 1, "must actually hit the throwing Storage.prototype.setItem");
    assert.deepEqual(getChatSlotPanel("chat-quota"), { kind: "members" });
  } finally {
    proto.setItem = originalSetItem;
    resetStorage();
  }
});

test("revisiting a chat refreshes its LRU position before eviction", () => {
  resetStorage();
  for (let i = 0; i < CHAT_RIGHT_PANEL_MAX; i += 1) {
    setChatSlotPanel(`chat-${i}`, { kind: "members" });
  }
  touchChatSlotPanel("chat-0");
  setChatSlotPanel("chat-new", { kind: "members" });

  resetChatSlotPanelStoreForTests();
  assert.deepEqual(getChatSlotPanel("chat-0"), { kind: "members" });
  assert.equal(getChatSlotPanel("chat-1"), undefined);
  assert.deepEqual(getChatSlotPanel("chat-new"), { kind: "members" });
  resetStorage();
});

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

test("side panel width helpers persist valid widths and ignore invalid storage values", () => {
  resetStorage();
  assert.equal(readStoredSidePanelWidth(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, CHAT_THREAD_DEFAULT_WIDTH), CHAT_THREAD_DEFAULT_WIDTH);
  writeStoredSidePanelWidth(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, 540);
  assert.equal(readStoredSidePanelWidth(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, CHAT_THREAD_DEFAULT_WIDTH), 540);

  window.localStorage.setItem(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, "not-a-number");
  assert.equal(readStoredSidePanelWidth(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, CHAT_THREAD_DEFAULT_WIDTH), CHAT_THREAD_DEFAULT_WIDTH);

  window.localStorage.setItem(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, "50");
  assert.equal(readStoredSidePanelWidth(CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, CHAT_THREAD_DEFAULT_WIDTH), CHAT_THREAD_DEFAULT_WIDTH);
  resetStorage();
});

test("storedDraftImages keeps >8 MiB attachments and openFile drops stale conversation/request tokens", async () => {
  const kept = storedDraftImages([
    { id: "i1", kind: "image", filename: "big.png", mimeType: "image/png", sizeBytes: 9 * 1024 * 1024, dataBase64: "AAAA", status: "ready" },
    { id: "f1", kind: "file", filename: "deck.pdf", mimeType: "application/pdf", sizeBytes: 12 * 1024 * 1024, dataBase64: "BBBB", status: "ready" }
  ]);
  assert.deepEqual(kept.map((item) => item.id), ["i1", "f1"]);

  resetStorage();
  (window as unknown as { consensus: unknown }).consensus = {
    listArtifacts: async () => ({ ok: true, value: [] }),
    onArtifactsUpdated: () => () => undefined
  };
  let latestArtifacts: ArtifactsState | undefined;
  function Harness(props: { conversationId: string }): null {
    latestArtifacts = useArtifacts(props.conversationId);
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<Harness conversationId="chat-a" />); });
    const token1 = latestArtifacts!.beginFileOpen();
    const token2 = latestArtifacts!.beginFileOpen();
    await act(async () => {
      latestArtifacts!.openFile({ path: "/tmp/file2.pdf", displayTitle: "file2.pdf", conversationId: "chat-a", requestToken: token2 });
    });
    // Older token1 resolves late -> must NOT overwrite file2.pdf.
    await act(async () => {
      latestArtifacts!.openFile({ path: "/tmp/file1.pdf", displayTitle: "file1.pdf", conversationId: "chat-a", requestToken: token1 });
    });
    assert.equal(getChatSlotPanel("chat-a")?.kind, "file");
    assert.equal((getChatSlotPanel("chat-a") as { path?: string }).path, "/tmp/file2.pdf");

    // Switch to chat-b; late completion for chat-a must NOT write into chat-b.
    const tokenA = latestArtifacts!.beginFileOpen();
    await act(async () => { root.render(<Harness conversationId="chat-b" />); });
    await act(async () => {
      latestArtifacts!.openFile({ path: "/tmp/from-a.pdf", displayTitle: "from-a.pdf", conversationId: "chat-a", requestToken: tokenA });
    });
    assert.equal(getChatSlotPanel("chat-b"), undefined);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    resetStorage();
  }
});
