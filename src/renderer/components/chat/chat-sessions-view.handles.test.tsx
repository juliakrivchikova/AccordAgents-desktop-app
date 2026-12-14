import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatMessageItem } from "./chat-message-item";
import { ChatSessionsTimelineRow } from "./chat-sessions-timeline-row";
import { ChatSessionsLinksContext, type ChatSessionsLinks } from "./chat-sessions-links";
import { DREW, GERA, MAIN, PARTICIPANTS, TAYLOR, chatMessage, requestBatch, requestItem, sessionsConversation, sessionsMessages } from "./chat-sessions-fixtures.test";
import { noop, textOf, hasClass, sessionsOf, itemProps, renderRow } from "./chat-sessions-view.test-helpers";

test("only a current or former member's exact @handle is its chip, in prose and in code; everything else stays as written", () => {
  const sessions = sessionsOf(sessionsConversation())!;
  const opened: string[] = [];
  const links: ChatSessionsLinks = {
    mainSessionId: MAIN.id,
    mainHandle: "main",
    byHandle: new Map([
      ["gera", { id: GERA.id, title: "Fix the token refresh", kind: GERA.kind, focusMessageId: "gera-reply" }],
      // A removed member keeps its chip.
      ["olga", { id: "p-olga", title: "Read the old report", kind: "codex-cli" }]
    ]),
    openMember: (id, focus) => opened.push(`${id}@${focus}`)
  };
  const prose = chatMessage("main-2", "participant", 12, { participantId: MAIN.id,
    content: "Asked @gera (a copy), @olga and @nobody; @main will report. See `@gera`, `ask @gera now`, `npm i @types/node` and `@main`; mail me@gera.dev or @gera/pkg." });
  const bubble = chatMessage("ask-2", "user", 13, { content: "@main Reply to me", metadata: { askedParticipantIds: [MAIN.id] } });
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatSessionsLinksContext.Provider value={links}>
          <ChatSessionsTimelineRow itemProps={itemProps(prose)} context={{ sessions, onOpenMember: noop, onOpenTask: noop }} />
          <ChatSessionsTimelineRow itemProps={itemProps(bubble)} context={{ sessions, onOpenMember: noop, onOpenTask: noop }} />
        </ChatSessionsLinksContext.Provider>
      </TooltipProvider>
    );
  });
  const root = renderer!.root;
  const chips = root.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-member-chip");
  assert.deepEqual(chips.map((chip) => [chip.props["data-participant-id"], textOf(chip)]), [
    [GERA.id, "Fix the token refresh"], ["p-olga", "Read the old report"], [GERA.id, "Fix the token refresh"], [GERA.id, "Fix the token refresh"]
  ], "in prose, a handle alone in code, a handle among other code");
  const chip = chips[0]!;
  assert.deepEqual(root.findAll((node) => node.type === "code").map(textOf), ["ask ", " now", "npm i @types/node", "@main"],
    "code around a member's chip and every other code as written");
  assert.equal(chip.findAll((node) => node.props?.["data-provider-kind"] === GERA.kind).length, 1);
  act(() => chip.props.onClick({ preventDefault: noop }));
  assert.deepEqual(opened, [`${GERA.id}@gera-reply`]);
  const articles = root.findAll((node) => node.type === "article");
  const text = textOf(articles[0]!);
  assert.match(text, /Asked Fix the token refresh \(a copy\), Read the old report and @nobody; main will report\./, "the main session as a plain word, nobody as written");
  assert.match(text, /mail me@gera\.dev or @gera\/pkg\./, "an address and a package name as written");
  assert.equal(textOf(articles[1]!.find(hasClass("message-content"))), "Reply to me", "the leading mention of the main session is left out");
  assert.doesNotMatch(text.replace("me@gera.dev", "").replace("@gera/pkg", ""), /@gera|@olga/, "no member's handle");
  assert.equal(root.findAll(hasClass("chat-mention")).length, 0, "no highlighted mention");
});

test("a member whose task title names a handle is named without the \"@\": its chip, its task row and every title the view reads", () => {
  // DREW keeps the title "First, ask @main…" its delegation gave it, and
  // its task's first sentence names @gera; GERA's task is titled "Ask @drew
  // to check @types/node".
  const participants = PARTICIPANTS.map((participant) => participant.id === DREW.id ? { ...participant, taskTitle: "First, ask @main (with the tool)" } : participant);
  const messages = sessionsMessages().map((message) => message.id !== "tasks" ? message : {
    ...message,
    metadata: { ...message.metadata, participantRequest: requestBatch("b1", MAIN, [requestItem(DREW, "running", 3, { prompt: "Ask @gera before you start. Then fix it." }), requestItem(GERA, "answered", 3, { replyMessageId: "gera-reply", title: "Ask @drew to check @types/node" })]) }
  });
  const sessions = sessionsOf(sessionsConversation({ participants }, messages))!;
  assert.equal(sessions.memberTitle(DREW.id), "First, ask main (with the tool)");
  assert.equal(sessions.memberTitle(GERA.id), "Ask drew to check types/node");
  assert.deepEqual((sessions.taskEntriesByMessageId.get("tasks") ?? []).map((entry) => entry.title), ["Ask gera before you start", "Ask drew to check types/node"],
    "a task's row: its title, else its first sentence");
  // The chip reads the title the side panel, the Accord card and the
  // turn-finished note read (useChatSessionsChrome's links).
  const links: ChatSessionsLinks = {
    mainSessionId: MAIN.id,
    mainHandle: "main",
    byHandle: new Map([DREW, GERA].map((participant) => [participant.handle, { id: participant.id, title: sessions.memberTitle(participant.id), kind: participant.kind }])),
    openMember: noop
  };
  const prose = chatMessage("main-2", "participant", 12, { participantId: MAIN.id, content: "I've asked @drew, who will relay it to @gera." });
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatSessionsLinksContext.Provider value={links}>
          <ChatSessionsTimelineRow itemProps={itemProps(prose)} context={{ sessions, onOpenMember: noop, onOpenTask: noop }} />
        </ChatSessionsLinksContext.Provider>
      </TooltipProvider>
    );
  });
  const chips = renderer!.root.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-member-chip");
  assert.deepEqual(chips.map(textOf), ["First, ask main (with the tool)", "Ask drew to check types/node"]);
  assert.doesNotMatch(textOf(renderer!.root.findAll((node) => node.type === "article")[0]!), /@/, "no handle anywhere in the reply");
});

test("a member's open mention approval stays on the main timeline as its message, named, with the card", () => {
  const mention = chatMessage("gera-mention", "participant", 10, {
    participantId: GERA.id,
    participantLabel: "gera",
    content: "@taylor can you check the schema?",
    metadata: { pendingMentions: [{ targetParticipantId: TAYLOR.id, targetHandle: "taylor", status: "pending" }] }
  });
  const messages = [...sessionsMessages(), mention];
  const sessions = sessionsOf(sessionsConversation({}, messages))!;
  assert.deepEqual(sessions.mainMessages.map((message) => message.id), ["ask", "main-1", "main-answer", "taylor-choice", "gera-mention"]);
  const row = renderRow(mention, sessions);
  const article = row.find((node) => node.type === "article");
  assert.equal(article.props["data-presentation"], "sessions");
  assert.equal(textOf(row.findAll((node) => node.type === "strong")[0]!), "Task for gera: fix the gera part", "who asks is named by its task");
  assert.match(textOf(row), /Do you want to ask @taylor\?/);
});

test("a task the main session titled is named by its short title in its row and the member's title; an untitled one by its first sentence", () => {
  const messages = sessionsMessages().map((message) => {
    const batch = message.metadata?.participantRequest;
    if (message.id !== "tasks" || !batch) return message;
    const items = batch.items.map((item) => item.targetParticipantId === DREW.id
      ? { ...item, title: "Login button", prompt: "Restyle the login button with the new tokens. Keep the old colour." }
      : { ...item, prompt: "Назови столицу Италии. Ответь ровно одним словом, без пояснений и пунктуации." });
    return { ...message, metadata: { ...message.metadata, participantRequest: { ...batch, items } } };
  });
  const sessions = sessionsOf(sessionsConversation({}, messages))!;
  assert.equal(sessions.memberTitle(DREW.id), "Login button");
  assert.equal(sessions.memberTitle(GERA.id), "Назови столицу Италии", "not the whole task");
  assert.deepEqual(sessions.workByReplyId.get("main-1")?.map((entry) => entry.title), ["Login button", "Назови столицу Италии"]);
});

test("legacy chats without mainSessionParticipantId map into sessions view with a fallback primary member, while explicit classic view gets no sessions placement", () => {
  const old = sessionsConversation({ mainSessionParticipantId: undefined, chatView: "sessions" });
  const oldSessions = sessionsOf(old);
  assert.ok(oldSessions, "legacy chats still get sessions view controls and side panel");
  assert.equal(oldSessions.mainSessionId, MAIN.id, "falls back to the first participant as primary session");

  const emptyLegacy = sessionsConversation({ mainSessionParticipantId: undefined, participants: [], chatView: "sessions" });
  const emptySessions = sessionsOf(emptyLegacy);
  assert.ok(emptySessions, "legacy chats with no remaining participants still get the side panel for artifacts and files");
  assert.equal(emptySessions.mainSessionId, "");

  assert.equal(sessionsOf(sessionsConversation({ chatView: "classic" }), "classic"), undefined);

  const reply = chatMessage("main-1", "participant", 2, { participantId: MAIN.id, participantLabel: "main", content: "On it." });
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(reply, { replyCount: 2, replyPreviewMessages: [] })} /></TooltipProvider>);
  });
  const root = renderer!.root;
  assert.equal(root.find((node) => node.type === "article").props["data-presentation"], undefined);
  assert.ok(root.findAll(hasClass("message-avatar")).length > 0, "the avatar is there");
  assert.equal(textOf(root.findAll((node) => node.type === "strong")[0]!), "main");
  assert.equal(root.findAll(hasClass("message-provider")).length, 1);
  assert.equal(root.findAll(hasClass("chat-rt-status")).length, 1, "the member's state, as before");
  assert.equal(root.findAll((node) => node.props?.["data-testid"] === "chat-message-hover-when").length, 0);
  assert.match(textOf(root.find(hasClass("chat-thread-pill"))), /2 replies/);
  assert.equal(root.findAll((node) => node.props?.label === "Reply in thread").length > 0, true);
  act(() => renderer!.unmount());
});
