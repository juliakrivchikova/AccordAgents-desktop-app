import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentProps } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import type { ChatMessage } from "../../../shared/types";
import { ChatMessageItem } from "../chat/chat-message-item";
import { ListedChatsContext, OpenChatContext } from "../chat/listed-chats-context";
import type { ChatActivityDisclosureState } from "../chat/use-chat-activity-disclosure";
import { LinkedText } from "./markdown-links";

const disclosure = {
  expandedProcessingTranscriptMessageIds: new Set<string>(), toggleProcessingTranscript: () => undefined
} as unknown as ChatActivityDisclosureState;

const LISTED = new Map([["here", { title: "This chat" }], ["push", { title: "Починить пуш-уведомления" }], ["docs", { title: "Документы" }]]);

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

const chipsOf = (root: ReactTestInstance) => root.findAll((node) => node.props?.["data-testid"] === "chat-link" && typeof node.type === "string");
const linesOf = (root: ReactTestInstance) => root.findAll((node) => node.props?.className === "chat-chip-line").map(textOf);

test("a reference to a chat is a chip in the text with the chat's title as it is now, and it opens the chat", () => {
  const opened: string[] = [];
  const root = draw({ content: "Это уже делают в чате **[Пуши](#chat:push)**. См. «[доки](#chat:docs)», там же." }, opened);
  assert.deepEqual(chipsOf(root).map(textOf), ["Починить пуш-уведомления", "Документы"]);
  assert.match(textOf(root), /в чате Починить пуш-уведомления\. См\. «Документы», там же\./);
  act(() => chipsOf(root)[0]!.props.onClick());
  assert.deepEqual(opened, ["push"]);
  // A line may break beside a chip: what stands around it stays on its line.
  assert.deepEqual(linesOf(root).filter((line) => /[.»]/.test(line)), ["Починить пуш-уведомления.", "«Документы»,"]);
  const bold = draw({ content: "Итог (**[доки](#chat:docs) и [Пуши](#chat:push)**), там же." });
  assert.deepEqual(linesOf(bold), ["(Документы", "Починить пуш-уведомления),"], "at the ends of bold text too");
  assert.match(textOf(bold), /Итог \(Документы и Починить пуш-уведомления\), там же\./);
});

test("a reference is a chip while its reply is being written and in the User's words too", () => {
  const content = "[Пуши](#chat:push)";
  assert.equal(chipsOf(draw({ role: "user", content })).length, 1);
  const running = { liveProgress: { participantLabel: "main", state: "running" as const, partialContent: content, activityEvents: [] } };
  assert.equal(chipsOf(draw({ status: "pending" }, [], { ...running, presentation: "sessions" })).length, 1);
});

test("a paper's link keeps the marks around it on its line, in a message and in an Accord's subject", () => {
  const root = draw({ content: "Описано в «[План](#artifact:plan-1)», **[Итог](#artifact:sum-1)**." });
  assert.deepEqual(linesOf(root), ["«План»,", "Итог."]);
  let subject: ReturnType<typeof create> | undefined;
  act(() => { subject = create(<LinkedText text="Верен ли план ([План](#artifact:plan-1))?" />); });
  assert.deepEqual(linesOf(subject!.root), ["(План)?"]);
});

test("only the words where there is nothing to open: the chat on screen, one not in the list, code", () => {
  const root = draw({ content: "[Здесь](#chat:here), [удалённый](#chat:gone), `[x](#chat:push)`" });
  assert.equal(chipsOf(root).length, 0);
  assert.match(textOf(root), /Здесь, удалённый, \[x\]\(#chat:push\)/);
});
