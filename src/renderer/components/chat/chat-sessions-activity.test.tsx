// A running reply of the sessions view (the User, 2026-11-21), T3 Code's turn
// in progress: "Working for 4s" over a hairline, then its steps folded into
// one live line naming the step in progress, shimmering, which opens to one
// quiet row per step by kind (the User, 2026-11-27); its words and posts in
// order; once done, its Worked for opens to the same rows.
import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatAgentActivityEvent, ChatMessage } from "../../../shared/types";
import { ChatMessageItem } from "./chat-message-item";
import { newestActivityBlocks } from "./chat-activity-rows";
import { ChatWaitingMessageActions } from "./chat-waiting-message";
import { queuedRowsOf } from "./chat-queue";
import { ChatQueueEditContext, QueueEditor } from "./use-queued-message-edit";
import { chatTopLevelMessages } from "./chat-thread-data";
import { DREW, MAIN, PARTICIPANTS, chatMessage, disclosure, sessionsConversation, sessionsMessages } from "./chat-sessions-fixtures.test";

import { WORK_ROWS, activity, hasClass, itemProps, liveLineOf, manySteps, noop, pressLiveLine, renderSessionsRow, rowsOf, sessionsOf, textOf, workEvents } from "./chat-sessions-activity-fixtures.test";

test("a running reply keeps its steps, its words and its posts in the order they came (each run folded above the words after it), and its turn's tasks after them", () => {
  const messages = sessionsMessages().map((message) => message.id === "main-1" ? { ...message, status: "pending" as const, content: "" } : message);
  const sessions = sessionsOf(sessionsConversation({}, messages));
  const reply = messages.find((message) => message.id === "main-1")!;
  const content = "Checking the login form.\n\nThe form is fine.";
  const events = [activity("a1", "tool", "Reading file", 0, "src/login.ts"), activity("a2", "command", "Running command", 26, "npm test")];
  const posted = { ...reply, metadata: { ...reply.metadata, interimPosts: [{ id: "post-1", content: "Tests started.", createdAt: new Date().toISOString(), afterContentLength: 24 }] } } as ChatMessage;
  const root = renderSessionsRow(posted, sessions, { liveProgress: { participantLabel: "main", state: "running" as const, partialContent: content, activityEvents: events } } as Partial<Parameters<typeof ChatMessageItem>[0]>);
  const running = root.find((node) => node.props?.["data-testid"] === "chat-sessions-running");
  const order = running.findAll((node) => typeof node.type === "string" && (
    node.props["data-testid"] === "chat-live-step" || node.props["data-testid"] === "chat-steps-fold" || node.props["data-testid"] === "chat-sessions-activity-row" || hasClass("chat-sessions-activity-words")(node) ||
    hasClass("chat-interim-post")(node) || node.props["data-testid"] === "chat-delegation-row"))
    .map((node) => node.props["data-testid"] === "chat-live-step" ? `live:${textOf(node)}` : node.props["data-testid"] === "chat-steps-fold" ? `fold:${textOf(node)}`
      : node.props["data-testid"] === "chat-sessions-activity-row" ? `row:${textOf(node)}`
      : node.props["data-testid"] === "chat-delegation-row" ? "task" : hasClass("chat-interim-post")(node) ? `post:${textOf(node)}` : `words:${textOf(node)}`);
  assert.deepEqual(order, ["fold:1 step", "words:Checking the login form.", "post:Tests started.", "fold:1 step", "words:The form is fine.", "task", "task"],
    "words written after its newest step: no live line");
});

test("a finished reply of the sessions view shows its run of steps in place as one folded line that opens alone; the classic view keeps its pill and its stream", () => {
  const sessions = sessionsOf(sessionsConversation());
  const done = chatMessage("main-done", "participant", 14, {
    participantId: MAIN.id, content: "The rate is 1.08.", metadata: { workedMs: 4_000, activityEvents: workEvents() }
  } as Partial<ChatMessage>);
  const closed = renderSessionsRow(done, sessions);
  const fold = closed.find((node) => node.props?.["data-testid"] === "chat-worked-fold");
  assert.equal(textOf(fold.find((node) => hasClass("chat-worked-fold-toggle")(node))), "Worked for 4s", "the duration line only");
  assert.equal(fold.findAll((node) => node.type === "button" && hasClass("chat-worked-fold-toggle")(node)).length, 0, "it opens nothing");
  const run = closed.find((node) => node.type === "button" && node.props["data-testid"] === "chat-sessions-run-fold");
  assert.equal(textOf(run), "6 steps");
  assert.equal(run.props["aria-expanded"], false);
  assert.equal(rowsOf(closed).length, 0, "folded once it is done");
  act(() => run.props.onClick());
  assert.deepEqual(rowsOf(closed), WORK_ROWS.map((row) => [...row, ""]), "the same rows, none shimmering");
  assert.match(textOf(closed), /The rate is 1\.08\./, "its text stays");
  assert.equal(closed.findAll((node) => node.props?.label === "Show full stream" || node.props?.label === "Hide full stream").length, 0, "the fold is the one control");
  act(() => run.props.onClick());
  assert.equal(rowsOf(closed).length, 0, "pressed again, folded");

  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(done)} /></TooltipProvider>);
  });
  assert.equal(textOf(renderer!.root.find(hasClass("chat-worked"))), "Worked for 4s", "the classic view's pill");
  assert.equal(rowsOf(renderer!.root).length, 0, "no sessions rows in the classic view");
  act(() => renderer!.unmount());
});

test("a finished turn keeps every text in view and folds each block of tool calls between them on its own (the User, 2026-12-13)", () => {
  const sessions = sessionsOf(sessionsConversation());
  const transcript = "First text.\n\nSecond text.\n\nFinal answer.";
  const done = chatMessage("main-texts", "participant", 14, {
    participantId: MAIN.id, content: "Final answer.", metadata: {
      workedMs: 163_000,
      processingTranscript: { content: transcript, capturedAt: new Date().toISOString(), originalLength: transcript.length },
      activityEvents: [activity("a1", "command", "Running command", 11, "npm test"), activity("a2", "tool", "Reading file", 25, "src/login.ts")]
    }
  } as Partial<ChatMessage>);
  const root = renderSessionsRow(done, sessions);
  const order = () => root.find((node) => node.props?.["data-testid"] === "chat-worked-fold").findAll((node) => typeof node.type === "string" && (
    node.props["data-testid"] === "chat-sessions-run-fold" || node.props["data-testid"] === "chat-sessions-activity-row" || hasClass("chat-sessions-activity-words")(node)))
    .map((node) => node.props["data-testid"] === "chat-sessions-run-fold" ? `fold:${textOf(node)}` : node.props["data-testid"] === "chat-sessions-activity-row" ? "row" : textOf(node));
  assert.deepEqual(order(), ["First text.", "fold:npm test", "Second text.", "fold:src/login.ts"], "closed: every text, each block folded in its place");
  assert.match(textOf(root), /Final answer\./, "and the last text, as before");
  const folds = () => root.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-sessions-run-fold");
  act(() => folds()[0]!.props.onClick());
  assert.deepEqual(order(), ["First text.", "fold:npm test", "row", "Second text.", "fold:src/login.ts"], "only that block opened");
  act(() => folds()[1]!.props.onClick());
  act(() => folds()[0]!.props.onClick());
  assert.deepEqual(order(), ["First text.", "fold:npm test", "Second text.", "fold:src/login.ts", "row"], "each block opens and closes alone");
  assert.equal(root.findAll((node) => node.props?.["data-testid"] === "chat-sessions-finished-words").length, 0, "no second copy of the texts");
});

test("a part of a turn the User's next message joined shows its steps as 'N steps' with no Worked for of its own; with nothing in it, it is not drawn", () => {
  const sessions = sessionsOf(sessionsConversation());
  const part = chatMessage("main-part", "participant", 14, {
    participantId: MAIN.id, content: "Checking the rate first.", metadata: { turnContinues: true, activityEvents: workEvents() }
  } as Partial<ChatMessage>);
  const root = renderSessionsRow(part, sessions);
  assert.equal(root.findAll((node) => node.props?.["data-testid"] === "chat-worked-fold").length, 0, "no Worked for: the turn's one is on its last part");
  assert.equal(root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-turn-continues").length, 1);
  const fold = root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-sessions-run-fold");
  assert.equal(textOf(fold), "6 steps");
  assert.equal(rowsOf(root).length, 0, "its steps folded into one quiet line");
  act(() => fold.props.onClick());
  assert.deepEqual(rowsOf(root), WORK_ROWS.map((row) => [...row, ""]), "pressed, its steps");
  act(() => fold.props.onClick());
  assert.equal(rowsOf(root).length, 0, "pressed again, folded");
  assert.match(textOf(root), /Checking the rate first\./);
  const empty = chatMessage("main-empty", "participant", 15, { participantId: MAIN.id, content: "", metadata: { turnContinues: true } } as Partial<ChatMessage>);
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(empty, { presentation: "sessions" })} /></TooltipProvider>);
  });
  assert.equal(renderer!.toJSON(), null, "a part with nothing in it is not drawn");
  act(() => renderer!.unmount());
  // Nor does it get a row of the timeline (a row around nothing left a gap).
  const conversation = sessionsConversation({}, [...sessionsMessages(), empty]);
  assert.equal(sessionsOf(conversation).mainMessages.some((message) => message.id === "main-empty"), false, "no row in the sessions view");
  assert.equal(chatTopLevelMessages(conversation).some((message) => message.id === "main-empty"), false, "no row in the classic view");
});

test("the classic view's part of a turn her next message joined folds its steps into 'N steps', and Show full stream still opens and closes its full stream", () => {
  const part = chatMessage("main-part", "participant", 14, {
    participantId: MAIN.id, content: "Checking the rate first.",
    metadata: { turnContinues: true, activityEvents: workEvents(), processingTranscript: { content: "Let me look at the atlas.\n\nChecking the rate first." } }
  } as Partial<ChatMessage>);
  const opened = new Set<string>();
  const toggles = { ...disclosure(), expandedProcessingTranscriptMessageIds: opened, toggleProcessingTranscript: (id: string) => { opened.has(id) ? opened.delete(id) : opened.add(id); } };
  const render = (): { root: ReactTestInstance; unmount: () => void } => {
    let renderer: ReturnType<typeof create> | undefined;
    act(() => {
      renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(part, { activityDisclosure: toggles })} /></TooltipProvider>);
    });
    return { root: renderer!.root, unmount: () => act(() => renderer!.unmount()) };
  };
  const closed = render();
  assert.equal(closed.root.findAll(hasClass("chat-worked")).length, 0, "no Worked for of its own");
  assert.equal(closed.root.findAll(hasClass("chat-inline-transcript")).length, 0, "its steps folded");
  assert.match(textOf(closed.root), /Checking the rate first\./, "its words stay");
  const steps = closed.root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-steps-fold");
  assert.equal(textOf(steps), "6 steps");
  act(() => steps.props.onClick());
  assert.equal(closed.root.findAll(hasClass("chat-inline-transcript")).length > 0, true, "pressed, its steps between its words");
  assert.doesNotMatch(textOf(closed.root), /Let me look at the atlas\./, "the full stream stays closed until asked");
  const show = closed.root.find((node) => node.props?.label === "Show full stream" && typeof node.props.onClick === "function");
  assert.equal(show.props.pressed, false);
  act(() => show.props.onClick());
  closed.unmount();
  const open = render();
  assert.match(textOf(open.root), /Let me look at the atlas\./, "Show full stream opens it");
  const hide = open.root.find((node) => node.props?.label === "Hide full stream" && typeof node.props.onClick === "function");
  act(() => hide.props.onClick());
  open.unmount();
  const closedAgain = render();
  assert.doesNotMatch(textOf(closedAgain.root), /Let me look at the atlas\./, "and Hide full stream closes it");
  closedAgain.unmount();
});

test("a Claude Code member's live line names the step it is at; opened, its steps are folded as its CLI folds them: how many of each; pressed, their rows", () => {
  const sessions = sessionsOf(sessionsConversation());
  const steps = [
    activity("a1", "tool", "accord_agents - app_artifact_read (MCP)", 0),
    activity("a2", "command", "Listing the old chat's artifacts", 0, "sqlite3 -readonly app.db '.tables'"),
    activity("a3", "tool", "Reading /tmp/known-issues.md", 0),
    activity("a4", "file-edit", "Update(/tmp/known-issues.md)", 0),
    activity("a5", "command", "Running the affected tests", 0, "npm test")
  ];
  const lines = (root: ReactTestInstance): string[] => root.findAll((node) => typeof node.type === "string" &&
    (node.props["data-testid"] === "chat-sessions-step-fold" || node.props["data-testid"] === "chat-sessions-activity-row"))
    .map((node) => `${node.props["data-testid"] === "chat-sessions-step-fold" ? "fold" : "row"}${node.props.className.includes("is-current") ? " current" : ""}: ${textOf(node)}`);
  const running = chatMessage("main-claude", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-claude" } });
  const live = (count: number) => renderSessionsRow(running, sessions, { participants: PARTICIPANTS,
    liveProgress: { participantLabel: "main", state: "running" as const, partialContent: "", activityEvents: steps.slice(0, count) } } as Partial<Parameters<typeof ChatMessageItem>[0]>);
  assert.deepEqual(liveLineOf(live(2)).slice(0, 2), ["shell", "Listing the old chat's artifacts"], "the live line: the step it is at");
  const five = live(5);
  assert.deepEqual(liveLineOf(five).slice(0, 2), ["shell", "Running the affected tests"]);
  assert.deepEqual(lines(five), []);
  pressLiveLine(five);
  assert.deepEqual(lines(five), ["fold: Read 1 file, called accord_agents, ran 1 shell command", "row: Update(/tmp/known-issues.md)", "fold: Ran 1 shell command"],
    "opened, its steps as its CLI folds them");

  const done = chatMessage("main-claude-done", "participant", 14, { participantId: MAIN.id, content: "Done.", metadata: { workedMs: 4_000, activityEvents: steps } } as Partial<ChatMessage>);
  const root = renderSessionsRow(done, sessions, { participants: PARTICIPANTS });
  const run = root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-sessions-run-fold");
  assert.equal(textOf(run), "5 steps", "a run of several kinds of steps: its count");
  act(() => run.props.onClick());
  assert.equal(rowsOf(root).length, 5, "opened, its rows");
});

test("a message no member has taken yet stands faded at the bottom, as Claude's queue: copy, the pencil and × on hover, Send now under it (quiet text, no frame), edited where it stands; its reply has no row", async () => {
  const base = sessionsConversation();
  const running = chatMessage("main-running", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-running", sourceMessageId: "u-first" } } as Partial<ChatMessage>);
  const waiting = chatMessage("u-waiting", "user", 13, { content: "And the docs?" });
  const queued = chatMessage("main-queued", "participant", 13, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-queued", sourceMessageId: "u-waiting", queuedBehind: { handle: "main" } } } as Partial<ChatMessage>);
  const messages = [...base.messages, running, waiting, queued];
  const sessions = sessionsOf({ ...base, messages });
  const shown = sessions.mainMessages.map((message) => message.id);
  assert.ok(shown.includes("main-running") && shown.includes("u-waiting"));
  assert.ok(!shown.includes("main-queued"), "no Queued row");
  const rows = queuedRowsOf(sessions.mainMessages, messages);
  assert.deepEqual([...rows], [["u-waiting", { runIds: ["run-queued"], sendAll: { count: 1, runs: [["run-running", "run-queued"]] } }]]);
  const stopped: string[] = [];
  const sentNow: string[] = [];
  const asked: string[] = [];
  (window as unknown as { consensus: unknown }).consensus = { editQueuedMessage: async (request: { action: string; content?: string }) => {
    asked.push([request.action, request.content].filter(Boolean).join(":"));
    return request.action === "hold" ? { ok: true, content: "And the docs?" } : { ok: true };
  } };
  const editor = new QueueEditor("chat-sessions");
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(<TooltipProvider><ChatQueueEditContext.Provider value={editor}><ChatMessageItem {...itemProps(waiting, { presentation: "sessions", queued: rows.get("u-waiting"),
    onStopRun: (runId: string) => { stopped.push(runId); }, onSendNow: (runId: string, waitingRunId?: string) => { sentNow.push(`${runId} for ${waitingRunId}`); } })} /></ChatQueueEditContext.Provider></TooltipProvider>); });
  const root = renderer!.root;
  const press = (testId: string): void => act(() => root.find((node) => node.type === "button" && node.props?.["data-testid"] === testId).props.onClick({ defaultPrevented: false, preventDefault: noop, stopPropagation: noop }));
  assert.ok(hasClass("is-queued")(root.find((node) => node.type === "article")));
  assert.deepEqual(root.find(hasClass("message-actions")).findAll((node) => node.type === "button").map((node) => node.props["aria-label"]), ["Copy message", "Edit", "Remove from queue"]);
  const sendNow = root.find((node) => typeof node.type !== "string" && node.props?.["data-testid"] === "chat-queue-send-all" && "variant" in node.props);
  assert.deepEqual([textOf(sendNow), sendNow.props.variant], ["Send now", "ghost"], "one message: Send now, not Send 1 now; muted text with no frame, as the waiting line's Send now was");
  press("chat-queue-send-all");
  assert.deepEqual([sentNow, stopped], [["run-running for run-queued"], []], "Send now names the running reply and the message that waits, and stops nothing");
  await act(async () => { await editor.start("u-waiting"); });
  const field = (): ReactTestInstance => root.find((node) => node.type === "textarea");
  assert.equal(field().props.value, "And the docs?", "edited where it stands");
  assert.equal(root.findAll(hasClass("message-actions")).length, 0);
  act(() => field().props.onChange({ target: { value: "And the docs, please?" } }));
  await act(async () => { root.find((node) => node.type === "button" && node.props?.["data-testid"] === "chat-queued-editor-save").props.onClick(); });
  assert.deepEqual(asked, ["hold", "save:And the docs, please?"]);
  assert.equal(root.findAll((node) => node.type === "textarea").length, 0, "saved, it is a message again");
  press("chat-queued-remove");
  assert.deepEqual(stopped, ["run-queued"], "× takes it back from the member it waits for");
  assert.equal(queuedRowsOf(sessions.mainMessages, messages, DREW.id).size, 0, "not in the queue of a member it was not sent to");
});

test("her message to a busy member is in her queue from the moment it is sent, its controls off until its reply is made", () => {
  const base = sessionsConversation();
  const running = chatMessage("main-running", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-running", sourceMessageId: "u-first" } } as Partial<ChatMessage>);
  const sent = chatMessage("u-sent", "user", 13, { content: "And the docs?", metadata: { askedParticipantIds: [MAIN.id] } } as Partial<ChatMessage>);
  const messages = [...base.messages, running, sent];
  const rows = queuedRowsOf(sessionsOf({ ...base, messages }).mainMessages, messages);
  assert.deepEqual([...rows], [["u-sent", { runIds: [], sendAll: { count: 1, runs: [] } }]], "queued at once: it was drawn sent, then grew into the queue");
  assert.equal(queuedRowsOf(sessionsOf({ ...base, messages }).mainMessages, messages, DREW.id).size, 0, "not in the queue of a member it was not sent to");
  const first = chatMessage("u-first-queued", "user", 12, { content: "First" });
  const firstReply = chatMessage("main-first-queued", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-q", sourceMessageId: "u-first-queued", queuedBehind: { handle: "main" } } } as Partial<ChatMessage>);
  const both = [...base.messages, running, first, firstReply, sent];
  assert.equal(queuedRowsOf(sessionsOf({ ...base, messages: both }).mainMessages, both).get("u-sent")?.sendAll?.count, 1, "Send now, not Send 2 now: one of them has nothing to send yet");
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(sent, { presentation: "sessions", queued: rows.get("u-sent"), onStopRun: noop, onSendNow: noop })} /></TooltipProvider>); });
  assert.deepEqual(renderer!.root.findAll((node) => node.type === "button").map((node) => `${node.props["aria-label"] ?? textOf(node)}${node.props.disabled ? " off" : ""}`),
    ["Copy message", "Remove from queue off", "Send now off"]);
});

test("a message to several members keeps under it what can be done for each one that has not taken it yet, saying who; one taken by all names nobody", () => {
  const base = sessionsConversation();
  const both = chatMessage("u-both", "user", 13, { content: "Both of you: the footer", metadata: { deliveryTargets: [MAIN.id, DREW.id] } } as Partial<ChatMessage>);
  const drewTook = chatMessage("drew-both", "participant", 13, { participantId: DREW.id, status: "pending", content: "", metadata: { runId: "run-drew", sourceMessageId: "u-both" } } as Partial<ChatMessage>);
  const mainRunning = chatMessage("main-running", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-main", sourceMessageId: "u-first" } } as Partial<ChatMessage>);
  const mainWaits = chatMessage("main-both", "participant", 14, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-main-both", sourceMessageId: "u-both", turnQueued: true } } as Partial<ChatMessage>);
  const lines = (messages: ChatMessage[]) => {
    const sessions = sessionsOf({ ...base, messages: [...base.messages, ...messages] });
    return renderSessionsRow(both, sessions, { onStopRun: noop, onSendNow: noop } as Partial<Parameters<typeof ChatMessageItem>[0]>)
      .findAll((node) => node.props?.["data-testid"] === "chat-waiting-message")
      .map((line) => [line.findAll((node) => node.props?.["data-testid"] === "chat-waiting-who").map(textOf).join(""), line.findAll((node) => node.type === "button").map(textOf).join(",")]);
  };
  assert.deepEqual(lines([mainRunning, both, drewTook, mainWaits]), [["Not taken yet", "Send now,"]], "drew took it: the main session's line alone, named by nothing");
  const drewWaits = { ...drewTook, metadata: { ...drewTook.metadata, turnQueued: true } };
  assert.deepEqual(lines([mainRunning, both, mainWaits, drewWaits]).map(([who]) => who), ["Not taken yet", "Not taken yet by Task for drew: fix the drew part"], "a line for each one, by its title");
  const mainTook = { ...mainWaits, metadata: { ...mainWaits.metadata, turnQueued: undefined } };
  assert.deepEqual(lines([both, drewTook, mainTook]), [], "taken by all: nothing under it");
  const untargeted = { ...both, metadata: {} };
  const renderedFor = (messages: ChatMessage[]) => renderSessionsRow(untargeted, sessionsOf({ ...base, messages: [...base.messages, ...messages] }), { onStopRun: noop, onSendNow: noop } as Partial<Parameters<typeof ChatMessageItem>[0]>)
    .findAll((node) => node.props?.["data-testid"] === "chat-waiting-who").map(textOf);
  assert.equal(renderedFor([mainRunning, untargeted, mainWaits, drewWaits]).length, 2, "two wait with no addressees recorded: each still named");
});


test("a finished long run opens to its newest 50 steps, and 'N earlier steps' opens the rest", () => {
  const sessions = sessionsOf(sessionsConversation());
  const done = chatMessage("main-long-done", "participant", 14, { participantId: MAIN.id, content: "Done.", metadata: { workedMs: 60_000, activityEvents: manySteps(70) } } as Partial<ChatMessage>);
  const root = renderSessionsRow(done, sessions);
  act(() => root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-sessions-run-fold").props.onClick());
  assert.equal(rowsOf(root).length, 50);
  const earlier = root.find((node) => typeof node.type === "string" && node.props?.["data-testid"] === "chat-sessions-activity-earlier");
  assert.equal(earlier.type, "button");
  assert.equal(textOf(earlier), "20 earlier steps");
  act(() => earlier.props.onClick());
  assert.equal(rowsOf(root).length, 70, "all of them once opened");
  assert.equal(root.findAll((node) => typeof node.type === "string" && node.props?.["data-testid"] === "chat-sessions-activity-earlier").length, 0);
});

test("the newest-steps cut keeps a group's newest steps and drops the words before them", () => {
  const events = manySteps(5);
  const blocks = [
    { kind: "activity-group", events: events.slice(0, 3) },
    { kind: "text", text: "between" },
    { kind: "activity-group", events: events.slice(3) }
  ];
  const cut = newestActivityBlocks(blocks, 3);
  assert.equal(cut.hidden, 2);
  assert.deepEqual(cut.blocks.map((block) => block.kind === "text" ? "text" : block.events!.map((event) => event.id).join(",")), ["s3", "text", "s4,s5"]);
});

test("folded steps are cut by the lines they are drawn as: a fold is one, and what it counts stays whole", () => {
  const [a, b, c, d, e] = manySteps(5) as [ChatAgentActivityEvent, ChatAgentActivityEvent, ChatAgentActivityEvent, ChatAgentActivityEvent, ChatAgentActivityEvent];
  const edit = activity("edit", "tool", "Update(/tmp/a.md)", 0);
  const blocks = [
    { kind: "activity-group", events: [a, b, edit, c] },
    { kind: "text", text: "between" },
    { kind: "activity-group", events: [d, e] }
  ];
  const shown = (max: number) => {
    const cut = newestActivityBlocks(blocks, max, true);
    return [cut.hidden, ...cut.blocks.map((block) => block.kind === "text" ? "text" : block.events!.map((event) => event.id).join(","))];
  };
  assert.deepEqual(shown(4), [0, "s1,s2,edit,s3", "text", "s4,s5"], "four lines");
  assert.deepEqual(shown(3), [2, "edit,s3", "text", "s4,s5"]);
  assert.deepEqual(shown(1), [4, "text", "s4,s5"], "the words after the last step left out stay");

  const sessions = sessionsOf(sessionsConversation());
  const long = Array.from({ length: 120 }, (_, index) => index % 2 ? activity(`c${index}`, "command", "Running command", 0, `step ${index}`) : activity(`e${index}`, "tool", `Update(/tmp/${index}.md)`, 0));
  const running = chatMessage("main-claude-long", "participant", 12, { participantId: MAIN.id, status: "pending", content: "", metadata: { runId: "run-claude-long" } });
  const root = renderSessionsRow(running, sessions, { participants: [{ ...MAIN, kind: "claude-code" }],
    liveProgress: { participantLabel: "main", state: "running" as const, partialContent: "", activityEvents: long } } as Partial<Parameters<typeof ChatMessageItem>[0]>);
  pressLiveLine(root);
  const earlier = root.find((node) => typeof node.type === "string" && node.props?.["data-testid"] === "chat-sessions-activity-earlier");
  assert.equal(textOf(earlier), "70 earlier steps", "a long turn still draws its newest 50 lines");
});

test("a message sent now that still waits, behind the next reply, can be sent now again", () => {
  const sent: string[] = [];
  const actions = (behindRunId: string) => <ChatWaitingMessageActions runId="run-queued" behindRunId={behindRunId} onTakeBack={noop} onSendNow={(runId) => { sent.push(runId); }} />;
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(actions("run-1")); });
  const button = (testId: string) => renderer!.root.find((node) => node.type === "button" && node.props["data-testid"] === testId);
  const press = (testId: string) => act(() => button(testId).props.onClick({ defaultPrevented: false, preventDefault: noop, stopPropagation: noop }));
  press("chat-waiting-send-now");
  assert.equal(button("chat-waiting-send-now").props.disabled, true);
  assert.equal(button("chat-waiting-take-back").props.disabled, true);
  act(() => renderer!.update(actions("run-2")));
  assert.equal(button("chat-waiting-send-now").props.disabled, false);
  press("chat-waiting-send-now");
  assert.deepEqual(sent, ["run-1", "run-2"]);
});

test("a finished sessions reply never duplicates its text when display normalization or non-trailing transcript differs", () => {
  const sessions = sessionsOf(sessionsConversation());
  const raw = "Progress.\n\n\n\nFinal unique body.";
  const normalized = chatMessage("main-quad", "participant", 14, {
    participantId: MAIN.id, content: raw, metadata: {
      workedMs: 5_000, processingTranscript: { content: raw, capturedAt: new Date().toISOString(), originalLength: raw.length },
      activityEvents: [activity("q1", "command", "Running command", 9, "ls")]
    }
  } as Partial<ChatMessage>);
  assert.equal(textOf(renderSessionsRow(normalized, sessions)).split("Final unique body.").length - 1, 1);

  const nonTrailing = chatMessage("main-full", "participant", 15, {
    participantId: MAIN.id, content: "Final unique body.", metadata: {
      workedMs: 5_000, processingTranscript: { content: "Setup.\n\nFinal unique body.\n\nExtra.", capturedAt: new Date().toISOString(), originalLength: 34 },
      activityEvents: [activity("q2", "command", "Running command", 6, "ls")]
    }
  } as Partial<ChatMessage>);
  const fullRoot = renderSessionsRow(nonTrailing, sessions);
  const fullText = textOf(fullRoot);
  assert.equal(fullText.split("Final unique body.").length - 1, 1);
  assert.match(fullText, /Setup\./, "keeps text before non-trailing final");
  assert.match(fullText, /Extra\./, "keeps text after non-trailing final");
  assert.equal(fullRoot.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-sessions-run-fold").length, 1);

  const failed = chatMessage("main-failed", "participant", 16, {
    participantId: MAIN.id, status: "error", content: "@main stopped before it returned a response (API 529).", metadata: {
      workedMs: 5_000, processingTranscript: { content: "Checking config.\n\nThe bug is in parseArgs.", capturedAt: new Date().toISOString(), originalLength: 42 },
      activityEvents: [activity("q3", "command", "Running command", 17, "ls")]
    }
  } as Partial<ChatMessage>);
  const failedText = textOf(renderSessionsRow(failed, sessions));
  assert.match(failedText, /Checking config\./, "failed reply keeps streamed words before tool call");
  assert.match(failedText, /The bug is in parseArgs\./, "failed reply keeps streamed words after tool call");
});
