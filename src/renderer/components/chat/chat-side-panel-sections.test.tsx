import assert from "node:assert/strict";
import React, { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactSummary, ChatMessage, ConversationUpdate } from "../../../shared/types";
import { ArtifactsPanel } from "../artifacts/artifacts-panel";
import { useArtifacts, type ArtifactsState } from "../artifacts/use-artifacts";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { FilePanel } from "../files/file-panel";
import { ChatMembersPanel } from "./chat-members-panel";
import { ChatSideFilesSection } from "./chat-side-files-section";
import { collectChatSideFiles, useChatSideFiles } from "./use-chat-side-files";
import { resetChatSlotPanelStoreForTests } from "./chat-right-panel-store";
import { useChatSessionsChrome } from "./use-chat-sessions-chrome";
import { useChatRightPanel } from "./use-chat-right-panel";
import { sessionsMemberActivity } from "../../../shared/mainSessionView";

const noop = (): void => undefined;
const click = { defaultPrevented: false, preventDefault: noop, stopPropagation: noop };
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const byTestId = (id: string) => (node: ReactTestInstance): boolean =>
  typeof node.type === "string" && node.props["data-testid"] === id;
const byAriaLabel = (label: string) => (node: ReactTestInstance): boolean =>
  node.type === "button" && node.props["aria-label"] === label;

(globalThis as { window?: Window }).window ??= globalThis as unknown as Window;

const makeMessage = (id: string, createdAt: string, metadata?: ChatMessage["metadata"]): ChatMessage => ({
  id,
  role: "user",
  content: "hello",
  createdAt,
  status: "done",
  ...(metadata ? { metadata } : {})
});

const makeArtifact = (overrides: Partial<ArtifactSummary> & { id: string; name: string }): ArtifactSummary => ({
  conversationId: "chat-1",
  lifecycle: "published",
  owner: "user",
  contributors: [],
  labels: [],
  approval: { requiredSigners: [], state: "none-required", signedCurrent: [] },
  headVersion: 1,
  draftRosterRevision: 0,
  submittedDraftCount: 0,
  requiredDraftCount: 0,
  createdAt: "2026-12-06T08:00:00.000Z",
  updatedAt: "2026-12-06T09:00:00.000Z",
  ...overrides
});

test("collectChatSideFiles sorts attachments by createdAt descending across replies, dedupes by id, and tolerates bad image dimensions", () => {
  const messages: ChatMessage[] = [
    makeMessage("m1", "2026-12-06T10:00:00.000Z", {
      fileAttachments: [
        { id: "f1", filename: "old.pdf", mimeType: "application/pdf", sizeBytes: 1024, storageKey: "attachments/f1.pdf", createdAt: "2026-12-06T10:00:00.000Z" }
      ],
      imageAttachments: [
        { id: "i-bad", filename: "bad-dims.png", mimeType: "image/png", sizeBytes: 200, width: Number.NaN, height: 0, storageKey: "attachments/i-bad.png", createdAt: "2026-12-06T10:00:10.000Z" },
        { id: "i-late", filename: "late-shot.png", mimeType: "image/png", sizeBytes: 4096, width: 1200, height: 800, storageKey: "attachments/i-late.png", createdAt: "2026-12-06T10:02:00.000Z" }
      ]
    }),
    makeMessage("m2", "2026-12-06T10:01:00.000Z", {
      fileAttachments: [
        { id: "f-mid", filename: "mid.csv", mimeType: "text/csv", sizeBytes: 99, storageKey: "attachments/f-mid.csv", createdAt: "2026-12-06T10:01:00.000Z" }
      ]
    })
  ];

  const items = collectChatSideFiles(messages);
  assert.deepEqual(
    items.map((item) => item.id),
    ["i-late", "f-mid", "i-bad", "f1"],
    "10:02 screenshot on 10:00 reply sorts ahead of 10:01 CSV"
  );
  const badImg = items.find((item) => item.id === "i-bad");
  assert.equal(badImg?.kind, "image");
  assert.equal(badImg?.width, undefined);
  assert.equal(badImg?.height, undefined);
});

test("useChatSideFiles loads whole-chat attachments, skips text-only refetches, refreshes on off-page additions and removals, and reports failures", async () => {
  const host = window as unknown as { consensus: unknown };
  const prevBridge = host.consensus;
  const externalCalls: Array<{ conversationId: string; path: string; action: string }> = [];
  const openedFiles: Array<{ path: string; displayTitle?: string; requestToken?: number }> = [];
  const openedImages: Array<{ attachmentId: string; filename: string; dataUrl: string; requestToken?: number }> = [];
  let updateListener: ((update: ConversationUpdate) => void) | undefined;
  let listCalls = 0;
  let failList = false;
  let listedAttachments: Array<{ kind: "file"; id: string; filename: string; mimeType: string; sizeBytes: number } | { kind: "image"; id: string; filename: string; mimeType: string; sizeBytes: number; width: number; height: number }> = [
    { kind: "file", id: "f-old", filename: "older-spec.pdf", mimeType: "application/pdf", sizeBytes: 512 },
    { kind: "image", id: "i-old", filename: "older-shot.png", mimeType: "image/png", sizeBytes: 128, width: 10, height: 10 }
  ];
  let tokenCounter = 0;

  host.consensus = {
    listChatAttachments: async () => {
      listCalls += 1;
      if (failList) throw new Error("db busy");
      return { attachments: listedAttachments };
    },
    onConversationUpdated: (listener: (update: ConversationUpdate) => void) => {
      updateListener = listener;
      return () => { updateListener = undefined; };
    },
    resolveChatAttachmentPath: async ({ attachmentId }: { attachmentId: string }) => ({
      attachment: { id: attachmentId, filename: "older-spec.pdf", mimeType: "application/pdf", sizeBytes: 512 },
      localPath: `/tmp/open-copies/${attachmentId}/file`
    }),
    readChatAttachment: async ({ attachmentId }: { attachmentId: string }) => ({
      attachment: { id: attachmentId, filename: "older-shot.png", mimeType: "image/png", sizeBytes: 128, width: 10, height: 10 },
      dataBase64: "AAAA"
    }),
    openLocalFile: async (req: { conversationId: string; path: string; action: string }) => {
      externalCalls.push(req);
      return { ok: true };
    }
  };

  const openedAttachments: Array<{ attachmentId: string; kind: string; explicitAction?: string }> = [];
  const contextValue = {
    defaultFileOpenAction: "panel" as const,
    requestOpenAttachment: async (item: { attachmentId: string; kind: string }, explicitAction?: string) => {
      openedAttachments.push({ attachmentId: item.attachmentId, kind: item.kind, explicitAction });
    },
    beginFileAttachmentOpen: () => ++tokenCounter,
    openFileAttachment: (target: { path: string; displayTitle?: string; requestToken?: number }) => openedFiles.push(target),
    openAttachment: (target: { attachmentId: string; filename: string; dataUrl: string; requestToken?: number }) => openedImages.push(target)
  };
  const Harness = ({ messages }: { messages: ChatMessage[] }): JSX.Element => {
    const state = useChatSideFiles("c1", messages, true);
    return (
      <TooltipProvider>
        <AttachmentPanelContext.Provider value={contextValue}>
          <ChatSideFilesSection conversationId="c1" items={state.items} listError={state.listError} fold={{ open: true, toggle: noop }} />
        </AttachmentPanelContext.Provider>
      </TooltipProvider>
    );
  };

  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(<Harness messages={[makeMessage("m81", "2026-12-06T09:00:00.000Z")]} />);
    });
    assert.equal(listCalls, 1);
    const rows = renderer!.root.findAll(byTestId("chat-side-file-row"));
    assert.equal(rows.length, 2, "attachments from older unloaded messages are shown");

    await act(async () => {
      renderer!.update(<Harness messages={[
        makeMessage("m81", "2026-12-06T09:00:00.000Z"),
        makeMessage("m82", "2026-12-06T09:01:00.000Z")
      ]} />);
      updateListener?.({ id: "c1", messages: [makeMessage("m82", "2026-12-06T09:01:00.000Z")] } as ConversationUpdate);
    });
    assert.equal(listCalls, 1, "text-only updates do not re-query sqlite");

    await act(async () => {
      updateListener?.({
        id: "c1",
        messages: [makeMessage("m5", "2026-12-06T08:00:00.000Z", {
          imageAttachments: [{ id: "i-new-offpage", filename: "late.png", mimeType: "image/png", sizeBytes: 64, width: 10, height: 10, storageKey: "attachments/late.png", createdAt: "2026-12-06T08:00:00.000Z" }]
        })]
      } as ConversationUpdate);
    });
    assert.equal(listCalls, 2, "off-page attachment addition triggers refresh");

    await act(async () => {
      await renderer!.root.find(byAriaLabel("Open older-spec.pdf")).props.onClick(click);
      await renderer!.root.find(byAriaLabel("Open older-shot.png")).props.onClick(click);
    });
    assert.deepEqual(openedAttachments, [
      { attachmentId: "f-old", kind: "file", explicitAction: undefined },
      { attachmentId: "i-old", kind: "image", explicitAction: undefined }
    ]);
    assert.equal(rows[0]!.findAll(byTestId("chat-side-file-open-in")).length, 1, "each file row offers one Open in… menu");
    assert.deepEqual(externalCalls, []);

    // Removing an off-page message with the chat's only attachments clears and hides Files.
    listedAttachments = [];
    await act(async () => {
      updateListener?.({
        id: "c1",
        messages: [],
        messageDelta: { totalMessages: 2, tailCount: 2, removedIds: ["m1"] }
      } as unknown as ConversationUpdate);
    });
    assert.equal(listCalls, 3, "messageDelta.removedIds refreshes inventory");
    assert.equal(renderer!.root.findAll(byTestId("chat-side-files")).length, 0, "Files section hides when all attachments are removed");

    // Failed fetch surfaces error status instead of silently hiding.
    failList = true;
    await act(async () => {
      updateListener?.({
        id: "c1",
        messages: [],
        messageDelta: { totalMessages: 1, tailCount: 1, removedIds: ["m2"] }
      } as unknown as ConversationUpdate);
    });
    assert.equal(renderer!.root.findAll(byTestId("chat-side-files-error")).length, 1);
  } finally {
    if (renderer) act(() => renderer!.unmount());
    host.consensus = prevBridge;
  }
});

test("FilePanel renders a distinct truncation warning for truncated attached text files", async () => {
  const host = window as unknown as { consensus: unknown };
  const prevBridge = host.consensus;
  const renderWithTruncated = async (truncated: boolean): Promise<string> => {
    host.consensus = {
      readFilePreview: async () => ({
        kind: "markdown",
        path: `/tmp/open-copies/${truncated ? "trunc" : "full"}/app.md`,
        realPath: `/tmp/open-copies/${truncated ? "trunc" : "full"}/app.md`,
        absolutePath: `/tmp/open-copies/${truncated ? "trunc" : "full"}/app.md`,
        size: truncated ? 3 * 1024 * 1024 : 50,
        text: "# Body",
        editable: false,
        truncated,
        readOnlyReason: truncated
          ? "This file is outside the project and only its start is shown, so it opens read-only."
          : "This file is outside the project, so it opens read-only."
      }),
      watchFilePreview: async () => undefined,
      unwatchFilePreview: async () => undefined,
      releaseFilePreview: async () => undefined,
      onFilePreviewChanged: () => noop
    };
    let renderer: ReturnType<typeof create> | undefined;
    try {
      await act(async () => {
        renderer = create(
          <TooltipProvider>
            <FilePanel
              conversationId="c1"
              target={{ kind: "file", path: `/tmp/open-copies/${truncated ? "trunc" : "full"}/app.md`, displayTitle: "app.md" }}
              onClose={noop}
              openOutside={noop}
            />
          </TooltipProvider>
        );
      });
      return textOf(renderer!.root);
    } finally {
      if (renderer) act(() => renderer!.unmount());
    }
  };
  try {
    const fullText = await renderWithTruncated(false);
    const truncatedText = await renderWithTruncated(true);
    assert.notEqual(truncatedText, fullText, "truncated attachment must display a warning distinct from a complete read-only attachment");
    assert.ok(truncatedText.length > fullText.length, "truncated notice adds truncation detail");
  } finally {
    host.consensus = prevBridge;
  }
});

test("ChatMembersPanel preserves expanded Archived artifacts across drill-down unmount and remount", () => {
  globalThis.localStorage?.clear();
  const host = window as unknown as { consensus: unknown };
  const prevBridge = host.consensus;
  host.consensus = {
    listMachines: async () => ({ machines: [], status: [] })
  };
  const archived = makeArtifact({ id: "a-arch", name: "Old Spec", archivedAt: "2026-12-05T10:00:00.000Z" });
  const renderPanel = () => (
    <TooltipProvider>
      <ChatMembersPanel
        conversationId="chat-arch-1"
        rows={{ current: [], previous: [] }}
        activity={sessionsMemberActivity([])}
        runIdsByParticipantId={new Map()}
        memberTitle={() => ""}
        onOpenMember={noop}
        artifacts={{ items: [archived], onOpenArtifact: noop, onCreateArtifact: noop }}
        onClose={noop}
      />
    </TooltipProvider>
  );
  let renderer: ReturnType<typeof create> | undefined;
  try {
    act(() => { renderer = create(renderPanel()); });
    assert.equal(renderer!.root.findAll(byTestId("chat-side-artifact-row")).length, 0);
    act(() => renderer!.root.find(byTestId("chat-side-artifacts-archived-toggle")).props.onClick());
    assert.equal(renderer!.root.findAll(byTestId("chat-side-artifact-row")).length, 1);
    act(() => renderer!.unmount());

    act(() => { renderer = create(renderPanel()); });
    assert.equal(renderer!.root.findAll(byTestId("chat-side-artifact-row")).length, 1, "Archived section stays expanded after Back");
  } finally {
    if (renderer) act(() => renderer!.unmount());
    globalThis.localStorage?.clear();
    host.consensus = prevBridge;
  }
});

test("ArtifactsPanel keeps create form open under React 18 StrictMode createRoot replay and Back invokes onBack", async () => {
  const host = window as unknown as { consensus: unknown };
  const prevBridge = host.consensus;
  host.consensus = {
    listArtifacts: async () => ({ ok: true, value: [] }),
    onArtifactsUpdated: () => noop
  };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let backCalls = 0;
  try {
    await domAct(async () => {
      root.render(
        <React.StrictMode>
          <TooltipProvider>
            <ArtifactsPanel
              conversationId="c1"
              members={["user"]}
              artifacts={[]}
              createRequest={1}
              onSelect={noop}
              onBack={() => { backCalls += 1; }}
              onClose={noop}
            />
          </TooltipProvider>
        </React.StrictMode>
      );
    });
    assert.ok(container.querySelector("input"), "create form input stays mounted after StrictMode double-effect replay");
    assert.ok(container.querySelector("textarea"), "create form textarea stays mounted after StrictMode replay");
    const backBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Back to side panel"]');
    assert.ok(backBtn, "Back button is rendered");
    domAct(() => { backBtn!.click(); });
    assert.equal(backCalls, 1);
  } finally {
    domAct(() => { root.unmount(); });
    container.remove();
    host.consensus = prevBridge;
  }
});

test("useArtifacts openCreateArtifact triggers createRequest and openAttachment drops stale tokens", async () => {
  resetChatSlotPanelStoreForTests();
  const host = window as unknown as { consensus: unknown };
  const prevBridge = host.consensus;
  host.consensus = {
    listArtifacts: async () => ({ ok: true, value: [] }),
    onArtifactsUpdated: () => noop
  };
  let latest: ArtifactsState | undefined;
  const Harness = ({ id }: { id: string }): null => {
    latest = useArtifacts(id);
    return null;
  };
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(<Harness id="chat-1" />);
    });
    act(() => { latest!.openCreateArtifact(); });
    assert.equal(latest!.panelOpen, true);
    assert.equal(latest!.selectedId, undefined);
    assert.equal(latest!.createRequest, 1);

    const token1 = latest!.beginFileOpen();
    const token2 = latest!.beginFileOpen();
    act(() => {
      latest!.openAttachment({
        attachmentId: "img-2",
        filename: "two.png",
        dataUrl: "data:image/png;base64,Mg==",
        conversationId: "chat-1",
        requestToken: token2
      });
    });
    assert.equal(latest!.fileTarget?.kind === "attachment" ? latest!.fileTarget.attachmentId : undefined, "img-2");
    assert.equal(latest!.createRequest, undefined);

    act(() => {
      latest!.openAttachment({
        attachmentId: "img-1",
        filename: "one.png",
        dataUrl: "data:image/png;base64,MQ==",
        conversationId: "chat-1",
        requestToken: token1
      });
    });
    assert.equal(latest!.fileTarget?.kind === "attachment" ? latest!.fileTarget.attachmentId : undefined, "img-2");
  } finally {
    if (renderer) act(() => renderer!.unmount());
    resetChatSlotPanelStoreForTests();
    host.consensus = prevBridge;
  }
});

test("useChatSessionsChrome treats open artifacts/files as side panel open and closes them on toggle", () => {
  resetChatSlotPanelStoreForTests();
  let closedArtifacts = 0;
  let latestHeader: ReturnType<typeof useChatSessionsChrome>["header"] | undefined;
  const Harness = ({ artifactsOpen }: { artifactsOpen: boolean }): null => {
    const rightPanel = useChatRightPanel("chat-chrome");
    const chrome = useChatSessionsChrome({
      sessions: { runningMemberCount: 0, formerRows: [], tasksByMember: new Map(), mainSessionId: "m1", memberTitle: () => "", isFormerMember: () => false } as never,
      view: "sessions",
      rightPanel,
      participantsById: new Map(),
      artifactsOpen,
      closeArtifacts: () => { closedArtifacts += 1; }
    });
    latestHeader = chrome.header;
    return null;
  };
  let renderer: ReturnType<typeof create> | undefined;
  try {
    act(() => { renderer = create(<Harness artifactsOpen={true} />); });
    assert.equal(latestHeader?.members?.open, true);
    act(() => { latestHeader!.members!.onToggle(); });
    assert.equal(closedArtifacts, 1);
  } finally {
    if (renderer) act(() => renderer!.unmount());
    resetChatSlotPanelStoreForTests();
  }
});
