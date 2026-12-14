import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../shared/types";
import { DEFAULT_SETTINGS } from "../../app/constants";
import { useArtifacts } from "../artifacts/use-artifacts";
import { ChatConversationView } from "./chat-conversation-view";
import { DREW, GERA, at, chatMessage } from "./chat-sessions-fixtures.test";

// A chat made before the main session has none and is shown the classic way
// (the User, 2026-11-29 and 2026-12-14): every member's reply on the main
// timeline, and a composer with no fixed addressee, so an @handle in the
// message picks the member (the server routes it: chat.permissions.classicChat).

if (typeof window.requestAnimationFrame !== "function") {
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => window.setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = (handle: number): void => window.clearTimeout(handle);
}

window.consensus = new Proxy({}, {
  get: (_target, name) => typeof name === "string" && name.startsWith("on")
    ? () => () => undefined
    : async () => []
}) as typeof window.consensus;

// The timeline is a fixed viewport over the virtualizer's rows: jsdom has no layout.
const VIEWPORT = 600;
const ROW = 140;
const isTimeline = (element: Element): boolean => element.classList.contains("chat-timeline");
const layout: Record<string, (element: Element) => number> = {
  clientHeight: (element) => (isTimeline(element) ? VIEWPORT : 0),
  offsetHeight: (element) => (isTimeline(element) ? VIEWPORT : element.classList.contains("virtual-timeline-item") ? ROW : 0),
  offsetWidth: () => 800,
  scrollHeight: (element) => (isTimeline(element) ? VIEWPORT : 0)
};
for (const [property, read] of Object.entries(layout)) {
  Object.defineProperty(window.HTMLElement.prototype, property, { configurable: true, get() { return read(this as Element); } });
}

const noop = (): void => undefined;
const NO_STATUSES = new Map();
const asyncFalse = async (): Promise<boolean> => false;
const asyncVoid = async (): Promise<void> => undefined;

interface Sent {
  content?: string;
  targetParticipantIds?: string[];
}

function classicChat(id: string, participants: ChatParticipant[], messages: ChatMessage[]): Conversation {
  return {
    id, title: id, kind: "chat", createdAt: at(0), updatedAt: at(9), messages, findings: [],
    metadata: { participants }
  } as unknown as Conversation;
}

function View(props: { conversation: Conversation; draft: string; sent: Sent[] }): JSX.Element {
  const artifacts = useArtifacts(undefined);
  return (
    <TooltipProvider>
      <ChatConversationView
        conversation={props.conversation}
        settings={DEFAULT_SETTINGS}
        isRunning={false}
        participantStatusById={NO_STATUSES}
        hasOlderMessages={false}
        olderMessagesLoading={false}
        draft={props.draft}
        onDraftChange={noop}
        onLoadOlderMessages={noop}
        onLoadMessagePageForMessage={asyncFalse}
        artifacts={artifacts}
        onSend={async (_files, _images, _skills, content, targetParticipantIds) => {
          props.sent.push({ content, targetParticipantIds });
          return true;
        }}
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
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}

async function openChat(conversation: Conversation, draft: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const sent: Sent[] = [];
  await act(async () => root.render(<View conversation={conversation} draft={draft} sent={sent} />));
  await settle();
  const composer = host.querySelector<HTMLElement>("[data-testid=\"chat-main-composer\"]");
  return {
    host,
    composer,
    sent,
    send: async (): Promise<void> => {
      const button = composer?.querySelector<HTMLButtonElement>("button[aria-label=\"Send message\"]");
      assert.ok(button, "the composer has its Send button");
      assert.equal(button.disabled, false);
      await act(async () => { button.click(); });
      await settle();
    },
    close: async (): Promise<void> => {
      await act(async () => root.unmount());
      host.remove();
    }
  };
}

test("a classic chat shows every member's reply on its main timeline and sends with no fixed member, so @gera asks gera", async () => {
  const conversation = classicChat("classic-two", [DREW, GERA], [
    chatMessage("ask", "user", 1, { content: "Both of you: what broke?" }),
    chatMessage("drew-reply", "participant", 2, { participantId: DREW.id, participantLabel: "drew", content: "The build." }),
    chatMessage("gera-reply", "participant", 3, { participantId: GERA.id, participantLabel: "gera", content: "The login." })
  ]);
  const chat = await openChat(conversation, "@gera please check the login");
  try {
    const rows = [...chat.host.querySelectorAll<HTMLElement>("article[data-message-id]")];
    assert.deepEqual(rows.map((row) => row.dataset.messageId), ["ask", "drew-reply", "gera-reply"], "no member's reply is moved to a side session");
    assert.ok(rows.every((row) => row.dataset.presentation !== "sessions"), "the classic presentation");

    await chat.send();
    assert.deepEqual(chat.sent, [{ content: "@gera please check the login", targetParticipantIds: undefined }],
      "no member fixed by the view: the @handle decides, not the first member");
  } finally {
    await chat.close();
  }
});

test("a classic chat without members opens with its composer and sends to no fixed member", async () => {
  const chat = await openChat(classicChat("classic-empty", [], []), "hello");
  try {
    assert.equal(chat.host.querySelectorAll("article[data-message-id]").length, 0);
    assert.ok(chat.composer, "its composer is there");
    await chat.send();
    assert.deepEqual(chat.sent, [{ content: "hello", targetParticipantIds: undefined }]);
  } finally {
    await chat.close();
  }
});
