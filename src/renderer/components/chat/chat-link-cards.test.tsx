import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentProps } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { ChatInterimPost, ChatMessage } from "../../../shared/types";
import { OpenChatContext } from "./chat-cross-chat-card";
import { ChatMessageItem } from "./chat-message-item";
import { ListedChatsContext, type ListedChat } from "./listed-chats-context";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";

const disclosure = {
  expandedProcessingTranscriptMessageIds: new Set<string>(), toggleProcessingTranscript: () => undefined
} as unknown as ChatActivityDisclosureState;

const LISTED = new Map<string, ListedChat>([
  ["here", { title: "This chat", mainSessionKind: "claude-code" }],
  ["push", { title: "Починить пуш-уведомления", mainSessionKind: "codex-cli" }],
  ["docs", { title: "Документы" }]
]);

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

function draw(message: Partial<ChatMessage>, opened: string[] = [], props: Partial<ComponentProps<typeof ChatMessageItem>> = {}): ReactTestInstance {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <ListedChatsContext.Provider value={LISTED}>
        <OpenChatContext.Provider value={(id) => opened.push(id)}>
          <ChatMessageItem
            conversationId="here" participantStatusById={new Map()} activityDisclosure={disclosure}
            message={{ id: "m-1", role: "participant", participantLabel: "@taylor", content: "", status: "done", createdAt: "2026-12-24T10:00:00.000Z", ...message } as ChatMessage}
            onRespondToChoice={() => undefined} onToggleReaction={() => undefined} {...props}
          />
        </OpenChatContext.Provider>
      </ListedChatsContext.Provider>
    );
  });
  return renderer!.root;
}

const cardsOf = (root: ReactTestInstance) => root.findAll((node) => node.props?.["data-testid"] === "chat-link-card" && typeof node.type === "string");
const titleOf = (card: ReactTestInstance) => textOf(card.find((node) => node.props?.className === "chat-artifact-note-title"));

test("a reply has a card for each chat it refers to: the chat's title and agent as they are now, and it opens the chat", () => {
  const opened: string[] = [];
  const posts: ChatInterimPost[] = [{ id: "p-1", content: "Ищу в [документах](#chat:docs)", createdAt: "2026-12-24T09:59:00.000Z" }];
  const root = draw({
    content: "Это уже делают в чате **[Пуши](#chat:push)**, см. [тот же](#chat:push).", metadata: { interimPosts: posts } as ChatMessage["metadata"]
  }, opened);
  const cards = cardsOf(root);
  assert.deepEqual(cards.map(titleOf), ["Документы", "Починить пуш-уведомления"]);
  assert.equal(cards[1]!.find((node) => node.props?.["data-provider-kind"] && typeof node.type === "string").props["data-provider-kind"], "codex-cli");
  act(() => cards[1]!.props.onClick());
  assert.deepEqual(opened, ["push"]);
  // The text keeps the member's own words, with no link markup.
  assert.match(textOf(root), /в чате Пуши, см\. тот же\./);
});

test("in the sessions view the words a turn wrote before its final text give their cards too", () => {
  const content = "Это уже есть: [Пуши](#chat:push)\n\nГотово.";
  const words = { content: "Готово.", metadata: { processingTranscript: { content } } as ChatMessage["metadata"] };
  assert.deepEqual(cardsOf(draw(words, [], { presentation: "sessions" })).map(titleOf), ["Починить пуш-уведомления"]);
  // The classic view does not draw them until its steps are opened.
  assert.equal(cardsOf(draw(words)).length, 0);
  const steps = { ...disclosure, expandedProcessingTranscriptMessageIds: new Set(["m-1"]) } as unknown as ChatActivityDisclosureState;
  assert.equal(cardsOf(draw(words, [], { activityDisclosure: steps })).length, 1);
});

test("no card where there is nothing to open: the chat on screen, one not in the list, the User's own words, a reply still being written", () => {
  assert.equal(cardsOf(draw({ content: "[Здесь](#chat:here) и [удалённый](#chat:gone)" })).length, 0);
  assert.equal(cardsOf(draw({ role: "user", content: "[Пуши](#chat:push)" })).length, 0);
  assert.equal(cardsOf(draw({ role: "script", content: "[Пуши](#chat:push)" })).length, 0);
  assert.equal(cardsOf(draw({ status: "pending", content: "[Пуши](#chat:push)" })).length, 0);
});
