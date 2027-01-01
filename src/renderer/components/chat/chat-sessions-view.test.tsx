import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage } from "../../../shared/types";
import { ChatDelegationRows } from "./chat-delegation-fold";
import { ChatMessageItem } from "./chat-message-item";
import type { ChatParticipantRosterStatus } from "./chat-roster-status";
import { chatRenderedMessageElement } from "./use-chat-conversation-viewport";
import { isChatMessageHiddenInChat, isChatMessageHiddenInSessions } from "./chat-thread-data";
import { createSignatureCache } from "./use-chat-sessions-view";
import { memberSessionMessages, sessionsCompactionLineText } from "../../../shared/mainSession";
import { DREW, GERA, MAIN, TAYLOR, at, chatMessage, sessionsConversation, sessionsMessages, disclosure } from "./chat-sessions-fixtures.test";
import { textOf, hasClass, STATUSES, sessionsOf, itemProps, renderRow, renderSessionsRow, hoverWhen } from "./chat-sessions-view.test-helpers";

test("a Codex import renders the reply's visualization in isolation, leaving user text and later turns literal", async (t) => {
  const previous = window.consensus;
  t.after(() => { window.consensus = previous; });
  window.consensus = { ...previous, readVisualization: async () => "<button>Compare $& $'</button>" };
  const origin = { kind: "codex-cli" as const, sessionId: "thread", folder: "/work", title: "Chart", importedAt: at(5) };
  const participants = [{ ...MAIN, kind: origin.kind, importOrigin: origin }];
  const content = '\ue200visualize\ue202{"path":"/chart.html"}\ue201';
  const row = (message: ChatMessage) => <TooltipProvider><ChatMessageItem {...itemProps(message, { participants, presentation: "sessions" })} /></TooltipProvider>;
  const reply = chatMessage("reply", "participant", 2, { content, participantId: MAIN.id, participantLabel: "@main" });
  const view = create(row(chatMessage("question", "user", 1, { content })));
  t.after(() => { act(() => view.unmount()); });
  assert.ok(textOf(view.root).includes(content));
  await act(async () => { view.update(row(reply)); });
  const frame = view.root.findByType("iframe");
  assert.equal(frame.props.sandbox, "allow-scripts");
  assert.ok(frame.props.srcDoc.includes("<button>Compare $& $'</button>"));
  assert.doesNotMatch(frame.props.srcDoc, /\/chart\.html/);
  act(() => view.update(row({ ...reply, createdAt: at(6) })));
  assert.ok(textOf(view.root).includes(content));
  assert.equal(view.root.findAllByType("iframe").length, 0);
});

test("the main timeline holds the User and the main session and an open member card; tasks are inside their turn's reply; members' replies are in their sessions", () => {
  const sessions = sessionsOf(sessionsConversation());
  assert.ok(sessions);
  assert.deepEqual(sessions.mainMessages.map((message) => message.id), ["ask", "main-1", "main-answer", "taylor-choice"],
    "the intro system line stays hidden; the task message is not a card; the main session's answer to drew is here (a Replied row); drew's question, gera's reply and the User's message to drew are not");
  assert.deepEqual([...sessions.repliedByMessageId].map(([id, entry]) => [id, entry.participantId, entry.title, entry.status, entry.line]),
    [["main-answer", DREW.id, sessions.memberTitle(DREW.id), "done", "Use the staging config."]], "the answer is drew's Replied row");
  assert.deepEqual(sessions.workByReplyId.get("main-1")?.map((entry) => [entry.item.targetParticipantId, entry.status]), [[DREW.id, "running"], [GERA.id, "done"]]);
  assert.equal(sessions.runningMemberCount, 1);
  assert.deepEqual(sessions.memberRows.current.map((row) => row.participant.handle), ["drew", "taylor"]);
  assert.deepEqual(sessions.memberRows.previous.map((row) => row.participant.handle), ["gera"]);
});

test("the main session's answer to a member is a Replied row on the main timeline in place of its text; the row opens that member's session at it", () => {
  const conversation = sessionsConversation();
  const messages = conversation.messages.map((message) => message.id === "main-answer"
    ? { ...message, content: "Use the staging config.\n\nAlso restart the worker.", metadata: { ...message.metadata, workedMs: 6000 } }
    : message);
  const sessions = sessionsOf({ ...conversation, messages });
  assert.ok(sessions);
  const opened: string[] = [];
  const answer = renderRow(messages.find((message) => message.id === "main-answer")!, sessions, opened);
  const replies = answer.find((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-replies");
  assert.equal(textOf(replies.find(hasClass("chat-delegations-summary"))), "Replied", "her word, no count");
  const rows = replies.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-reply-row");
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.props["data-participant-id"], DREW.id);
  assert.equal(textOf(row.find(hasClass("chat-delegation-title"))), sessions.memberTitle(DREW.id), "drew by its task's title");
  assert.equal(textOf(row.find(hasClass("chat-delegation-line"))), "Use the staging config.", "the answer's first line");
  assert.equal(textOf(row.find(hasClass("chat-delegation-time"))), "6s", "how long its turn worked");
  assert.ok(row.findAll((node) => node.props?.["data-provider-kind"] === DREW.kind).length > 0, "drew's provider logo");
  assert.ok(row.findAll(hasClass("is-done")).length === 1, "with the answer's state");
  assert.doesNotMatch(textOf(answer), /restart the worker/, "the text itself is not on the main timeline");
  assert.doesNotMatch(textOf(answer), /@/, "no handle");
  assert.ok(answer.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-worked-fold").length === 1, "under its turn's Worked for");
  act(() => { row.props.onClick(); });
  assert.deepEqual(opened, [`${DREW.id}@main-answer`], "it opens drew's session at the answer");
  const reply = renderRow(messages.find((message) => message.id === "main-1")!, sessions);
  assert.equal(reply.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-replies").length, 0, "its reply to the User is its text");
  assert.ok(memberSessionMessages(messages, DREW.id, sessions.index).some((message) => message.id === "main-answer"), "the whole answer stays in drew's session");
});

test("an answer being written is a running Replied row from its first token, and a task its turn gives lands inside it", () => {
  const question = chatMessage("gera-asks", "participant", 20, {
    participantId: GERA.id, participantLabel: "gera", content: "@main Which branch?",
    metadata: { participantRequest: { id: "b-gera", requesterParticipantId: GERA.id, requesterHandle: "gera", source: "mcp", resumeRequester: true, status: "running", depth: 1,
      createdAt: "2026-11-20T10:20:00.000Z", updatedAt: "2026-11-20T10:20:00.000Z",
      items: [{ targetParticipantId: MAIN.id, targetHandle: "main", prompt: "Which branch?", status: "running", createdAt: "2026-11-20T10:20:00.000Z", updatedAt: "2026-11-20T10:20:00.000Z" }] } }
  });
  const answering = chatMessage("main-answering", "participant", 21, {
    participantId: MAIN.id, participantLabel: "main", status: "pending", content: "Use",
    metadata: { sourceMessageId: "gera-asks", participantRequestBatchId: "b-gera", runId: "run-answering" }
  });
  const task = chatMessage("main-delegates", "participant", 22, {
    participantId: MAIN.id, participantLabel: "main", content: "@taylor check it",
    metadata: { sourceMessageId: "gera-asks", participantRequest: { id: "b-del", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
      createdAt: "2026-11-20T10:22:00.000Z", updatedAt: "2026-11-20T10:22:00.000Z",
      items: [{ targetParticipantId: TAYLOR.id, targetHandle: "taylor", prompt: "Check the branch.", status: "running", createdAt: "2026-11-20T10:22:00.000Z", updatedAt: "2026-11-20T10:22:00.000Z" }] } }
  });
  const conversation = sessionsConversation();
  const sessions = sessionsOf({ ...conversation, messages: [...conversation.messages, question, answering, task] });
  assert.ok(sessions);
  assert.ok(sessions.mainMessages.some((message) => message.id === "main-answering"), "on the main timeline while it is written");
  assert.ok(!sessions.mainMessages.some((message) => message.id === "main-delegates"), "its task is not on its own");
  assert.equal(sessions.repliedByMessageId.get("main-answering")?.participantId, GERA.id, "gera's Replied row from its first token");
  assert.deepEqual(sessions.workByReplyId.get("main-answering")?.map((entry) => entry.item.targetParticipantId), [TAYLOR.id], "the task is inside the answer its turn was writing");
  const row = renderRow(answering, sessions);
  assert.ok(row.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-sessions-running").length === 1, "its turn's Working for");
  const replyRow = row.find((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-reply-row");
  assert.equal(replyRow.props["data-task-status"], "running");
  assert.equal(textOf(replyRow.find(hasClass("chat-delegation-line"))), "Use", "what has streamed so far, as its line");
  assert.equal(row.findAll(hasClass("chat-sessions-activity-words")).length, 0, "its words are not on the main timeline");
  assert.equal(row.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-delegation-row").length, 1, "the task its turn gave, beside it");
});

test("a jump marks the copy of a message where it lives: a timeline row on the timeline, an answer to a member in the side panel", () => {
  const view = document.createElement("div");
  const timeline = document.createElement("div");
  const panel = document.createElement("div");
  view.append(timeline, panel);
  const copy = (parent: HTMLElement, id: string): HTMLElement => {
    const article = document.createElement("article");
    article.dataset.messageId = id;
    parent.append(article);
    return article;
  };
  // A member's open card: on the timeline and in its open session.
  const cardRow = copy(timeline, "taylor-choice");
  const cardInPanel = copy(panel, "taylor-choice");
  assert.equal(chatRenderedMessageElement(view, timeline, "taylor-choice", "timeline"), cardRow);
  assert.equal(chatRenderedMessageElement(view, timeline, "taylor-choice", "outside"), cardInPanel);
  // The main session's answer: its Replied row is not drawn yet, its text is in the panel.
  const answerInPanel = copy(panel, "main-answer");
  assert.equal(chatRenderedMessageElement(view, timeline, "main-answer", "timeline"), undefined, "a row not drawn yet is waited for, not swapped for the panel's copy");
  assert.equal(chatRenderedMessageElement(view, timeline, "main-answer", "outside"), answerInPanel);
  copy(timeline, "main-answer");
  assert.equal(chatRenderedMessageElement(view, timeline, "main-answer", "outside"), answerInPanel, "a jump to the answer marks its text in the member's session, not its Replied row");
  assert.equal(chatRenderedMessageElement(view, null, "taylor-choice", "timeline"), cardRow, "no timeline drawn: the first copy");
});

test("a compaction leaves its CLI's line in the compacted member's session in the sessions view; the classic view stays as it was", () => {
  const compacted = (id: string, participantId: string, minute: number): ChatMessage => chatMessage(id, "system", minute, {
    content: `Compacted @${participantId.slice(2)} context.`,
    metadata: { compaction: { triggeredBy: "user", participantId, outcome: "completed", instructionsProvided: false } }
  });
  const messages = [...sessionsMessages(), compacted("main-compacted", MAIN.id, 20), compacted("drew-compacted", DREW.id, 21)];
  const conversation = sessionsConversation({}, messages);
  const sessions = sessionsOf(conversation)!;
  assert.ok(sessions.mainMessages.some((message) => message.id === "main-compacted"), "the main session's own line is on the main timeline");
  assert.ok(!sessions.mainMessages.some((message) => message.id === "drew-compacted"), "a member's is not");
  const drewLine = messages.at(-1)!;
  assert.ok(memberSessionMessages(messages, DREW.id, sessions.index).includes(drewLine));
  assert.equal(isChatMessageHiddenInSessions(conversation, drewLine), false, "its panel shows it");
  assert.equal(isChatMessageHiddenInChat(conversation, drewLine), true, "the classic view hides it, as before");

  const mainRow = renderRow(messages.at(-2)!, sessions);
  assert.equal(textOf(mainRow).trim(), sessionsCompactionLineText(MAIN.kind));
  assert.equal(mainRow.findAll((node) => typeof node.type === "string" && node.props["data-message-id"] === "main-compacted").length, 1);
  const drewRow = renderRow(drewLine, sessions);
  assert.equal(textOf(drewRow).trim(), sessionsCompactionLineText(DREW.kind), "in the words of the member's own CLI");
  // A member removed since: the CLI its line recorded still words it.
  const removedCodex = chatMessage("removed-compacted", "system", 22, {
    content: "Compacted @kim context.",
    metadata: { compaction: { triggeredBy: "user", participantId: "p-kim", outcome: "completed", instructionsProvided: false, cli: "codex-cli" } }
  });
  assert.equal(textOf(renderRow(removedCodex, sessions)).trim(), sessionsCompactionLineText("codex-cli"));
});

test("rows of the main timeline: no avatar, author or thread controls; the User's message is a bubble; the turn's tasks are in its Worked fold", () => {
  const sessions = sessionsOf(sessionsConversation())!;
  const messages = sessionsMessages();
  const byId = new Map(messages.map((message) => [message.id, message]));

  const user = renderRow(byId.get("ask")!, sessions);
  const userArticle = user.find((node) => node.type === "article");
  assert.match(userArticle.props.className, /\bis-sessions\b/);
  assert.match(userArticle.props.className, /\buser\b/);
  assert.equal(userArticle.props["data-presentation"], "sessions");
  assert.equal(user.findAll(hasClass("message-avatar")).length, 0, "no avatar");

  const opened: string[] = [];
  const reply = renderRow(byId.get("main-1")!, sessions, opened);
  assert.equal(reply.findAll(hasClass("message-avatar")).length, 0);
  assert.equal(reply.findAll((node) => node.type === "strong").length, 0, "no author name");
  assert.equal(reply.findAll(hasClass("message-provider")).length, 0, "no provider label");
  assert.equal(reply.findAll((node) => node.props?.label === "Reply in thread").length, 0, "no thread controls");
  assert.match(textOf(reply), /On it, giving the parts to two members\./);
  const fold = reply.find((node) => node.props?.["data-testid"] === "chat-worked-fold");
  assert.equal(textOf(fold), "Worked for 54s", "folded: only how long it worked");
  act(() => fold.find((node) => node.type === "button").props.onClick());
  assert.match(textOf(reply.find(hasClass("chat-delegations-summary"))), /Delegated 2 tasks/);
  const rows = reply.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-delegation-row");
  assert.deepEqual(rows.map((row) => [row.props["data-participant-id"], row.props["data-task-status"]]), [[DREW.id, "running"], [GERA.id, "done"]]);
  assert.equal(textOf(rows[0]!.find(hasClass("chat-delegation-title"))), "Task for drew: fix the drew part", "the task is the member's title");
  assert.equal(textOf(rows[1]!.find(hasClass("chat-delegation-line"))), "Done: the token refresh is fixed");
  assert.equal(rows[0]!.findAll(hasClass("chat-delegation-elapsed")).length, 1, "a running task counts its time");
  assert.equal(rows[0]!.findAll((node) => node.props?.["data-provider-kind"] === DREW.kind).length, 1, "its provider's logo");
  assert.equal(rows[0]!.findAll(hasClass("chat-delegation-dot")).length, 1, "with a dot for its state");
  act(() => rows[1]!.props.onClick());
  act(() => rows[0]!.props.onClick());
  assert.deepEqual(opened, [`${GERA.id}@gera-reply`, `${DREW.id}@tasks`], "a row opens its member's session at its reply, else at the task");
  assert.equal(reply.findAll((node) => node.props?.["data-testid"] === "chat-task-card").length, 0, "no task card");

  const choice = renderRow(byId.get("taylor-choice")!, sessions, opened);
  assert.equal(choice.findAll((node) => node.props?.["data-testid"] === "chat-sessions-member-choice").length, 1);
  assert.match(textOf(choice), /Agent asks/, "a member with no task to be named by is Agent");
  assert.doesNotMatch(textOf(choice), /taylor/, "never its handle in the sessions view");
  assert.doesNotMatch(textOf(choice), /@taylor/, "no handle in the sessions view");
  assert.match(textOf(choice), /Which database\?/);
});

test("a member's choice stays on the main timeline once answered, as in its session: who asked, the answer, the files its turn changed (the User, 2026-12-18: «Всё в обоих»)", () => {
  const answered = (message: ChatMessage): ChatMessage => message.id !== "taylor-choice" ? message : {
    ...message,
    metadata: {
      ...message.metadata,
      pendingChoice: { ...message.metadata!.pendingChoice!, status: "selected", selectedOptionId: "pg", selectedAt: "2026-11-20T10:10:00.000Z" },
      fileChanges: { files: [{ path: "/repo/db.ts", displayPath: "db.ts", status: "modified", additions: 3, deletions: 1 }] }
    }
  };
  const messages = sessionsMessages().map(answered);
  const sessions = sessionsOf(sessionsConversation({}, messages))!;
  assert.deepEqual(sessions.mainMessages.map((message) => message.id), ["ask", "main-1", "main-answer", "taylor-choice"], "it stays where it was asked");
  assert.equal(sessions.cardMessageIds.has("taylor-choice"), true);
  assert.equal(sessions.changesMessageIds.has("taylor-choice"), false, "one row: the card, with its turn's files under it");
  const row = renderRow(messages.find((message) => message.id === "taylor-choice")!, sessions);
  assert.equal(row.findAll((node) => node.props?.["data-testid"] === "chat-sessions-member-choice").length, 1);
  assert.match(textOf(row), /Agent asked/, "no longer asking");
  assert.match(textOf(row), /Postgres/, "the answer she gave");
  assert.equal(row.findAll((node) => node.props?.["data-testid"] === "file-changes-card").length, 1, "the files its turn changed");

  const waiting = sessionsOf(sessionsConversation())!;
  const open = renderRow(sessionsMessages().find((message) => message.id === "taylor-choice")!, waiting);
  assert.match(textOf(open), /Agent asks/);
  assert.equal(open.findAll((node) => node.props?.["data-testid"] === "file-changes-card").length, 0, "a waiting card is only the question");
});

test("a removed member's task row keeps its provider logo; a stopped task's line is a muted Stopped", () => {
  const entry = {
    messageId: "tasks", title: "Old task", status: "stopped" as const, line: "Stopped", lineMuted: true as const,
    item: { targetParticipantId: "p-removed", targetHandle: "removed", targetKind: "gemini-cli" as const, prompt: "Old task", status: "interrupted" as const, createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:01:00.000Z" }
  };
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<TooltipProvider><ChatDelegationRows entries={[entry]} participants={[]} /></TooltipProvider>);
  });
  const row = renderer!.root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-delegation-row");
  assert.equal(row.findAll((node) => node.props?.["data-provider-kind"] === "gemini-cli").length, 1, "the logo its task named");
  const line = row.find(hasClass("chat-delegation-line"));
  assert.equal(textOf(line), "Stopped");
  assert.match(line.props.className, /\bis-muted\b/);
  act(() => renderer!.unmount());
});

test("a message's row says to whom it went and how it begins, with no dot and no time; one that was declined says so in words", () => {
  const entry = {
    messageId: "told", title: "Login button", messageText: "The colour is settled.", status: "failed" as const,
    item: { targetParticipantId: DREW.id, targetHandle: "drew", prompt: "The colour is settled.", status: "denied" as const, createdAt: at(3), updatedAt: at(4) }
  };
  let renderer: ReturnType<typeof create> | undefined;
  act(() => { renderer = create(<TooltipProvider><ChatDelegationRows entries={[entry]} participants={[DREW]} /></TooltipProvider>); });
  const row = renderer!.root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-delegation-row");
  assert.deepEqual([textOf(row.find(hasClass("chat-delegation-title"))), ...row.findAll(hasClass("chat-delegation-line")).map(textOf)], ["Message to Login button", "The colour is settled.", "Failed"]);
  assert.deepEqual([row.findAll(hasClass("chat-delegation-dot")).length, textOf(row.find(hasClass("chat-delegation-time"))), row.props["aria-label"]], [0, "", undefined]);
  assert.equal(textOf(renderer!.root.find(hasClass("chat-delegations-summary"))), "Sent 1 message");
  act(() => renderer!.unmount());
});

test("while the main session's reply is being written, its turn's tasks show under it, open", () => {
  const messages = sessionsMessages().map((message) => message.id === "main-1" ? { ...message, status: "pending" as const, content: "" } : message);
  const sessions = sessionsOf(sessionsConversation({}, messages))!;
  const row = renderRow(messages.find((message) => message.id === "main-1")!, sessions);
  assert.equal(row.findAll((node) => node.props?.["data-testid"] === "chat-worked-fold").length, 0);
  assert.equal(row.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-delegation-row").length, 2);
});

test("a task whose reply is not loaded is one slim row of its own", () => {
  const messages = sessionsMessages().filter((message) => message.id !== "main-1");
  const sessions = sessionsOf(sessionsConversation({}, messages))!;
  assert.ok(sessions.mainMessages.some((message) => message.id === "tasks"));
  const row = renderRow(messages.find((message) => message.id === "tasks")!, sessions);
  assert.equal(row.findAll((node) => node.props?.["data-testid"] === "chat-sessions-task").length, 1);
  assert.equal(row.findAll(hasClass("chat-delegations-summary")).length, 0);
  assert.equal(row.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-delegation-row").length, 2);
});

test("a finished message shows no member state, only its time among its hover controls; one still being written says how long it works", () => {
  const sessions = sessionsOf(sessionsConversation())!;
  const reply = chatMessage("main-1", "participant", 2, { participantId: MAIN.id, participantLabel: "main", content: "On it." });
  // The main session works on a new turn now: its earlier reply must not say so.
  const busy = new Map<string, ChatParticipantRosterStatus>([...STATUSES, [MAIN.id, "running"]]);
  for (const statuses of [busy, STATUSES]) {
    const root = renderSessionsRow(reply, sessions, { participantStatusById: statuses });
    assert.equal(root.findAll(hasClass("chat-rt-status")).length, 0, "no Running or Idle above a finished reply");
    assert.equal(root.findAll(hasClass("message-meta")).length, 0, "no meta line at all");
    assert.equal(hoverWhen(root).length, 1, "its time is with the controls shown on hover");
    assert.ok(root.find(hasClass("message-actions")).findAll(hasClass("message-when")).length === 1);
  }

  const streaming = chatMessage("main-2", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-main" } });
  const live = renderSessionsRow(streaming, sessions);
  assert.equal(live.findAll(hasClass("chat-rt-status")).length, 0, "no Running label");
  assert.match(textOf(live.find((node) => node.props?.["data-testid"] === "chat-sessions-working")), /^Working for \d+(s|m \d+s|h \d+m)$/, "the time it has been working");
  assert.equal(hoverWhen(live).length, 0);

  // An author the view must tell apart keeps only that (a member's open card
  // by its task).
  const named = renderSessionsRow(reply, sessions, { authorLabel: "Fix the logout" } as Partial<Parameters<typeof ChatMessageItem>[0]>);
  assert.equal(textOf(named.find(hasClass("message-meta"))), "Fix the logout");
});

test("every finished reply of the sessions view says how long it worked the quiet way: muted text and a chevron, no pill; the classic view keeps its pill", () => {
  const sessions = sessionsOf(sessionsConversation())!;
  const plain = chatMessage("main-plain", "participant", 10, { participantId: MAIN.id, participantLabel: "main", content: "Rome.", metadata: { workedMs: 44_000 } });
  const quiet = renderSessionsRow(plain, sessions);
  assert.equal(quiet.findAll(hasClass("chat-worked")).length, 0, "no bordered pill");
  const fold = quiet.find((node) => node.props?.["data-testid"] === "chat-worked-fold");
  assert.equal(textOf(fold), "Worked for 44s");
  assert.equal(fold.findAll(hasClass("is-static")).length, 1, "nothing to unfold: the muted text alone");

  // A reply with earlier texts shows them in place: no toggle, "Worked for" is the duration only.
  const streamed = { ...plain, id: "main-streamed", metadata: { workedMs: 44_000, processingTranscript: { content: "Let me check the atlas first.\n\nRome." } } } as ChatMessage;
  const withStream = renderSessionsRow(streamed, sessions);
  assert.match(textOf(withStream), /Let me check the atlas first\./);
  assert.equal(withStream.find((node) => node.props?.["data-testid"] === "chat-worked-fold").findAll((node) => node.type === "button").length, 0, "nothing to open");

  // A member's reply in its session reads the same.
  const memberReply = chatMessage("gera-done", "participant", 11, { participantId: GERA.id, participantLabel: "gera", content: "Fixed.", metadata: { workedMs: 3_000 } });
  const member = renderSessionsRow(memberReply, sessions);
  assert.equal(member.findAll(hasClass("chat-worked")).length, 0);
  assert.equal(textOf(member.find((node) => node.props?.["data-testid"] === "chat-worked-fold")), "Worked for 3s");

  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(plain)} /></TooltipProvider>);
  });
  assert.equal(textOf(renderer!.root.find(hasClass("chat-worked"))), "Worked for 44s", "the classic view's pill");
  assert.equal(renderer!.root.findAll((node) => node.props?.["data-testid"] === "chat-worked-fold").length, 0);
  act(() => renderer!.unmount());
});

test("turn-finished notes: none on the main timeline of the sessions view, the main session's own included; the classic view keeps them", () => {
  const note = (id: string, participantId: string, handle: string, minute: number): ChatMessage => chatMessage(id, "system", minute, {
    content: "Done: the token refresh is fixed",
    metadata: { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: "gera-reply", participantId, participantLabel: `@${handle}` } }
  } as Partial<ChatMessage>);
  const messages = [...sessionsMessages(), note("note-gera", GERA.id, "gera", 11), note("note-main", MAIN.id, "main", 12)];
  const sessions = sessionsOf(sessionsConversation({}, messages))!;
  assert.deepEqual(sessions.mainMessages.map((message) => message.id), ["ask", "main-1", "main-answer", "taylor-choice"],
    "a member's task row says it is done; the main session's reply is the newest thing there");
  assert.equal(sessionsOf(sessionsConversation({ chatView: "classic" }, messages), "classic"), undefined, "the classic view places nothing: its notes stay");
});

test("E2: createSignatureCache preserves identity past 500 active keys without thrashing and prunes inactive keys via retain", () => {
  const cache = createSignatureCache<{ value: number }>();
  const refs = new Map<string, { value: number }>();
  const active = new Set<string>();
  for (let i = 0; i < 600; i += 1) {
    const key = `k-${i}`;
    active.add(key);
    refs.set(key, cache.getOrCompute(key, `sig-${i}`, () => ({ value: i })));
  }
  assert.equal(cache.size(), 600, "no LRU cap thrashing past 500 active keys");
  for (let i = 0; i < 600; i += 1) {
    const key = `k-${i}`;
    assert.equal(cache.getOrCompute(key, `sig-${i}`, () => ({ value: -1 })), refs.get(key), "every active key reuses identity");
  }
  cache.retain(new Set(["k-0", "k-599"]));
  assert.equal(cache.size(), 2, "retain prunes keys no longer in the chat");
  assert.equal(cache.getOrCompute("k-0", "sig-0", () => ({ value: -1 })), refs.get("k-0"));
  assert.notEqual(cache.getOrCompute("k-1", "sig-1", () => ({ value: 100 })), refs.get("k-1"));
  cache.clear();
  assert.equal(cache.size(), 0);
});

test("D5: WeakMap thread-reply index hides unreferenced empty finished replies and keeps ones with replies", () => {
  const emptyUnreferenced = chatMessage("empty-1", "participant", 1, { participantId: DREW.id, status: "done", content: "", metadata: {} });
  const emptyWithReply = chatMessage("empty-2", "participant", 2, { participantId: DREW.id, status: "done", content: "", metadata: {} });
  const replyToEmpty = chatMessage("reply-2", "user", 3, { content: "Follow up", metadata: { chatThreadRootId: "empty-2" } });
  const listWithReply = [emptyUnreferenced, emptyWithReply, replyToEmpty];
  assert.equal(isChatMessageHiddenInChat({ messages: listWithReply }, emptyUnreferenced), true);
  assert.equal(isChatMessageHiddenInChat({ messages: listWithReply }, emptyWithReply), false);
  const listWithoutReply = [emptyUnreferenced, emptyWithReply];
  assert.equal(isChatMessageHiddenInChat({ messages: listWithoutReply }, emptyWithReply), true);
});
