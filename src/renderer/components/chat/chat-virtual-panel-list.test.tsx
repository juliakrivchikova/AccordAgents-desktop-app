import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage } from "../../../shared/types";
import { clearProgressStore, flushProgressStoreNow, recordProgress } from "../../app/progress-store";
import { ChatMemberSessionPanel } from "./chat-member-session-panel";
import { ChatThreadPanel } from "./chat-thread-panel";
import { capturePanelScrollAnchor, panelAnchorDrift } from "./chat-virtual-panel-helpers";
import { ChatVirtualPanelList } from "./chat-virtual-panel-list";
import { ChatViewRightPanels } from "./chat-view-right-panels";
import { resetChatSlotPanelStoreForTests } from "./chat-right-panel-store";
import { useChatRightPanel, type ChatRightPanelState } from "./use-chat-right-panel";
import { DREW, MAIN, PARTICIPANTS, chatMessage, disclosure } from "./chat-sessions-fixtures.test";
import { noop, STATUSES, SETTINGS } from "./chat-sessions-panels.test-helpers";

function makeReplies(count: number): ChatMessage[] {
  return Array.from({ length: count }, (_, index) =>
    chatMessage(`m-${index}`, index % 2 === 0 ? "participant" : "user", index + 1, {
      participantId: index % 2 === 0 ? DREW.id : undefined,
      participantLabel: index % 2 === 0 ? "drew" : undefined,
      content: `Reply number ${index} with enough text to render.`
    })
  );
}

function attachVirtualScrollMetrics(body: HTMLDivElement, initialScrollTop = 0): { getScrollTop: () => number; setScrollTopRaw: (v: number) => void } {
  Object.defineProperty(body, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(body, "offsetHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(body, "scrollHeight", {
    configurable: true,
    get: () => {
      const inner = body.querySelector<HTMLDivElement>(".virtual-timeline-inner");
      return Math.max(600, Number.parseFloat(inner?.style.height ?? "0") || 600);
    }
  });
  let scrollTop = initialScrollTop;
  Object.defineProperty(body, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, Math.max(0, body.scrollHeight - 600)));
      body.dispatchEvent(new window.Event("scroll"));
    }
  });
  body.scrollTo = ((options: ScrollToOptions) => { body.scrollTop = options.top ?? body.scrollTop; }) as typeof body.scrollTo;
  return {
    getScrollTop: () => scrollTop,
    setScrollTopRaw: (v: number) => { scrollTop = v; }
  };
}

function withRaf<T>(run: () => Promise<T>): Promise<T> {
  const prevRaf = window.requestAnimationFrame;
  const prevCancel = window.cancelAnimationFrame;
  if (typeof window.requestAnimationFrame !== "function") {
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => window.setTimeout(() => cb(performance.now()), 0);
    window.cancelAnimationFrame = (id: number): void => window.clearTimeout(id);
  }
  return run().finally(() => {
    window.requestAnimationFrame = prevRaf;
    window.cancelAnimationFrame = prevCancel;
  });
}

function messagePropsFor(message: ChatMessage) {
  return {
    activityDisclosure: disclosure(),
    message,
    conversationId: "chat-virtual",
    participants: PARTICIPANTS,
    participantStatusById: STATUSES,
    busy: false,
    onApproveMentions: noop,
    onRejectMentions: noop,
    onRespondToChoice: noop,
    onToggleReaction: noop
  };
}

test("#1: jumping to an early or late reply in a 40-reply thread opens ChatThreadPanel at that reply and highlights it", async () => {
  await withRaf(async () => {
    resetChatSlotPanelStoreForTests();
    const rootMsg = chatMessage("thread-root", "user", 0, { content: "Root message" });
    const replies = makeReplies(40);
    let rightPanelState: ChatRightPanelState | undefined;

    function Harness(): JSX.Element {
      const rightPanel = useChatRightPanel("chat-thread-focus");
      rightPanelState = rightPanel;
      const panel = rightPanel.panel;
      return (
        <TooltipProvider>
          <ChatViewRightPanels
            shown={panel?.kind === "thread"}
            onStartResize={noop}
            context={{
              activityDisclosure: disclosure(),
              conversationId: "chat-thread-focus",
              participants: PARTICIPANTS,
              participantStatusById: STATUSES,
              busy: false,
              submittingChoiceIds: new Set(),
              submittingApprovalIds: new Set(),
              settings: SETTINGS,
              contextUsageByParticipant: new Map(),
              sessionsByParticipant: new Map(),
              continuedMentionRequestIds: new Set(),
              inferredParticipantRequestsByTrigger: new Map(),
              liveProgressById: new Map(),
              onApproveMentions: noop,
              onRejectMentions: noop,
              onRespondToChoice: noop,
              onToggleReaction: noop,
              onCompactParticipant: async () => undefined,
              onRespondToAppToolApproval: async () => undefined
            }}
            conversation={{ id: "chat-thread-focus", kind: "chat", title: "T", createdAt: rootMsg.createdAt, updatedAt: rootMsg.createdAt, messages: [rootMsg, ...replies], metadata: {} }}
            thread={panel?.kind === "thread" ? {
              root: rootMsg,
              summary: { replies, countedReplies: replies },
              draft: "",
              focus: panel.focus,
              restoreAnchor: panel.restoreAnchor,
              onDraftChange: noop,
              onSend: async () => true,
              onClose: rightPanel.close
            } : undefined}
          />
        </TooltipProvider>
      );
    }

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await domAct(async () => { root.render(<Harness />); });
      await domAct(async () => {
        rightPanelState!.selectThread("thread-root", "m-2");
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      const reply3 = host.querySelector<HTMLElement>('[data-message-id="m-2"]');
      assert.ok(reply3, "reply #3 must be mounted when focused");
      assert.ok(reply3.classList.contains("message-focused"), "reply #3 must be highlighted");

      // #9: a second focus within 1.6s removes .message-focused from the first element.
      const body = host.querySelector<HTMLDivElement>(".chat-thread-body")!;
      attachVirtualScrollMetrics(body, 0);
      await domAct(async () => {
        rightPanelState!.selectThread("thread-root", "m-3");
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      assert.equal(reply3.classList.contains("message-focused"), false, "first focus highlight cleared when second focus arrives");
      const reply4 = host.querySelector<HTMLElement>('[data-message-id="m-3"]');
      assert.ok(reply4?.classList.contains("message-focused"), "second focused reply receives highlight");

      // Jumping to a far off-screen reply (#35) mounts and highlights it too.
      await domAct(async () => {
        rightPanelState!.selectThread("thread-root", "m-34");
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      const reply35 = host.querySelector<HTMLElement>('[data-message-id="m-34"]');
      assert.ok(reply35, "late off-screen reply #35 must be mounted after scrolling");
      assert.ok(reply35.classList.contains("message-focused"), "late off-screen reply #35 must be highlighted");
    } finally {
      await domAct(async () => { root.unmount(); });
      host.remove();
      resetChatSlotPanelStoreForTests();
    }
  });
});

test("#2: member panel with a focus target missing from rows stays stuck to bottom and follows new messages", async () => {
  await withRaf(async () => {
    const initialMessages = makeReplies(30);
    const renderMember = (messages: ChatMessage[]) => (
      <TooltipProvider>
        <ChatMemberSessionPanel
          member={DREW} title="Long session" detail="Codex CLI" readOnly={false}
          focus={{ messageId: "queued-reply-not-in-list", nonce: 1 }}
          mainSessionId={MAIN.id} status="running" runIds={[]} messages={messages}
          messageProps={messagePropsFor} appSettings={SETTINGS} conversationId="chat-virtual"
          busy={false} hasOlderMessages={false} olderMessagesLoading={false}
          onLoadOlderMessages={noop} onSend={async () => true} onBack={noop} onClose={noop}
        />
      </TooltipProvider>
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await domAct(async () => { root.render(renderMember(initialMessages)); });
      const body = host.querySelector<HTMLDivElement>(".chat-member-session-body")!;
      const metrics = attachVirtualScrollMetrics(body, Math.max(0, body.scrollHeight - 600));
      assert.ok(host.querySelector('[data-message-id="m-29"]'), "missing focus target opens at bottom, not offset 0");
      assert.equal(host.querySelector('[data-message-id="m-0"]'), null, "oldest message is not shown at offset 0");

      const nextMessages = [
        ...initialMessages,
        chatMessage("m-30", "participant", 31, { participantId: DREW.id, participantLabel: "drew", content: "Newest reply" })
      ];
      const prevBottom = metrics.getScrollTop();
      await domAct(async () => {
        root.render(renderMember(nextMessages));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      assert.ok(metrics.getScrollTop() > prevBottom, "subsequent message advances scrollTop to bottom");
      assert.ok(host.querySelector('[data-message-id="m-30"]'), "new message is mounted while following");
    } finally {
      await domAct(async () => { root.unmount(); });
      host.remove();
    }
  });
});

test("#3 & #6: thread panel opens at root, does not pin on send/new replies, restores by anchor row, and skips progress-store re-renders", async () => {
  await withRaf(async () => {
    const rootMsg = chatMessage("thread-root", "user", 0, { content: "Root message" });
    const replies = makeReplies(40);
    replies[0] = { ...replies[0]!, status: "pending", metadata: { runId: "run-pending" } };

    let contextReads = 0;
    const contextUsageByParticipant = new Map();
    const originalGet = contextUsageByParticipant.get.bind(contextUsageByParticipant);
    contextUsageByParticipant.get = (key: string) => {
      contextReads += 1;
      return originalGet(key);
    };

    let sentCount = 0;
    const renderThread = (currentReplies: ChatMessage[], restoreAnchor?: { rowId: string; offsetInRow: number; nonce: number }) => (
      <TooltipProvider>
        <ChatThreadPanel
          activityDisclosure={disclosure()} rootMessage={rootMsg} replies={currentReplies} replyCount={currentReplies.length}
          participants={PARTICIPANTS} participantStatusById={STATUSES} conversationId="chat-thread"
          contextUsageByParticipant={contextUsageByParticipant} sessionsByParticipant={new Map()} settings={SETTINGS}
          draft="hello" busy={false} restoreAnchor={restoreAnchor} liveProgressById={new Map()}
          onDraftChange={noop}
          onSend={async () => {
            sentCount += 1;
            return true;
          }}
          onClose={noop} onApproveMentions={noop} onRejectMentions={noop} onRespondToChoice={noop}
          onToggleReaction={noop} onCompactParticipant={async () => undefined}
          continuedMentionRequestIds={new Set()} inferredParticipantRequestsByTrigger={new Map()}
          submittingApprovalIds={new Set()}
          onRespondToAppToolApproval={async () => undefined}
        />
      </TooltipProvider>
    );

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await domAct(async () => { root.render(renderThread(replies)); });
      const body = host.querySelector<HTMLDivElement>(".chat-thread-body")!;
      const metrics = attachVirtualScrollMetrics(body, 0);

      // #3a: Opens at root (offset 0), NOT at the end.
      assert.ok(host.querySelector('[data-message-id="thread-root"]'), "thread opens showing root message");
      assert.equal(host.querySelector('[data-message-id="m-39"]'), null, "thread does not open at the end");
      assert.equal(metrics.getScrollTop(), 0);

      // #3b: Sending from the thread composer and appending a reply do NOT pin thread to the bottom.
      const sendButton = host.querySelector<HTMLButtonElement>('[data-testid="chat-thread-composer"] button[aria-label="Send message"]');
      assert.ok(sendButton, "thread send button present");
      await domAct(async () => {
        sendButton.click();
        await Promise.resolve();
      });
      assert.equal(sentCount, 1);
      const withExtra = [...replies, chatMessage("m-40", "user", 41, { content: "New reply" })];
      await domAct(async () => {
        root.render(renderThread(withExtra));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.equal(metrics.getScrollTop(), 0, "send and new reply do not auto-pin thread to bottom");

      // #6: Live progress events for a pending reply do NOT re-render ChatThreadPanel.
      const readsBeforeProgress = contextReads;
      await domAct(async () => {
        for (let step = 1; step <= 4; step += 1) {
          recordProgress({
            runId: "run-pending",
            phase: "agent-progress",
            message: "Thinking",
            timestamp: `2026-12-07T00:00:0${step}.000Z`,
            agentProgress: {
              messageId: "m-0",
              participantId: DREW.id,
              agentId: DREW.id,
              agentLabel: "drew",
              state: "running",
              partialContent: "Streaming ".repeat(step),
              activity: "Thinking"
            }
          } as Parameters<typeof recordProgress>[0]);
          flushProgressStoreNow();
        }
      });
      assert.equal(contextReads, readsBeforeProgress, "ChatThreadPanel must not re-render on progress-store updates");
      await domAct(async () => { clearProgressStore(); });

      // #3c: Capture anchor row with measured heights differing from estimates, then remount and restore by anchor row.
      const syntheticBody = document.createElement("div");
      const syntheticRow = document.createElement("div");
      syntheticRow.dataset.rowId = "m-20";
      syntheticRow.style.transform = "translateY(4775px)";
      syntheticBody.append(syntheticRow);
      Object.defineProperty(syntheticBody, "scrollTop", { configurable: true, get: () => 4800 });
      const anchor = capturePanelScrollAnchor(syntheticBody);
      assert.deepEqual(anchor, { rowId: "m-20", offsetInRow: 25 });

      // Unmount (simulate opening a file panel), then remount with restoreAnchor (Back to thread).
      await domAct(async () => { root.render(<div />); });
      await domAct(async () => {
        root.render(renderThread(replies, { ...anchor!, nonce: 1 }));
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      const restoredBody = host.querySelector<HTMLDivElement>(".chat-thread-body")!;
      assert.ok(host.querySelector('[data-message-id="m-20"]'), "Back to thread mounts the saved anchor row");
      // Estimated offset before m-20 (index 22: root 160 + divider 36 + 20 * 160 = 3396) + 25 = 3421 (not raw 4800, not bottom).
      assert.equal(restoredBody.scrollTop, 3421, "Back to thread restores anchor offset through the list, not raw measured scrollTop");
    } finally {
      await domAct(async () => { clearProgressStore(); });
      await domAct(async () => { root.unmount(); });
      host.remove();
    }
  });
});

test("a row above the one left at the top, taller once drawn again, moves the body by its growth", () => {
  const rect = (top: number, height: number): DOMRect => ({ top, height, bottom: top + height }) as DOMRect;
  const body = document.createElement("div");
  body.getBoundingClientRect = () => rect(40, 500);
  const place = (rows: ReadonlyArray<[string, number, number]>): void => {
    body.replaceChildren(...rows.map(([rowId, top, height]) => {
      const row = document.createElement("div");
      row.dataset.rowId = rowId;
      row.getBoundingClientRect = () => rect(top, height);
      return row;
    }));
  };
  place([["pictures", -20, 160], ["after", 140, 190]]);
  const anchor = capturePanelScrollAnchor(body);
  assert.deepEqual(anchor, { rowId: "after", offsetInRow: -100 });
  assert.equal(panelAnchorDrift(body, anchor!), 0);
  place([["pictures", -20, 1017], ["after", 997, 190]]);
  assert.equal(panelAnchorDrift(body, anchor!), 857);
  place([["pictures", -20, 1017]]);
  assert.equal(panelAnchorDrift(body, anchor!), 0, "nothing to go by until the row is drawn");
});

test("a new rows array with the same rows does not lay every row out again", async () => {
  const rows = Array.from({ length: 300 }, (_, index) => ({ id: `r-${index}` }));
  let estimates = 0;
  const estimateSize = (): number => {
    estimates += 1;
    return 40;
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (list: readonly { id: string }[]): Promise<void> => domAct(async () => root.render(
    <ChatVirtualPanelList className="panel" rows={list} estimateSize={estimateSize} renderRow={(row) => <div>{row.id}</div>} stickToBottom={false} />
  ));
  try {
    await render(rows);
    estimates = 0;
    // A heartbeat or another member's message: every row is a new object, none added or moved.
    await render(rows.map((row) => ({ ...row })));
    assert.equal(estimates, 0, "the rows' layout stands");
    await render([...rows, { id: "r-new" }]);
    assert.ok(estimates > 0, "a new row lays them out again");
  } finally {
    await domAct(async () => root.unmount());
    host.remove();
  }
});
