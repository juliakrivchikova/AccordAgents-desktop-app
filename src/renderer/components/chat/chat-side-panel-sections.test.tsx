import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage, ConversationUpdate } from "../../../shared/types";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { ChatSideFilesSection } from "../side-panel/chat-side-files-section";
import { collectChatSideFiles, useChatSideFiles } from "./use-chat-side-files";
import { noop, click, byTestId, byAriaLabel, makeMessage } from "./chat-side-panel-sections.test-helpers";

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
