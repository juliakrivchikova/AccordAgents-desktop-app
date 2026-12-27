// A member's cards stand in its own session as well as on the main timeline
// (the User, 2026-12-18: «Всё в обоих»): waiting ones pinned above its
// composer, answered ones inside the reply whose turn asked them, the rest
// rows of their own; an answer in either place closes the chat's one card.
import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import { chatReplyCardPlacement } from "../../../shared/replyCards";
import type { ChatAgentActivityEvent, ChatAppToolApproval, ChatMessage, Conversation } from "../../../shared/types";
import { mainTimelineCardHolders, memberSessionApprovals, memberSessionEntries } from "../../../shared/memberSessionCards";
import { ChatSessionsRightPanel, type ChatPanelMessageContext } from "./chat-sessions-right-panel";
import { DREW, MAIN, PARTICIPANTS, TAYLOR, at, chatMessage, disclosure, sessionsConversation, sessionsMessages } from "./chat-sessions-fixtures.test";
import { SETTINGS, STATUSES, byTestId, noop, textOf } from "./chat-sessions-panels.test-helpers";
import { sessionsOf } from "./chat-sessions-view.test-helpers";
import type { ChatRightPanelState } from "./use-chat-right-panel";

const seconds = (minute: number, second: number): string => at(minute).replace(":00.000Z", `:${String(second).padStart(2, "0")}.000Z`);

function askCard(id: string, requester: typeof DREW, status: ChatAppToolApproval["status"], createdAt: string, runId?: string): ChatAppToolApproval {
  return {
    id, conversationId: "chat-sessions", requesterParticipantId: requester.id, requesterHandle: requester.handle, requesterRoleConfigId: requester.roleConfigId,
    toolName: "app_tool_permission", capability: "permissions.request", status, summary: `Question ${id}`, createdAt, updatedAt: createdAt,
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion",
      userQuestion: { questions: [{ id: "q1", header: "Color", question: `Pick a color for ${id}`, options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] } },
    ...(status === "pending" ? {} : { questionAnswers: { q1: { selected: ["Red"] } } }),
    ...(runId ? { resumeContext: { runId, triggerMessageId: "tasks" } } : {})
  } as ChatAppToolApproval;
}

const step = (id: string, second: number): ChatAgentActivityEvent =>
  ({ id, sequence: Number(id.replace(/\D/g, "")), kind: "command", label: "Running command", detail: "echo", createdAt: seconds(6, second), afterContentLength: 0 });

/** Drew finished one turn (run-drew-0) and works on the next (run-drew). */
function chat(cards: ChatAppToolApproval[]): Conversation {
  const drewDone = chatMessage("drew-done", "participant", 6, {
    participantId: DREW.id, participantLabel: "drew", content: "Checked the config.",
    metadata: { runId: "run-drew-0", workedMs: 20_000, activityEvents: [step("s1", 5), step("s2", 30)] }
  });
  const messages = sessionsMessages();
  messages.splice(messages.findIndex((message) => message.id === "gera-reply"), 0, drewDone);
  return sessionsConversation({ pendingAppToolApprovals: cards }, messages);
}

function panelState(participantId: string): ChatRightPanelState {
  return {
    panel: { kind: "member", participantId }, selectThread: noop, reset: noop, openMembers: noop, openAgentsToAdd: noop,
    openMember: noop, openAccord: noop, openTask: noop, close: noop
  };
}

function renderMemberPanel(conversation: Conversation, participantId: string, answered: string[] = []): { root: ReactTestInstance; unmount: () => void } {
  const sessions = sessionsOf(conversation)!;
  const context: ChatPanelMessageContext = {
    settings: SETTINGS, contextUsageByParticipant: new Map(), sessionsByParticipant: new Map(), continuedMentionRequestIds: new Set(),
    inferredParticipantRequestsByTrigger: new Map(), liveProgressById: new Map(), activityDisclosure: disclosure(), conversationId: conversation.id,
    participantStatusById: STATUSES, busy: false, participants: PARTICIPANTS, submittingChoiceIds: new Set(), submittingApprovalIds: new Set(),
    onCompactParticipant: noop, onApproveMentions: noop, onRejectMentions: noop, onToggleReaction: noop,
    onRespondToChoice: (messageId: string) => { answered.push(`choice:${messageId}`); },
    onRespondToAppToolApproval: async (approvalId: string) => { answered.push(`card:${approvalId}`); }
  } as ChatPanelMessageContext;
  const sharedNode = document.createElement("textarea");
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatSessionsRightPanel
          rightPanel={panelState(participantId)} sessions={sessions} onOpenAccord={noop} conversation={conversation} participants={PARTICIPANTS}
          participantStatusById={STATUSES} runIdsByParticipantId={new Map()} messageContext={context} hasOlderMessages={false}
          olderMessagesLoading={false} onLoadOlderMessages={noop} onSendToMember={async () => true}
        />
      </TooltipProvider>,
      { createNodeMock: () => sharedNode }
    );
  });
  return { root: renderer!.root, unmount: () => act(() => renderer!.unmount()) };
}

/** What the panel shows top to bottom: its rows, then the dock, then the composer. */
function panelOrder(root: ReactTestInstance): string[] {
  const found: string[] = [];
  const walk = (node: ReactTestInstance | string): void => {
    if (typeof node === "string" || typeof node.type !== "string") {
      if (typeof node !== "string") node.children.forEach(walk);
      return;
    }
    const testId = node.props["data-testid"];
    if (testId === "chat-awaiting-dock") return void found.push("dock");
    if (testId === "chat-member-composer") return void found.push("composer");
    if (testId === "chat-member-session-answered-card") return void found.push("card-row");
    if (node.type === "article" && node.props["data-message-id"]) found.push(`message:${node.props["data-message-id"]}`);
    node.children.forEach(walk);
  };
  walk(root);
  return found;
}

test("a member's waiting card is pinned above its own composer too; answering it there answers the chat's one card", () => {
  const conversation = chat([askCard("drew-ask", DREW, "pending", seconds(8, 10), "run-drew"), askCard("main-ask", MAIN, "pending", seconds(8, 20))]);
  const answered: string[] = [];
  const panel = renderMemberPanel(conversation, DREW.id, answered);
  const dock = panel.root.find(byTestId("chat-awaiting-dock"));
  assert.match(textOf(dock), /Pick a color for drew-ask/, "its question, where she reads its session");
  assert.doesNotMatch(textOf(dock), /main-ask/, "not the main session's: that is on the main timeline only");
  const order = panelOrder(panel.root);
  assert.deepEqual(order.slice(-2), ["dock", "composer"], "pinned right above its composer");
  const cancel = dock.find((node) => node.type === "button" && textOf(node).trim() === "Cancel");
  act(() => cancel.props.onClick());
  assert.deepEqual(answered, ["card:drew-ask"], "answered here, it is the chat's one card: the main timeline's copy closes with it");
  panel.unmount();
});

test("a member's waiting choice is pinned above its composer; its reply keeps its words in the session", () => {
  const panel = renderMemberPanel(chat([]), TAYLOR.id);
  const dock = panel.root.find(byTestId("chat-awaiting-dock"));
  assert.match(textOf(dock), /Which database\?/);
  const reply = panel.root.find((node) => node.type === "article" && node.props["data-message-id"] === "taylor-choice");
  assert.match(textOf(reply), /Which database should I use\?/, "its words stay where they were written");
  assert.doesNotMatch(textOf(reply), /Postgres/, "the card is pinned, not under its words as well");
  panel.unmount();
});

test("a member's urgent alert waiting for Got it is pinned above its composer too, with no row in its session meanwhile", () => {
  const alert = (state: "waiting" | "acknowledged"): ChatMessage => chatMessage("drew-alert", "participant", 7, {
    participantId: DREW.id, participantLabel: "drew", content: "Prod is down",
    metadata: { serverWriter: "server", urgentAlert: { id: "a1", state, createdAt: at(7), calls: [], phone: true, callMode: "keypad" } } as ChatMessage["metadata"]
  });
  const withAlert = (state: "waiting" | "acknowledged"): Conversation => {
    const conversation = chat([]);
    return { ...conversation, messages: [...conversation.messages, alert(state)] };
  };
  const waiting = renderMemberPanel(withAlert("waiting"), DREW.id);
  assert.equal(waiting.root.find(byTestId("chat-awaiting-dock")).findAll((node) => node.props?.["data-awaiting-kind"] === "alert").length, 1);
  assert.equal(panelOrder(waiting.root).includes("message:drew-alert"), false, "no row of it while pinned");
  waiting.unmount();
  const done = renderMemberPanel(withAlert("acknowledged"), DREW.id);
  assert.equal(done.root.findAll(byTestId("chat-awaiting-dock")).length, 0, "Got it pressed: nothing pinned");
  done.unmount();
});

test("a member's answered cards are in its session: inside the reply whose turn asked them, the rest as rows where they were asked", () => {
  const inReply = askCard("drew-in-reply", DREW, "approved", seconds(6, 20), "run-drew-0");
  const alone = askCard("drew-alone", DREW, "approved", seconds(7, 30));
  const mains = askCard("main-done", MAIN, "approved", seconds(7, 40), "run-main");
  const panel = renderMemberPanel(chat([inReply, alone, mains]), DREW.id);
  assert.equal(panel.root.findAll(byTestId("chat-awaiting-dock")).length, 0, "nothing waits");
  const reply = panel.root.find((node) => node.type === "article" && node.props["data-message-id"] === "drew-done");
  assert.equal(reply.findAll(byTestId("chat-reply-card")).length, 1, "in the turn that asked it");
  const order = panelOrder(panel.root);
  assert.deepEqual(order.filter((entry) => entry !== "composer").slice(-3), ["message:to-drew", "card-row", "message:drew-running"],
    "a card no reply holds stands where it was asked, never under the reply still being written");
  assert.equal(order.filter((entry) => entry === "card-row").length, 1, "the main session's cards are not in a member's session");
  panel.unmount();
});

test("on the main timeline a member's answered card is a row of its own, not inside its turn drawn as its card or its files", () => {
  const conversation = chat([]);
  const card = askCard("drew-card", DREW, "approved", seconds(6, 20), "run-drew-0");
  const mains = askCard("main-card", MAIN, "approved", seconds(2, 20), "run-main");
  assert.deepEqual([...chatReplyCardPlacement(conversation.messages, [card]).byMessageId.keys()], ["drew-done"],
    "its turn's reply would hold it, and there the main timeline draws only its card or its files");
  const placed = chatReplyCardPlacement(mainTimelineCardHolders(conversation.messages, MAIN.id), [card, mains]);
  assert.deepEqual(placed.unplaced.map((entry) => entry.id), ["drew-card"], "a row of its own on the main timeline");
  assert.deepEqual([...placed.byMessageId.keys()], ["main-1"], "the main session's card in its reply, as before");
  assert.equal(mainTimelineCardHolders(conversation.messages, undefined), conversation.messages, "the classic view places as before");
});

test("a member's cards: its own only, waiting and answered apart, never one the sessions view hides", () => {
  const cards = [
    askCard("a", DREW, "pending", seconds(1, 0)), askCard("b", DREW, "approved", seconds(2, 0)),
    askCard("c", MAIN, "pending", seconds(3, 0)), askCard("d", DREW, "approved", seconds(4, 0))
  ];
  const split = memberSessionApprovals(cards, DREW.id, (approval) => approval.id === "d");
  assert.deepEqual(split.pending.map((card) => card.id), ["a"]);
  assert.deepEqual(split.answered.map((card) => card.id), ["b"]);
  assert.deepEqual(memberSessionApprovals(cards, undefined, () => false), { pending: [], answered: [] }, "no session open");
});

test("an unplaced card goes before the first message made after it, never under a reply being written, else last", () => {
  const message = (id: string, minute: number, extra: Partial<ChatMessage> = {}): ChatMessage =>
    chatMessage(id, "participant", minute, { participantId: DREW.id, ...extra });
  const messages = [message("m1", 1), message("m2", 5), message("running", 3, { status: "pending" })];
  const ids = (cardsAt: number[]): string[] =>
    memberSessionEntries(messages, cardsAt.map((minute) => askCard(`c${minute}`, DREW, "approved", at(minute)))).map((entry) => entry.id);
  assert.deepEqual(ids([2]), ["m1", "card:c2", "m2", "running"]);
  assert.deepEqual(ids([7]), ["m1", "m2", "card:c7", "running"], "a reply still being written stays last");
  assert.deepEqual(ids([0, 9]), ["card:c0", "m1", "m2", "card:c9", "running"]);
  assert.deepEqual(memberSessionEntries([message("m1", 1)], [askCard("late", DREW, "approved", at(4))]).map((entry) => entry.id), ["m1", "card:late"]);
});
