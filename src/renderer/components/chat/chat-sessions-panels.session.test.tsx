import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildSessionsViewIndex, memberSessionMessages } from "../../../shared/mainSession";
import { latestTaskByMember, sessionsMemberActivity, sessionsMemberRows } from "../../../shared/mainSessionView";
import type { AgentHealth, ChatMessage } from "../../../shared/types";
import { SubagentProvidersContext } from "./subagent-providers-context";
import { ChatMembersPanel } from "./chat-members-panel";
import { ChatMemberSessionPanel, type ChatMemberSendRequest } from "./chat-member-session-panel";
import { ChatThreadPanel } from "./chat-thread-panel";
import { draftKey, isEmptyDraftText, memberDraftKey, setStoredDraft, storedDraft } from "../../app/composer-draft-store";
import { DREW, GERA, MAIN, PARTICIPANTS, chatMessage, sessionsMessages, disclosure } from "./chat-sessions-fixtures.test";
import { noop, textOf, byTestId, openProviders, STATUSES, SETTINGS, renderLiveSession, sessionHead, renderSession } from "./chat-sessions-panels.test-helpers";

test("a member's session shows its task folded to one line, its messages without avatars, and its composer writes to that member only", async () => {
  const messages = sessionsMessages();
  const index = buildSessionsViewIndex(messages, MAIN.id);
  const session = memberSessionMessages(messages, DREW.id, index);
  const sent: ChatMemberSendRequest[] = [];
  // Its draft is kept with the chat (composer-draft-store.ts).
  const draft = draftKey("text", memberDraftKey("chat-sessions", DREW.id));
  setStoredDraft(draft, "Also check the logout button", "", isEmptyDraftText);
  const messageProps = (message: ChatMessage) => ({
    activityDisclosure: disclosure(),
    message,
    conversationId: "chat-sessions",
    participants: PARTICIPANTS,
    participantStatusById: STATUSES,
    busy: false,
    onApproveMentions: noop,
    onRejectMentions: noop,
    onRespondToChoice: noop,
    onToggleReaction: noop
  });
  const sharedNode = document.createElement("textarea");
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMemberSessionPanel
          member={DREW}
          title="Task for drew: fix the drew part"
          detail="Codex CLI"
          readOnly={false}
          mainSessionId={MAIN.id}
          status="running"
          runIds={["run-drew"]}
          messages={session}
          messageProps={messageProps}
          appSettings={SETTINGS}
          conversationId="chat-sessions"
          busy={false}
          hasOlderMessages={false}
          olderMessagesLoading={false}
          onLoadOlderMessages={noop}
          onSend={async (request) => { sent.push(request); return true; }}
          onStopRuns={noop}
          onBack={noop}
          onClose={noop}
        />
      </TooltipProvider>,
      // One DOM node for every ref: a new one per call makes Radix re-anchor forever.
      { createNodeMock: () => sharedNode }
    );
  });
  const root = renderer!.root;
  const fold = root.find(byTestId("chat-member-task"));
  assert.match(textOf(fold), /^Task/, "the main session's task is the task: no label for the main session");
  assert.doesNotMatch(textOf(fold), /main session/i);
  assert.match(textOf(fold), /Task for drew: fix the drew part/);
  assert.doesNotMatch(textOf(fold), /with every detail/, "folded to its first line");
  act(() => fold.findAll((node) => node.type === "button")[0]!.props.onClick());
  assert.match(textOf(root.find(byTestId("chat-member-task"))), /with every detail/, "opens to the whole task");

  const articles = root.findAll((node) => node.type === "article");
  assert.deepEqual(articles.map((article) => article.props["data-message-id"]), ["drew-question", "main-answer", "to-drew", "drew-running"]);
  assert.ok(articles.every((article) => article.props["data-presentation"] === "sessions"));
  assert.equal(root.findAll((node) => typeof node.type === "string" && typeof node.props.className === "string" && node.props.className.split(" ").includes("message-avatar")).length, 0);
  const answerMeta = articles[1]!.find((node) => typeof node.props.className === "string" && node.props.className.split(" ").includes("message-meta"));
  assert.ok(answerMeta.findAll((node) => node.props?.["data-provider-kind"] === MAIN.kind).length > 0, "the main session's answer is told apart by its provider's logo");
  assert.doesNotMatch(textOf(articles[1]!), /main session/i, "named by nothing");
  assert.equal(root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-replies").length, 0,
    "in drew's own session the answer reads in full, not as a Replied row");

  const composer = root.find((node) => node.props?.testId === "chat-member-composer");
  assert.equal(composer.props.placeholder, "Message Task for drew: fix the drew part...");
  assert.deepEqual(composer.props.participants, [], "no members to mention: it writes to this one");
  let result: boolean | undefined;
  await act(async () => { result = await composer.props.onSend([{ path: "src/logout.ts" }], [], [], undefined); });
  assert.equal(result, true);
  assert.deepEqual(sent, [{
    content: "Also check the logout button",
    repoFileMentions: [{ path: "src/logout.ts" }],
    imageAttachments: [],
    skillMentions: [],
    targetParticipantIds: [DREW.id]
  }], "no @ needed: the message goes to this member only");
  assert.equal(storedDraft(draft, ""), "", "the panel's draft is cleared once sent");
  act(() => renderer!.unmount());
});

test("only the task a member's session opens with is folded: a later request stands whole, with Send now and × while the member has not taken it", () => {
  const messages = sessionsMessages();
  const session = memberSessionMessages(messages, DREW.id, buildSessionsViewIndex(messages, MAIN.id));
  const task = session.find((message) => message.metadata?.participantRequest)!;
  const items = task.metadata!.participantRequest!.items.map((one) => ({ ...one, prompt: "Use blue.\n\nAnd keep the border." }));
  const later: ChatMessage = { ...task, id: "later-request", metadata: { ...task.metadata, participantRequest: { ...task.metadata!.participantRequest!, id: "later", items } } };
  const pressed: unknown[] = [];
  const panel = (waiting: boolean) => {
    const renderer = renderLiveSession({ messages: [...session, later], ...(waiting ? { waiting: new Map([[later.id, [{ runId: "run-later", behindRunId: "run-drew" }]]]) } : {}),
      messageProps: (message) => ({ activityDisclosure: disclosure(), message, conversationId: "chat-sessions", participants: PARTICIPANTS, participantStatusById: STATUSES, busy: false,
        onApproveMentions: noop, onRejectMentions: noop, onRespondToChoice: noop, onToggleReaction: noop,
        onStopRun: (runId) => pressed.push(["x", runId]), onSendNow: (behind, runId) => pressed.push(["now", behind, runId]) }) });
    assert.equal(renderer.root.findAll(byTestId("chat-member-task")).length, 1);
    return renderer;
  };
  const waits = panel(true);
  const card = waits.root.find(byTestId("chat-member-request"));
  assert.match(textOf(card), /Use blue\.[^]*And keep the border\./);
  act(() => card.find((node) => node.type === "button" && node.props["data-testid"] === "chat-waiting-send-now").props.onClick());
  act(() => waits.unmount());
  const again = panel(true);
  act(() => again.root.find(byTestId("chat-member-request")).findAll((node) => node.type === "button").at(-1)!.props.onClick({ defaultPrevented: false }));
  act(() => again.unmount());
  assert.deepEqual(pressed, [["now", "run-drew", "run-later"], ["x", "run-later"]]);
  const taken = panel(false);
  assert.equal(taken.root.find(byTestId("chat-member-request")).findAll((node) => node.type === "button").length, 0);
  act(() => taken.unmount());
});

test("a running member's session has no Running label, no time and no Stop in its header: Stop is the composer's button and stops the runs the header's did", () => {
  const stopped: Array<readonly string[]> = [];
  const renderer = renderLiveSession({ onStopRuns: (runIds) => stopped.push(runIds) });
  const root = renderer.root;
  const head = sessionHead(renderer.root);
  assert.equal(head.findAll((node) => node.props?.["data-work-status"] !== undefined).length, 0, "no status label while it runs");
  assert.doesNotMatch(textOf(head), /Running/, "nor the word");
  assert.equal(head.findAll((node) => typeof node.props?.className === "string" && node.props.className.includes("elapsed")).length, 0, "nor its time");
  assert.equal(root.findAll(byTestId("chat-member-session-stop")).length, 0, "no square Stop in the header");
  assert.ok(head.findAll(byTestId("panel-back")).length > 0 && head.findAll((node) => node.props?.label === "Close").length > 0, "Back and Close stay");
  const composer = root.find((node) => node.props?.testId === "chat-member-composer");
  assert.equal(composer.props.stop?.label, "Stop Task for drew", "the composer stops what the header stopped, under the header button's name");
  composer.props.stop.onStop();
  assert.deepEqual(stopped, [["run-drew", "run-drew-queued"]], "every live run of this member, through the one stop handler");
  // Stop takes the send button's place, as the main session's.
  assert.equal(root.findAll(byTestId("chat-composer-stop")).length, 1);
  act(() => renderer.unmount());
});

test("a member's composer shows Stop only where the header's button did: with a run live and a stop handler, never without", () => {
  const idle = renderLiveSession({ status: "done", runIds: [] });
  assert.equal(idle.root.find((node) => node.props?.testId === "chat-member-composer").props.stop, undefined, "no live run: back to Send");
  assert.equal(idle.root.findAll(byTestId("chat-composer-stop")).length, 0);
  act(() => idle.unmount());
  const noHandler = renderLiveSession({ onStopRuns: undefined });
  assert.equal(noHandler.root.find((node) => node.props?.testId === "chat-member-composer").props.stop, undefined, "no way to stop: no button");
  act(() => noHandler.unmount());
  // It waits for the User with its run still live: Stop stays, and its state is still named.
  const waiting = renderLiveSession({ status: "waiting" });
  assert.equal(waiting.root.find((node) => node.props?.testId === "chat-member-composer").props.stop?.label, "Stop Task for drew");
  assert.equal(sessionHead(waiting.root).findAll((node) => node.props?.["data-work-status"] === "waiting").length, 1, "only Running is gone from the header");
  act(() => waiting.unmount());
});

test("a former member's session is read-only: no composer, no Stop, a line saying it left", () => {
  const renderer = renderSession({});
  const root = renderer.root;
  assert.equal(root.findAll((node) => node.props?.testId === "chat-member-composer").length, 0);
  assert.equal(root.findAll(byTestId("chat-member-session-stop")).length, 0);
  assert.match(textOf(root.find(byTestId("chat-member-session-gone"))), /Removed from the chat/);
  assert.deepEqual(root.findAll((node) => node.type === "article").map((article) => article.props["data-message-id"]), ["gera-reply"], "its session stays readable");
  act(() => renderer.unmount());
});

test("a former member's session head keeps the provider logo its task named", () => {
  const renderer = renderSession({ member: { id: GERA.id, kind: "gemini-cli" } });
  const head = renderer.root.find((node) => typeof node.type === "string" && typeof node.props.className === "string" && node.props.className.includes("chat-member-session-head"));
  assert.equal(head.findAll((node) => node.props?.["data-provider-kind"] === "gemini-cli").length, 1);
  act(() => renderer.unmount());
});

test("opened at a message, a member's session scrolls to it and marks it for a moment", () => {
  const host = document.createElement("div");
  const target = document.createElement("article");
  target.dataset.messageId = "gera-reply";
  host.append(target);
  let scrolled = false;
  target.scrollIntoView = () => { scrolled = true; };
  const body = { querySelector: (selector: string) => (selector.includes("gera-reply") ? target : null), scrollTop: 0, scrollHeight: 10 };
  const shared = document.createElement("div");
  const messages = sessionsMessages();
  const index = buildSessionsViewIndex(messages, MAIN.id);
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMemberSessionPanel
          member={{ id: GERA.id }} title="Task for gera" detail="" readOnly focus={{ messageId: "gera-reply", nonce: 1 }} mainSessionId={MAIN.id} status="done"
          runIds={[]} messages={memberSessionMessages(messages, GERA.id, index)} messageProps={(message) => ({
            activityDisclosure: disclosure(), message, conversationId: "chat-sessions", participants: PARTICIPANTS, participantStatusById: STATUSES, busy: false,
            onApproveMentions: noop, onRejectMentions: noop, onRespondToChoice: noop, onToggleReaction: noop
          })} appSettings={SETTINGS} conversationId="chat-sessions" busy={false} hasOlderMessages={false} olderMessagesLoading={false}
          onLoadOlderMessages={noop} onSend={async () => true} onBack={noop} onClose={noop}
        />
      </TooltipProvider>,
      { createNodeMock: (element) => (typeof element.props?.className === "string" && element.props.className.includes("chat-member-session-body") ? body : shared) }
    );
  });
  assert.equal(scrolled, true, "scrolled to the task's reply");
  assert.ok(target.classList.contains("message-focused"), "marked for a moment");
  act(() => renderer!.unmount());
});

test("the side panel has no title and no main session row, says nothing when empty; a member's session has its settings and its model chip in its composer", async () => {
  const messages = sessionsMessages();
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMembersPanel
          rows={sessionsMemberRows(PARTICIPANTS, MAIN.id, STATUSES, latestTaskByMember(messages))}
          activity={sessionsMemberActivity(messages)} runIdsByParticipantId={new Map()} memberTitle={() => "A task"}
          onOpenMember={noop} onClose={noop}
        />
      </TooltipProvider>
    );
  });
  const panel = renderer!.root.find(byTestId("chat-members-panel"));
  assert.equal(panel.findAll((node) => node.type === "h2").length, 0, "no title, only the close button");
  assert.doesNotMatch(textOf(panel), /members?/i, "the sessions view never says members");
  assert.doesNotMatch(textOf(panel), /Main session/, "the main session is not listed: its settings are its composer chip");
  assert.equal(renderer!.root.findAll(byTestId("chat-members-main")).length, 0);
  openProviders(renderer!.root);
  assert.equal(renderer!.root.find(byTestId("chat-members-body")).findAll(byTestId("chat-members-row"))[0]?.props["data-participant-id"], DREW.id, "the delegated sessions first");
  act(() => renderer!.unmount());

  // A new chat's Agents are every ready CLI, with no Add step and no scope
  // switch (the User, 2026-11-26); none ready says so and offers Set up.
  const added: string[] = [];
  let finishAdding: (ok: boolean) => void = noop;
  const agentsPanel = (ready: string[]): ReturnType<typeof create> => {
    const agents = ["codex-cli", "claude-code", "gemini-cli", "grok-cli"].map((kind) => (ready.includes(kind)
      ? { kind, label: kind, installed: true, detection: "detected", runnable: "ready", authentication: "ready" }
      : { kind, label: kind, installed: false, detection: "not-detected" })) as unknown as AgentHealth[];
    let created: ReturnType<typeof create> | undefined;
    act(() => {
      created = create(
        <TooltipProvider>
          <SubagentProvidersContext.Provider value={{ agents, providers: [], hosts: [], update: async () => true, addMember: (kind) => { added.push(kind); return new Promise<boolean>((resolve) => { finishAdding = resolve; }); }, openSetup: noop }}>
            <ChatMembersPanel rows={{ current: [], previous: [] }} activity={sessionsMemberActivity([])} runIdsByParticipantId={new Map()}
              subagents={{ thread: { entries: [] } }} memberTitle={() => ""} onOpenMember={noop} onClose={noop} />
          </SubagentProvidersContext.Provider>
        </TooltipProvider>
      );
    });
    return created!;
  };
  const listed = agentsPanel(["claude-code", "codex-cli"]);
  assert.deepEqual(listed.root.findAll(byTestId("chat-subagent")).map((row) => row.props["data-provider-kind"]), ["claude-code", "codex-cli"]);
  for (const row of listed.root.findAll(byTestId("chat-subagent"))) {
    const ring = row.find(byTestId("chat-plan-usage"));
    act(() => ring.props.onClick());
    const detail = row.find(byTestId("chat-plan-usage-detail"));
    assert.match(textOf(detail), row.props["data-provider-kind"] === "claude-code" ? /Claude Code usage/ : /Codex usage/);
    assert.equal(row.find(byTestId("chat-subagent-toggle")).props["aria-expanded"], false);
    act(() => ring.props.onClick());
  }
  assert.equal(listed.root.findAll(byTestId("chat-subagent-add")).length, 0, "nothing to add");
  const plus = listed.root.findAll(byTestId("chat-subagent-add-member"));
  assert.equal(plus.length, 2, "a + on every ready CLI's row");
  await act(async () => { plus[1]!.props.onClick({ defaultPrevented: false }); });
  assert.deepEqual(added, ["codex-cli"], "+ adds a member on that CLI, nothing asked");
  const adding = listed.root.findAll(byTestId("chat-subagent-add-member"))[1]!;
  assert.equal(adding.props["data-busy"], "true", "while it is added, the + is a spinner");
  assert.equal(adding.props.disabled, true, "and cannot add a second one meanwhile");
  await act(async () => { finishAdding(true); });
  assert.equal(listed.root.findAll(byTestId("chat-subagent-toggle"))[1]!.props["aria-expanded"], true, "its row opens on the new member");
  assert.equal(listed.root.findAll(byTestId("chat-subagents-empty")).length, 0);
  act(() => listed.unmount());
  const empty = agentsPanel([]);
  assert.match(textOf(empty.root.find(byTestId("chat-subagents-empty"))), /^No CLI is ready\./);
  act(() => empty.unmount());

  const session = renderSession({ member: DREW, readOnly: false, settings: <span data-testid="drew-settings" />, chip: <span data-testid="drew-chip" /> });
  assert.equal(session.root.findAll(byTestId("drew-settings")).length, 1, "its … menu in its session's header");
  const composer = session.root.find((node) => node.props?.testId === "chat-member-composer");
  assert.equal(composer.props.footerChip.props["data-testid"], "drew-chip", "its controls under its composer");
  act(() => session.unmount());
});

test("D1: member session panel and thread panel virtualize 150-message histories within the DOM budget and focus off-screen rows", async () => {
  const prevRaf = window.requestAnimationFrame;
  const prevCancel = window.cancelAnimationFrame;
  if (typeof window.requestAnimationFrame !== "function") {
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => window.setTimeout(() => cb(performance.now()), 0);
    window.cancelAnimationFrame = (id: number): void => window.clearTimeout(id);
  }
  const manyMessages: ChatMessage[] = Array.from({ length: 150 }, (_, index) =>
    chatMessage(`m-${index}`, index % 2 === 0 ? "participant" : "user", index + 1, {
      participantId: index % 2 === 0 ? DREW.id : undefined,
      participantLabel: index % 2 === 0 ? "drew" : undefined,
      content: `Reply number ${index} with enough text to render.`
    })
  );
  const messageProps = (message: ChatMessage) => ({
    activityDisclosure: disclosure(), message, conversationId: "chat-big", participants: PARTICIPANTS,
    participantStatusById: STATUSES, busy: false, onApproveMentions: noop, onRejectMentions: noop,
    onRespondToChoice: noop, onToggleReaction: noop
  });
  const renderMemberPanel = (focus?: { messageId: string; nonce: number }) => (
    <TooltipProvider>
      <ChatMemberSessionPanel
        member={DREW} title="Long session" detail="Codex CLI" readOnly={false} focus={focus}
        mainSessionId={MAIN.id} status="done" runIds={[]} messages={manyMessages} messageProps={messageProps}
        appSettings={SETTINGS} conversationId="chat-big" busy={false} hasOlderMessages olderMessagesLoading={false}
        onLoadOlderMessages={noop} onSend={async () => true} onBack={noop} onClose={noop}
      />
    </TooltipProvider>
  );

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await domAct(async () => { root.render(renderMemberPanel()); });
    const sessionRows = host.querySelectorAll(".chat-member-session-body [data-index]");
    const sessionElements = host.querySelectorAll("*").length;
    assert.ok(sessionRows.length > 0 && sessionRows.length <= 22, `expected bounded virtual rows, got ${sessionRows.length}`);
    assert.ok(sessionElements < 1500, `expected <1500 DOM elements in 150-msg member session, got ${sessionElements}`);

    // Focus an early off-screen message: virtualizer mounts it and applies highlight.
    const body = host.querySelector<HTMLDivElement>(".chat-member-session-body")!;
    Object.defineProperty(body, "clientHeight", { configurable: true, get: () => 600 });
    Object.defineProperty(body, "offsetHeight", { configurable: true, get: () => 600 });
    Object.defineProperty(body, "scrollHeight", {
      configurable: true,
      get: () => {
        const inner = body.querySelector<HTMLDivElement>(".virtual-timeline-inner");
        return Math.max(600, Number.parseFloat(inner?.style.height ?? "0") || 600);
      }
    });
    let scrollTop = body.scrollHeight - 600;
    Object.defineProperty(body, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, body.scrollHeight - 600));
        body.dispatchEvent(new window.Event("scroll"));
      }
    });
    body.scrollTo = ((options: ScrollToOptions) => { body.scrollTop = options.top ?? body.scrollTop; }) as typeof body.scrollTo;
    assert.equal(host.querySelector('[data-message-id="m-2"]'), null, "early message is virtualized out before focus");

    await domAct(async () => {
      root.render(renderMemberPanel({ messageId: "m-2", nonce: 1 }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    const focused = host.querySelector<HTMLElement>('[data-message-id="m-2"]');
    assert.ok(focused, "off-screen focused message is mounted after scrolling to index");
    assert.ok(focused.classList.contains("message-focused"), "off-screen focused message receives highlight");

    // Thread panel with 150 replies stays within the same virtual row and DOM budget.
    const threadRoot = chatMessage("thread-root", "user", 0, { content: "Root message" });
    await domAct(async () => {
      root.render(
        <TooltipProvider>
          <ChatThreadPanel
            activityDisclosure={disclosure()} rootMessage={threadRoot} replies={manyMessages} replyCount={manyMessages.length}
            participants={PARTICIPANTS} participantStatusById={STATUSES} conversationId="chat-big"
            contextUsageByParticipant={new Map()} sessionsByParticipant={new Map()} settings={SETTINGS} draft="" busy={false}
            liveProgressById={new Map()} onDraftChange={noop} onSend={async () => true} onClose={noop}
            onApproveMentions={noop} onRejectMentions={noop} onRespondToChoice={noop} onToggleReaction={noop}
            onCompactParticipant={async () => undefined} continuedMentionRequestIds={new Set()}
            inferredParticipantRequestsByTrigger={new Map()}
            submittingApprovalIds={new Set()} onRespondToAppToolApproval={async () => undefined}
          />
        </TooltipProvider>
      );
    });
    const threadRows = host.querySelectorAll(".chat-thread-body [data-index]");
    const threadElements = host.querySelectorAll("*").length;
    assert.ok(threadRows.length > 0 && threadRows.length <= 22, `expected bounded thread virtual rows, got ${threadRows.length}`);
    assert.ok(threadElements < 1500, `expected <1500 DOM elements in 150-reply thread, got ${threadElements}`);
  } finally {
    await domAct(async () => { root.unmount(); });
    host.remove();
    window.requestAnimationFrame = prevRaf;
    window.cancelAnimationFrame = prevCancel;
  }
});
