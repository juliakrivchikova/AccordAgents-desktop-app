// The main session's turn that answers a member shows like any reply: its
// words, its steps and its answered cards in place, running and finished;
// only its reply to the member is the "Replied" row at the end (the User,
// 2026-12-13: «нахера в ответ участнику писать что-то для меня?»).
import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatAgentActivityEvent, ChatAppToolApproval, ChatMessage } from "../../../shared/types";
import { ChatSessionsTimelineRow } from "./chat-sessions-timeline-row";
import { MAIN, sessionsConversation } from "./chat-sessions-fixtures.test";
import { itemProps, noop, sessionsOf, textOf } from "./chat-sessions-activity-fixtures.test";

const at = (second: number): string => `2026-11-20T10:05:${String(second).padStart(2, "0")}.000Z`;
const WORDS = "Checked the config.";
const ANSWER = "Use the staging config.";
const TEXT = `${WORDS}\n\n${ANSWER}`;
const steps = (): ChatAgentActivityEvent[] => [
  { id: "s1", sequence: 1, kind: "command", label: "Running command", detail: "cat config.json", createdAt: at(2), afterContentLength: WORDS.length }
];
const card: ChatAppToolApproval = {
  id: "card-env", conversationId: "chat-sessions", requesterParticipantId: MAIN.id, requesterHandle: MAIN.handle, requesterRoleConfigId: "main-session",
  toolName: "app_tool_permission", capability: "permissions.request", status: "approved", summary: "Env", createdAt: at(3), updatedAt: at(4),
  afterContentLength: WORDS.length, afterActivitySequence: 1,
  request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion",
    userQuestion: { questions: [{ id: "q1", header: "Env", question: "Which env?", options: [{ label: "Staging" }, { label: "Prod" }], multiSelect: false, allowsOther: true }] } },
  questionAnswers: { q1: { selected: ["Staging"] } }, resumeContext: { runId: "run-answer", triggerMessageId: "drew-asks" }
} as ChatAppToolApproval;

/** Top to bottom: words, step folds and live lines, cards, the Replied row, other text. */
function orderOf(root: ReactTestInstance): string[] {
  const found: string[] = [];
  const walk = (node: ReactTestInstance | string): void => {
    if (typeof node === "string") return;
    const testId = typeof node.type === "string" ? node.props["data-testid"] : undefined;
    const className = typeof node.type === "string" && typeof node.props.className === "string" ? node.props.className.split(/\s+/) : [];
    if (testId === "chat-reply-card") return void found.push("card");
    if (testId === "chat-replies") return void found.push(`replied:${textOf(node.find((item) => typeof item.type === "string" && typeof item.props.className === "string" && item.props.className.includes("chat-delegation-line")))}`);
    if (testId === "chat-steps-fold" || testId === "chat-sessions-step-fold" || testId === "chat-sessions-run-fold" || testId === "chat-step-run") return void found.push("steps");
    if (testId === "chat-live-step") return void found.push("live");
    if (className.includes("chat-sessions-activity-words") || className.includes("markdown-text")) return void found.push(`text:${textOf(node).trim()}`);
    node.children.forEach(walk);
  };
  walk(root);
  return found;
}

function render(answer: ChatMessage, live: boolean): ReactTestInstance {
  const conversation = sessionsConversation();
  const messages = conversation.messages.map((message) => message.id === "main-answer" ? answer : message);
  const sessions = sessionsOf({ ...conversation, messages })!;
  assert.equal(sessions.repliedByMessageId.has("main-answer"), Boolean(answer.content), "it answers drew once it says something");
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatSessionsTimelineRow
          itemProps={itemProps(answer, {
            replyCards: [card], onStopRun: noop,
            ...(live ? { liveProgress: { participantLabel: "main", state: "running" as const, partialContent: TEXT, activityEvents: steps() } } : {})
          })}
          context={{ sessions, onOpenMember: noop, onOpenTask: noop }}
        />
      </TooltipProvider>
    );
  });
  return renderer!.root;
}

const base = sessionsConversation().messages.find((message) => message.id === "main-answer")!;

test("running: its words, its step and its card in place; its answer after them is the Replied row at the end", () => {
  const answer = { ...base, status: "pending" as const, content: TEXT, metadata: { ...base.metadata, runId: "run-answer", activityEvents: steps() } };
  const order = orderOf(render(answer, true));
  assert.deepEqual(order, [`text:${WORDS}`, "steps", "card", `replied:${ANSWER}`]);
});

test("the User's message joined its turn before it wrote a word to drew: its step and its card stay, with no empty Replied row", () => {
  const answer = { ...base, content: "", metadata: { ...base.metadata, runId: "run-answer", turnContinues: true as const, activityEvents: steps() } };
  assert.deepEqual(orderOf(render(answer, false)), ["steps", "card", "text:"], "its text is empty, with no row in place of it");
});

test("finished: its turn as any reply's before the Replied row; the reply to drew itself is not on the main timeline", () => {
  const answer = {
    ...base, content: ANSWER,
    metadata: { ...base.metadata, runId: "run-answer", workedMs: 6000, activityEvents: steps(), processingTranscript: { content: TEXT, capturedAt: at(9), originalLength: TEXT.length } }
  };
  const order = orderOf(render(answer, false));
  assert.deepEqual(order, [`text:${WORDS}`, "steps", "card", `replied:${ANSWER}`]);
});
