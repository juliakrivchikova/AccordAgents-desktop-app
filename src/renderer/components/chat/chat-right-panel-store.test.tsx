import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CHAT_MEMORY_ATTACHMENTS_MAX, CHAT_RIGHT_PANEL_MAX, CHAT_RIGHT_PANEL_STORAGE_KEY, clearChatSlotPanel, getChatSlotPanel, parseStoredChatPanels, resetChatSlotPanelStoreForTests, serializeStoredChatPanels, setChatSlotPanel, touchChatSlotPanel, type PersistedChatSlotPanel } from "./chat-right-panel-store";
import { useChatFocusNavigation } from "./use-chat-focus-navigation";
import { useChatRightPanel, type ChatRightPanelState } from "./use-chat-right-panel";
import { useArtifacts, type ArtifactsState } from "../artifacts/use-artifacts";
import { storedDraftImages } from "./use-chat-composer-images";
import { CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY, CHAT_THREAD_DEFAULT_WIDTH, readStoredSidePanelWidth, writeStoredSidePanelWidth } from "../../lib/chat-split-sizing";
import { resetStorage } from "./chat-right-panel-store.test-helpers";

assert.equal(
  (globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  true,
  "Run with --import ./scripts/renderer-jsdom-setup.mjs"
);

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

test("E1: deleting another chat keeps active chat image; switching chats evicts inactive base64 attachments and bounds signed preview locators", () => {
  resetStorage();
  setChatSlotPanel("chat-a", {
    kind: "attachment",
    target: { kind: "attachment", attachmentId: "att-a", filename: "a.png", dataUrl: "data:image/png;base64,AAAA" }
  });
  assert.equal(getChatSlotPanel("chat-a")?.kind, "attachment");

  // #4: Clearing or updating another chat must NOT evict the active chat's open image.
  clearChatSlotPanel("chat-deleted");
  setChatSlotPanel("chat-other", { kind: "members" });
  assert.equal(getChatSlotPanel("chat-a")?.kind, "attachment", "deleting/updating another chat keeps active chat image");

  // Visiting another chat evicts chat-a's inline base64 data URL immediately.
  touchChatSlotPanel("chat-b");
  assert.equal(getChatSlotPanel("chat-a"), undefined);

  // Signed preview URLs (accord-file://) stay across switches within the LRU cap.
  for (let i = 0; i < CHAT_MEMORY_ATTACHMENTS_MAX + 5; i += 1) {
    setChatSlotPanel(`chat-signed-${i}`, {
      kind: "attachment",
      target: { kind: "attachment", attachmentId: `att-${i}`, filename: `${i}.png`, dataUrl: `accord-file://chat-image/sig/chat-signed-${i}/att-${i}` }
    });
  }
  assert.equal(getChatSlotPanel("chat-signed-0"), undefined, "oldest signed preview locator evicted past LRU cap");
  assert.equal(getChatSlotPanel(`chat-signed-${CHAT_MEMORY_ATTACHMENTS_MAX + 4}`)?.kind, "attachment");
  resetStorage();
});

test("E3: useChatFocusNavigation cancels pending rAF on unmount and never fires onHandled afterward", async () => {
  const prevRaf = window.requestAnimationFrame;
  const prevCancel = window.cancelAnimationFrame;
  const queued = new Map<number, FrameRequestCallback>();
  const cancelled: number[] = [];
  let nextId = 1;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    queued.set(id, cb);
    return id;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) => {
    cancelled.push(id);
    queued.delete(id);
  }) as typeof window.cancelAnimationFrame;

  let handled = 0;
  let nav: ReturnType<typeof useChatFocusNavigation> | undefined;
  const view = document.createElement("div");
  const Harness = (): null => {
    nav = useChatFocusNavigation({
      viewRef: { current: view },
      renderedMessageElement: () => undefined,
      scrollParentForMessage: () => undefined,
      alignRenderedMessageToTimelineStart: () => false,
      alignRenderedMessageElementToTimelineStart: () => false,
      onHandled: () => { handled += 1; }
    });
    return null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<Harness />); });
    nav!.revealWhenStable("m-missing", 7);
    assert.equal(queued.size, 1);
    const [pendingId, cb] = [...queued.entries()][0]!;
    await act(async () => { root.unmount(); });
    assert.ok(cancelled.includes(pendingId), "unmount cancels scheduled animation frame");
    cb(performance.now() + 2000);
    assert.equal(handled, 0, "stale callback after unmount must not invoke onHandled");
  } finally {
    host.remove();
    window.requestAnimationFrame = prevRaf;
    window.cancelAnimationFrame = prevCancel;
  }
});
