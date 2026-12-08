import assert from "node:assert/strict";
import React, { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ArtifactsPanel } from "../artifacts/artifacts-panel";
import { useArtifacts, type ArtifactsState } from "../artifacts/use-artifacts";
import { FilePanel } from "../files/file-panel";
import { ChatMembersPanel } from "./chat-members-panel";
import { resetChatSlotPanelStoreForTests } from "./chat-right-panel-store";
import { useChatSessionsChrome } from "./use-chat-sessions-chrome";
import { useChatRightPanel } from "./use-chat-right-panel";
import { sessionsMemberActivity } from "../../../shared/mainSessionView";
import { noop, textOf, byTestId, makeArtifact } from "./chat-side-panel-sections.test-helpers";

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
        // An attachment's open copy is made read-only on disk (0444).
        readOnlyReason: truncated
          ? "Only the start of this file is shown, so it cannot be edited here."
          : "You do not have permission to change this file."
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
