// An answered card stays inside the turn that asked it, where it was asked,
// and the turn's work goes on under it (the User, 2026-12-13: «почему
// отвеченные карточки внизу таймлайна?»), in both views, running and done.
import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatAgentActivityEvent, ChatAppToolApproval, ChatMessage } from "../../../shared/types";
import { withReplyCardEvents } from "../../../shared/replyCards";
import { ChatSessionsCappedRows, newestActivityBlocks, SESSIONS_ACTIVITY_ROWS_MAX } from "./chat-activity-rows";
import { ChatMessageItem } from "./chat-message-item";
import { ChatReplyCardsProvider } from "./chat-reply-cards";
import { ChatSessionsPresentationContext } from "./chat-member-mark";
import { ChatSessionsTimelineRow } from "./chat-sessions-timeline-row";
import { MAIN, chatMessage, sessionsConversation } from "./chat-sessions-fixtures.test";
import { itemProps, noop, sessionsOf, textOf } from "./chat-sessions-activity-fixtures.test";

const at = (second: number): string => `2026-12-13T10:00:${String(second).padStart(2, "0")}.000Z`;
const step = (id: string, detail: string, offset: number, second: number, label = "Running command"): ChatAgentActivityEvent =>
  ({ id, sequence: Number(id.replace(/\D/g, "")), kind: "command", label, detail, createdAt: at(second), afterContentLength: offset });
const card = (runId: string): ChatAppToolApproval => ({
  id: "card-color", conversationId: "chat-sessions", requesterParticipantId: MAIN.id, requesterHandle: MAIN.handle, requesterRoleConfigId: "main-session",
  toolName: "app_tool_permission", capability: "permissions.request", status: "approved", summary: "Color", createdAt: at(4), updatedAt: at(6),
  request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion",
    userQuestion: { questions: [{ id: "q1", header: "Color", question: "Pick a color", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] } },
  questionAnswers: { q1: { selected: ["Red"] } }, resumeContext: { runId, triggerMessageId: "u1" }
} as ChatAppToolApproval);

const FIRST = "Starting.";
const TEXT = `${FIRST}\n\nYou picked Red.`;
const events = (): ChatAgentActivityEvent[] => [
  step("s1", "echo one", FIRST.length, 2), step("s2", "Pick a color", FIRST.length, 3, "AskUserQuestion"), step("s3", "echo two", TEXT.length, 20)
];

/** Top to bottom: words, folds, the live line, cards. */
function orderOf(root: ReactTestInstance): string[] {
  const found: string[] = [];
  const walk = (node: ReactTestInstance | string): void => {
    if (typeof node === "string") return;
    const testId = typeof node.type === "string" ? node.props["data-testid"] : undefined;
    const className = typeof node.type === "string" && typeof node.props.className === "string" ? node.props.className.split(/\s+/) : [];
    if (testId === "chat-reply-card") return void found.push("card");
    if (testId === "chat-steps-fold" || testId === "chat-sessions-step-fold" || testId === "chat-sessions-run-fold") return void found.push("steps");
    if (testId === "chat-live-step") return void found.push("live");
    if (testId === "chat-live-steps-rows") return;
    if (className.includes("chat-sessions-activity-words") || className.includes("markdown-text") || className.includes("streaming-message-text")) {
      return void found.push(`text:${textOf(node).trim()}`);
    }
    node.children.forEach(walk);
  };
  walk(root);
  return found;
}

const sessions = sessionsOf(sessionsConversation());
const running = (id: string): ChatMessage => chatMessage(id, "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: `run-${id}` } });
const done = (id: string): ChatMessage => chatMessage(id, "participant", 12, {
  participantId: MAIN.id, status: "done", content: "Done.",
  metadata: { runId: `run-${id}`, workedMs: 20_000, activityEvents: events(), processingTranscript: { content: `${TEXT}\n\nDone.`, capturedAt: at(30), originalLength: TEXT.length + 7 } }
});
const props = (message: ChatMessage, live: boolean): Parameters<typeof ChatMessageItem>[0] => itemProps(message, {
  replyCards: [card(message.metadata!.runId as string)], onStopRun: noop,
  ...(live ? { liveProgress: { participantLabel: "main", state: "running" as const, partialContent: TEXT, activityEvents: events() } } : {})
});
const sessionsTree = (message: ChatMessage, live: boolean): JSX.Element => (
  <TooltipProvider>
    <ChatSessionsPresentationContext.Provider value>
      <ChatSessionsTimelineRow itemProps={props(message, live)} context={{ sessions, onOpenMember: noop, onOpenTask: noop }} />
    </ChatSessionsPresentationContext.Provider>
  </TooltipProvider>
);
const classicTree = (message: ChatMessage, live: boolean): JSX.Element => <TooltipProvider><ChatMessageItem {...props(message, live)} /></TooltipProvider>;

for (const [view, tree] of [["sessions", sessionsTree], ["classic", classicTree]] as const) {
  test(`${view} view, running: the card after the step it was asked in, the work under it, the live line last`, () => {
    const renderer = create(tree(running(`r-${view}`), true));
    assert.deepEqual(orderOf(renderer.root), [`text:${FIRST}`, "steps", "card", "text:You picked Red.", "live"]);
    act(() => renderer.unmount());
  });
}

test("sessions view, done: each block of steps its own folded line, the card visible where it was asked, the final text last", () => {
  const renderer = create(sessionsTree(done("d-sessions"), false));
  assert.deepEqual(orderOf(renderer.root), [`text:${FIRST}`, "steps", "card", "text:You picked Red.", "steps", "text:Done."]);
  act(() => renderer.unmount());
});

test("classic view, done: the card above the final text, which came after it", () => {
  const renderer = create(classicTree(done("d-classic"), false));
  const order = orderOf(renderer.root);
  assert.deepEqual(order.slice(-2), ["card", "text:Done."]);
  act(() => renderer.unmount());
});

test("a card asked early in a long reply is never hidden behind \"N earlier steps\" nor counted among them", () => {
  const many = Array.from({ length: SESSIONS_ACTIVITY_ROWS_MAX + 10 }, (_, index) => step(`m${index + 1}`, `echo ${index}`, 0, 2 + index));
  const early = { ...card("run-long"), createdAt: at(3) };
  const placed = withReplyCardEvents(many, [early]).sort((left, right) => left.sequence - right.sequence);
  const blocks = newestActivityBlocks(placed.map((event) => ({ kind: "activity", event })), SESSIONS_ACTIVITY_ROWS_MAX);
  assert.equal(blocks.blocks.filter((block) => block.event.id.startsWith("reply-card:")).length, 1);
  assert.equal(blocks.hidden, 10);
  const renderer = create(
    <TooltipProvider><ChatReplyCardsProvider item={itemProps(done("d-long"), { replyCards: [early] })}><ChatSessionsCappedRows events={placed} /></ChatReplyCardsProvider></TooltipProvider>
  );
  assert.equal(renderer.root.findAll((node) => node.props["data-testid"] === "chat-reply-card" && typeof node.type === "string").length, 1);
  assert.match(textOf(renderer.root.find((node) => node.props["data-testid"] === "chat-sessions-activity-earlier" && typeof node.type === "string")), /10 earlier steps/);
  act(() => renderer.unmount());
});
