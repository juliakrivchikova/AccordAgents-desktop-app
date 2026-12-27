import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage, ChatParticipant } from "../../../shared/types";
import { ChatMessageItem } from "./chat-message-item";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";

const NOW = "2026-12-14T10:00:00.000Z";

const drew = { id: "p-drew", handle: "drew", roleConfigId: "software-engineer", kind: "claude-code" } as ChatParticipant;

function message(role: ChatMessage["role"], metadata: ChatMessage["metadata"]): ChatMessage {
  return { id: "m-1", role, content: "@drew finish the report /goal", createdAt: NOW, status: "done", metadata } as ChatMessage;
}

function renderMessage(item: ChatMessage): ReactTestInstance {
  const noop = (): void => undefined;
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMessageItem
          activityDisclosure={{ expandedProcessingTranscriptMessageIds: new Set<string>() } as unknown as ChatActivityDisclosureState}
          message={item}
          conversationId="chat-1"
          participants={[drew]}
          participantStatusById={new Map()}
          busy={false}
          onApproveMentions={noop}
          onRejectMentions={noop}
          onRespondToChoice={noop}
          onToggleReaction={noop}
        />
      </TooltipProvider>
    );
  });
  return renderer!.root;
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

function highlightedGoalCommands(root: ReactTestInstance): number {
  return root.findAll((node) => typeof node.type === "string" && node.type === "span" && textOf(node) === "/goal").length;
}

test("/goal is highlighted as a command in a User message that carries the goal metadata", () => {
  const root = renderMessage(message("user", { nativeCommand: { name: "goal", objective: "finish the report" } }));
  assert.equal(highlightedGoalCommands(root), 1);
});

test("/goal stays plain text in a User message without the goal metadata", () => {
  const root = renderMessage(message("user", {}));
  assert.equal(highlightedGoalCommands(root), 0);
  assert.match(textOf(root), /finish the report \/goal/);
});

test("/goal stays plain text in an agent message, even one that carries the metadata", () => {
  const root = renderMessage(message("participant", { nativeCommand: { name: "goal", objective: "finish the report" } }));
  assert.equal(highlightedGoalCommands(root), 0);
  assert.match(textOf(root), /finish the report \/goal/);
});
