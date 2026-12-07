import assert from "node:assert/strict";
import test from "node:test";
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { Conversation } from "../../../shared/types";
import { DEFAULT_SETTINGS } from "../../app/constants";
import { useArtifacts } from "../artifacts/use-artifacts";
import { ChatConversationView } from "./chat-conversation-view";
import { DREW, GERA, at, chatMessage } from "./chat-sessions-fixtures.test";

// jsdom draws no frames; the timeline pins and measures in them.
if (typeof window.requestAnimationFrame !== "function") {
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => window.setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = (handle: number): void => window.clearTimeout(handle);
}

// The main process answers nothing: every call resolves to an empty list (it
// reads as an empty object too), every subscription is a no-op.
window.consensus = new Proxy({}, {
  get: (_target, name) => typeof name === "string" && name.startsWith("on")
    ? () => () => undefined
    : async () => []
}) as typeof window.consensus;

const noop = (): void => undefined;
const NO_STATUSES = new Map();
const asyncFalse = async (): Promise<boolean> => false;
const asyncVoid = async (): Promise<void> => undefined;

function classicChat(id: string, count: number): Conversation {
  const messages = Array.from({ length: count }, (_, index) => index % 2 === 0
    ? chatMessage(`${id}-ask-${index}`, "user", index % 60, { content: `Question ${index}: what about **this**?` })
    : chatMessage(`${id}-reply-${index}`, "participant", index % 60, {
      participantId: index % 4 === 1 ? DREW.id : GERA.id,
      participantLabel: index % 4 === 1 ? "drew" : "gera",
      content: `Answer ${index}.\n\n- one \`item\`\n- two`
    }));
  return {
    id, title: id, kind: "chat", createdAt: at(0), updatedAt: at(59), messages, findings: [],
    metadata: { participants: [DREW, GERA] }
  } as unknown as Conversation;
}

const VIEWPORT = 600;
const ROW = 140;

// A layout jsdom does not have: the timeline is a fixed viewport over the
// virtualizer's content, each of its rows ROW tall.
const scrollTops = new WeakMap<Element, number>();
const isTimeline = (element: Element): boolean => element.classList.contains("chat-timeline");
const contentHeight = (element: Element): number =>
  Math.max(VIEWPORT, Number.parseFloat((element.firstElementChild as HTMLElement | null)?.style.height ?? "") || 0);
const layout: Record<string, (element: Element) => number> = {
  clientHeight: (element) => (isTimeline(element) ? VIEWPORT : 0),
  offsetHeight: (element) => (isTimeline(element) ? VIEWPORT : element.classList.contains("virtual-timeline-item") ? ROW : 0),
  offsetWidth: () => 800,
  scrollHeight: (element) => (isTimeline(element) ? contentHeight(element) : 0)
};
for (const [property, read] of Object.entries(layout)) {
  Object.defineProperty(window.HTMLElement.prototype, property, { configurable: true, get() { return read(this as Element); } });
}
Object.defineProperty(window.Element.prototype, "scrollTop", {
  configurable: true,
  get() { return scrollTops.get(this as Element) ?? 0; },
  set(value: number) {
    const element = this as Element;
    scrollTops.set(element, Math.max(0, Math.min(value, (isTimeline(element) ? contentHeight(element) : 0) - VIEWPORT)));
  }
});
const realRect = window.Element.prototype.getBoundingClientRect;
window.Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element): DOMRect {
  return this.classList.contains("virtual-timeline-item")
    ? ({ x: 0, y: 0, top: 0, left: 0, right: 800, bottom: ROW, width: 800, height: ROW, toJSON: () => ({}) } as DOMRect)
    : realRect.call(this);
};

/** Which components drew in each commit, told apart the way React DevTools
 *  does: a fiber object not current in the previous commit that performed work. */
function renderCounter(root: Root) {
  let seen = new Set<object>();
  let commits: Array<Map<string, number>> = [];
  const onRender = (): void => {
    const counts = new Map<string, number>();
    const next = new Set<object>();
    const visit = (start: any): void => {
      for (let fiber = start; fiber; fiber = fiber.sibling) {
        if (fiber.type && typeof fiber.type !== "string") {
          next.add(fiber);
          if (!seen.has(fiber) && (fiber.flags & 1) === 1) {
            // A memo component's fiber may hold the inner function; its element type has the name.
            const named = fiber.elementType ?? fiber.type;
            const inner = named.type ?? named.render ?? named;
            const name = named.displayName ?? inner.displayName ?? inner.name ?? "anonymous";
            counts.set(name, (counts.get(name) ?? 0) + 1);
          }
        }
        visit(fiber.child);
      }
    };
    visit((root as any)._internalRoot.current);
    seen = next;
    commits.push(counts);
  };
  return {
    onRender,
    /** The commits since the last take, and how often a component drew in them. */
    take: () => {
      const taken = commits;
      commits = [];
      const drawn = (name: string): number => taken.reduce((sum, counts) => sum + (counts.get(name) ?? 0), 0);
      return { commits: taken, drawn };
    }
  };
}

function View(props: { conversation: Conversation; onRender: () => void }): JSX.Element {
  // The app's own artifacts list, answered once and never changed here.
  const artifacts = useArtifacts(undefined);
  return (
    <Profiler id="chat" onRender={props.onRender}>
      <TooltipProvider>
        <ChatConversationView
          key={props.conversation.id}
          conversation={props.conversation}
          settings={DEFAULT_SETTINGS}
          isRunning={false}
          participantStatusById={NO_STATUSES}
          hasOlderMessages={false}
          olderMessagesLoading={false}
          onLoadOlderMessages={noop}
          onLoadMessagePageForMessage={asyncFalse}
          artifacts={artifacts}
          onSend={asyncFalse}
          onSendThread={asyncFalse}
          onApproveMentions={noop}
          onRejectMentions={noop}
          onRespondToChoice={noop}
          onToggleReaction={noop}
          onRespondToAppToolApproval={asyncVoid}
          onCompactParticipant={noop}
          onJumpToParticipantLastMessage={noop}
        />
      </TooltipProvider>
    </Profiler>
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
}

test("a chat opens in one drawing of its view with its rows, and scrolling draws only the timeline", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const counter = renderCounter(root);
  await act(async () => root.render(<View conversation={classicChat("chat-a", 60)} onRender={counter.onRender} />));
  await settle();
  counter.take();

  await act(async () => root.render(<View conversation={classicChat("chat-b", 60)} onRender={counter.onRender} />));
  await settle();
  const opened = counter.take();
  // State set anew to an equal value as it mounted (an empty set) drew the
  // whole view and its timeline a second time.
  assert.equal(opened.drawn("ChatConversationView"), 1, "the view draws once as it opens");
  // A new timeline started without a size: its rows came a commit later.
  assert.ok((opened.commits[0]?.get("ChatTimelineMessageRow") ?? 0) > 0, "the rows come with the view's first commit");

  const timeline = host.querySelector<HTMLElement>(".chat-timeline")!;
  for (let step = 1; step <= 10; step += 1) {
    await act(async () => {
      timeline.scrollTop = Math.max(0, timeline.scrollHeight - VIEWPORT - step * 300);
      timeline.dispatchEvent(new window.Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  await settle();
  const scrolled = counter.take();
  assert.ok(scrolled.drawn("ChatTimelineMessageRow") > 0, "rows come into view");
  assert.equal(scrolled.drawn("ChatConversationView"), 0, "the view is not drawn again while scrolling");
  assert.equal(scrolled.drawn("ChatComposer"), 0, "nor the composer");

  await act(async () => root.unmount());
  host.remove();
});
