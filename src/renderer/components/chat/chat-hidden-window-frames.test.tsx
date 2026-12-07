import assert from "node:assert/strict";
import test from "node:test";
import { act, type MutableRefObject } from "react";
import { createRoot } from "react-dom/client";

import type { ChatMessage, ReviewProgress } from "../../../shared/types";
import type { ChatTimelineRow } from "./chat-conversation-data";
import { useChatConversationViewport } from "./use-chat-conversation-viewport";
import { useChatTimelineItems } from "./chat-timeline-virtualizer";

// A window behind other windows (or minimized) draws no frames: the browser
// keeps every requestAnimationFrame callback until the window shows again.
// During the test this one never draws until the test says so.
const waitingFrames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
function holdFrames(): () => void {
  const realRequest = window.requestAnimationFrame;
  const realCancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    const id = nextFrame++;
    waitingFrames.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id: number): void => {
    waitingFrames.delete(id);
  };
  return () => {
    window.requestAnimationFrame = realRequest;
    window.cancelAnimationFrame = realCancel;
    waitingFrames.clear();
  };
}
function drawFrame(): void {
  const callbacks = [...waitingFrames.values()];
  waitingFrames.clear();
  for (const callback of callbacks) callback(performance.now());
}

const VIEWPORT = 300;
// The timeline's content height: rows measured after a render grow it.
let contentHeight = 2000;
function installScroller(node: HTMLDivElement): void {
  if (Object.getOwnPropertyDescriptor(node, "scrollHeight")) return;
  let top = 0;
  const height = (): number => Math.max(VIEWPORT, contentHeight);
  Object.defineProperty(node, "clientHeight", { configurable: true, get: () => VIEWPORT });
  Object.defineProperty(node, "offsetHeight", { configurable: true, get: () => VIEWPORT });
  Object.defineProperty(node, "scrollHeight", { configurable: true, get: height });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => { top = Math.max(0, Math.min(value, height() - VIEWPORT)); }
  });
  node.scrollTo = ((options: ScrollToOptions) => { node.scrollTop = options.top ?? node.scrollTop; }) as typeof node.scrollTo;
}

function reply(step: number): ChatMessage {
  return {
    id: "reply",
    role: "participant",
    participantId: "main",
    content: `step ${step}`,
    createdAt: "2026-12-01T06:00:00.000Z",
    status: "pending"
  };
}

function progress(step: number): ReviewProgress {
  return {
    runId: "run-1",
    phase: "debate",
    message: "@main is responding.",
    createdAt: new Date(Date.UTC(2026, 11, 1, 6, 0, step)).toISOString(),
    agentProgress: { participantId: "main", participantLabel: "@main", state: "running", messageId: "reply", activity: `Ran step ${step}` }
  };
}

let timeline: HTMLDivElement | null = null;

function Timeline(props: { step: number }): JSX.Element {
  const asked: ChatMessage = { id: "asked", role: "user", content: "go", createdAt: "2026-12-01T05:59:59.000Z", status: "done" };
  const messages = [asked, reply(props.step)];
  const rows: ChatTimelineRow[] = messages.map((message) => ({ type: "message", id: message.id, message }));
  const viewport = useChatConversationViewport({
    conversationId: "chat-1",
    messages,
    topLevelMessages: messages,
    threadSummaries: new Map(),
    setSelectedThreadRootId: () => undefined,
    chatTimelineRows: rows,
    hasOlderMessages: false,
    olderMessagesLoading: false,
    draft: "",
    isRunning: true,
    pendingApprovalCount: 0,
    latestMessage: messages[1],
    latestProgress: progress(props.step),
    thinkingSignature: "",
    onLoadOlderMessages: () => undefined,
    onLoadMessagePageForMessage: async () => false
  });
  const items = useChatTimelineItems(viewport.timeline);
  return (
    <div ref={viewport.viewRef}>
      <div
        className="chat-timeline"
        ref={(node) => {
          if (node) installScroller(node);
          (viewport.timeline.timelineRef as MutableRefObject<HTMLDivElement | null>).current = node;
          timeline = node;
        }}
      >
        {items.map((item) => <div key={item.key} data-index={item.index}>{rows[item.index]?.id}</div>)}
      </div>
    </div>
  );
}

test("a window that draws no frames does not pile up a frame per chat update", async () => {
  const releaseFrames = holdFrames();
  try {
    await pileUpThenDraw();
  } finally {
    releaseFrames();
  }
});

async function pileUpThenDraw(): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Timeline step={0} />));
  for (let step = 1; step <= 300; step += 1) {
    await act(async () => root.render(<Timeline step={step} />));
  }
  // Each one held the chat as its update drew it: on a day behind other
  // windows they filled the window's memory (Sentry J, 2026-11-30).
  assert.ok(waitingFrames.size <= 3, `${waitingFrames.size} frames wait for the window to draw`);

  // Shown again, the frames scroll to the newest message as before: the
  // update scrolls at once, and its rows, measured after, grow the timeline.
  // The 80 and 180 ms scrolls are held back to see what the frames do.
  const realSetTimeout = window.setTimeout;
  window.setTimeout = ((() => 0) as unknown) as typeof window.setTimeout;
  try {
    assert.ok(timeline, "the timeline is drawn");
    await act(async () => root.render(<Timeline step={301} />));
    assert.equal(timeline!.scrollTop, timeline!.scrollHeight - VIEWPORT);
    contentHeight += 400;
    drawFrame();
    assert.equal(timeline!.scrollTop, timeline!.scrollHeight - VIEWPORT, "the first frame scrolls to the new end");
    contentHeight += 400;
    drawFrame();
    assert.equal(timeline!.scrollTop, timeline!.scrollHeight - VIEWPORT, "the second frame scrolls to the new end");
    drawFrame();
    assert.equal(waitingFrames.size, 0, "no frame is left waiting once both ran");
  } finally {
    window.setTimeout = realSetTimeout;
  }
  await act(async () => root.unmount());
  host.remove();
}
