import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactSummary, ChatMessage, ChatParticipant, Conversation } from "../../../shared/types";
import { parseAccordLaunchCard } from "../../../shared/accordLaunchCard";
import { ACCORD_CLOSED_SOURCE, accordLineOutcome, accordOfMessages, accordProgressFromNotes } from "../../../shared/accordProgress";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { ChatAccordDockSlot } from "./chat-accord-dock";
import { AccordLinesContext, ChatAccordClosedLine } from "./chat-accord-closed-line";
import { accordDockClosing, resetAccordDockStoreForTests, setAccordDockClosing } from "./accord-dock-store";
import { useDockedAccord } from "./use-accord-progress";
import { chatTopLevelMessages } from "./chat-thread-data";
import { NOW, launch, textOf } from "./chat-accord-launch-card.test-helpers";

const NO_DOCUMENTS: ArtifactSummary[] = [];

/** A page's storage and window for one test, put back after it. */
function stubPage(t: test.TestContext, window?: Record<string, unknown>): Map<string, string> {
  const stored = new Map<string, string>();
  const before = { storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"), window: Object.getOwnPropertyDescriptor(globalThis, "window") };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } }
  });
  if (window) Object.defineProperty(globalThis, "window", { configurable: true, value: { setTimeout, clearTimeout, ...window } });
  resetAccordDockStoreForTests();
  t.after(() => {
    for (const [name, descriptor] of [["localStorage", before.storage], ["window", before.window]] as const) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
    resetAccordDockStoreForTests();
  });
  return stored;
}

test("the newest Accord with a document is pinned above the composer: stages, note and Open; its notes leave the timeline", async (t) => {
  const participants = [
    { id: "p-taylor", handle: "taylor", kind: "claude-code" },
    { id: "p-drew", handle: "drew", kind: "codex-cli" }
  ] as ChatParticipant[];
  const ref = "[Ship or wait](#artifact:art-1)";
  const note = (id: string, content: string, accordLaunchMessageId?: string) => ({
    id, role: "system", content, createdAt: NOW, status: "done",
    metadata: { appMessageSource: "app_artifact_note", artifactEventId: `e-${id}`, ...(accordLaunchMessageId ? { accordLaunchMessageId } : {}) }
  }) as unknown as ChatMessage;
  const launchMessage = { id: "launch-1", role: "user", content: launch("Ship or wait?", "drew"), createdAt: NOW, status: "done", metadata: { threadId: "launch-1" } } as unknown as ChatMessage;
  const conversation = {
    id: "chat-1", kind: "chat", title: "Chat", createdAt: NOW, updatedAt: NOW, findings: [], metadata: {},
    messages: [
      launchMessage,
      note("n1", `@taylor created draft collection ${ref} · Drafts 0/2`, "launch-1"),
      note("n2", `@taylor submitted a draft to ${ref} · Submitted`, "launch-1"),
      note("n3", `@drew submitted a draft to ${ref} · Submitted`, "launch-1"),
      note("n4", `@taylor published ${ref} · v1 — Wait for the fix, then ship on Monday.`, "launch-1"),
      note("n5", `@taylor signed ${ref} v1 (1/2 signed)`, "launch-1"),
      note("old", "@taylor created artifact [Other](#artifact:art-2) · v1")
    ]
  } as unknown as Conversation;

  // Folded: every note of an Accord's document; one filed under no Accord stays a card.
  assert.deepEqual(chatTopLevelMessages(conversation).map((message) => message.id), ["launch-1", "old"]);
  assert.deepEqual(chatTopLevelMessages({ ...conversation, messages: conversation.messages.slice(1) }).map((message) => message.id),
    ["old"], "also when its launch is not loaded");

  const card = parseAccordLaunchCard(launchMessage.content)!;
  const progress = accordProgressFromNotes("launch-1", card, conversation.messages.map((message) => ({
    content: message.content, accordLaunchMessageId: message.metadata?.accordLaunchMessageId
  })))!;
  // The test runs without a page: a storage of its own for the dock's choices,
  // and the app's bridge for the cross.
  const closes: unknown[] = [];
  let failClose = true;
  stubPage(t, { consensus: { closeAccordCard: async (request: unknown) => {
    closes.push(request);
    if (failClose) throw new Error("not written");
  } } });
  const opened: string[] = [];
  let renderer: ReturnType<typeof create> | undefined;
  const render = () => create(
    <TooltipProvider>
      <ArtifactsContext.Provider value={{ byId: new Map(), openArtifact: (id) => opened.push(id) }}>
        <ChatAccordDockSlot docked={{ launchId: "launch-1", card, progress }} conversationId="chat-1" participants={participants} />
      </ArtifactsContext.Provider>
    </TooltipProvider>
  );
  act(() => { renderer = render(); });
  const root = () => renderer!.root;
  const byClass = (className: string) => root().findAll((node) => typeof node.props?.className === "string" && node.props.className.split(" ").includes(className));
  assert.equal(textOf(byClass("chat-accord-dock-title")[0]!), "Ship or wait");
  assert.match(textOf(byClass("chat-accord-dock-meta")[0]!), /^Accord · led by @taylor · with @drew$/);
  assert.equal(textOf(byClass("status-pill")[0]!), "v1 · 1/2 signed");
  assert.deepEqual(byClass("chat-accord-progress-label").map(textOf), ["Drafts", "v1 published", "Signatures", "Accord reached"]);
  assert.deepEqual(byClass("chat-accord-progress-stage").map((node) => node.props.className.split(" ")[1]), ["is-done", "is-done", "is-active", "is-todo"]);
  assert.equal(textOf(byClass("chat-accord-progress-note-head")[0]!), "v1 · note by @taylor");
  assert.equal(textOf(byClass("chat-accord-progress-note-body")[0]!), "Wait for the fix, then ship on Monday.");
  const open = root().find((node) => node.type === "button" && node.props?.className === "chat-accord-progress-open");
  act(() => { open.props.onClick(); });
  assert.deepEqual(opened, ["art-1"]);

  // The head folds it into one line, and the choice is kept.
  const toggle = root().find((node) => node.type === "button" && node.props?.className === "chat-accord-dock-toggle");
  act(() => { toggle.props.onClick(); });
  assert.equal(byClass("chat-accord-progress-stage").length, 0);
  assert.equal(textOf(byClass("status-pill")[0]!), "v1 · 1/2 signed", "the folded line keeps the state");
  act(() => { renderer!.unmount(); renderer = render(); });
  assert.equal(byClass("chat-accord-progress-stage").length, 0, "still folded when shown again");

  // Its cross folds it into a line at the end of the chat, on every device
  // (the User, 2026-11-16): written through the app, gone from above the
  // composer at once.
  const close = () => root().find((node) => node.props?.label === "Close" && typeof node.props?.onClick === "function");
  await act(async () => { close().props.onClick(); });
  assert.equal(byClass("chat-accord-dock").length, 1, "not written: the card stays, for another try");
  failClose = false;
  await act(async () => { close().props.onClick(); });
  assert.equal(byClass("chat-accord-dock").length, 0);
  assert.deepEqual(closes.at(-1), { conversationId: "chat-1", launchMessageId: "launch-1", title: "Ship or wait" });
  assert.deepEqual(chatTopLevelMessages({ ...conversation, messages: [...conversation.messages] }).map((message) => message.id),
    ["launch-1", "old"], "closed: the notes stay out of the chat, in the document (the User, 2026-11-08)");
  act(() => { renderer!.unmount(); renderer = render(); });
  assert.equal(byClass("chat-accord-dock").length, 0, "still a line when shown again");
  act(() => {
    renderer!.unmount();
    renderer = create(
      <TooltipProvider>
        <ChatAccordDockSlot docked={{ launchId: "launch-2", card, progress }} conversationId="chat-1" participants={participants} />
      </TooltipProvider>
    );
  });
  assert.equal(byClass("chat-accord-dock").length, 1, "a new Accord opens again");
  assert.equal(byClass("chat-accord-progress-stage").length, 4, "unfolded");
});

test("a closed Accord is one line at the end of the chat: its title and where it stands; a click opens its card there and the cross folds it back", () => {
  const participants = [
    { id: "p-taylor", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code" },
    { id: "p-drew", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli" }
  ] as unknown as ChatParticipant[];
  const ref = "[Ship or wait](#artifact:art-1)";
  const note = (id: string, content: string) => ({
    id, role: "system", content, createdAt: NOW, status: "done",
    metadata: { appMessageSource: "app_artifact_note", accordLaunchMessageId: "launch-1", accordLaunch: { facilitator: "taylor", members: ["drew"] } }
  });
  const line = (id: string) => ({
    id, role: "system", content: "Accord folded: Ship or wait", createdAt: NOW, status: "done",
    metadata: { appMessageSource: ACCORD_CLOSED_SOURCE, accordClosed: { launchMessageId: "launch-1", title: "Ship or wait" } }
  });
  const messages = [
    note("n1", `@taylor created draft collection ${ref} · Drafts 0/2`),
    note("n2", `@taylor published ${ref} · v1 — Wait for the fix.`),
    note("n3", `@taylor signed ${ref} v1 (1/2 signed)`),
    { id: "reply", role: "participant", participantId: "p-drew", participantLabel: "@drew", content: "Signed.", createdAt: NOW, status: "done" },
    line("line-1"),
    // Closed on two devices at once: the first line is the one.
    line("line-2")
  ] as unknown as ChatMessage[];
  const conversation = { id: "chat-1", messages } as unknown as Conversation;
  assert.deepEqual(chatTopLevelMessages(conversation).map((message) => message.id), ["reply", "line-1"],
    "the line is on the timeline, once; the notes stay out");
  const accords = { accordOf: (launchId: string) => accordOfMessages(messages, launchId), participants };
  let renderer: ReturnType<typeof create> | undefined;
  const render = (message: ChatMessage, value = accords) => create(
    <TooltipProvider>
      <ArtifactsContext.Provider value={{ byId: new Map(), openArtifact: () => undefined }}>
        <AccordLinesContext.Provider value={value}>
          <ChatAccordClosedLine message={message} />
        </AccordLinesContext.Provider>
      </ArtifactsContext.Provider>
    </TooltipProvider>
  );
  act(() => { renderer = render(messages[4]!); });
  const root = () => renderer!.root;
  const byClass = (className: string) => root().findAll((node) => typeof node.props?.className === "string" && node.props.className.split(" ").includes(className));
  const row = () => root().find((node) => node.type === "button" && node.props?.className === "chat-card-row");
  assert.equal(textOf(byClass("chat-card-row-preview")[0]!), "Ship or wait");
  assert.equal(textOf(byClass("chat-card-row-outcome")[0]!), "v1 · 1/2 signed");
  assert.equal(row().props["aria-expanded"], false);
  assert.equal(byClass("chat-accord-progress-stage").length, 0, "folded: one line");
  act(() => { row().props.onClick(); });
  assert.equal(byClass("chat-card-row").length, 0);
  assert.equal(byClass("chat-accord-progress-stage").length, 4, "opened: the Accord's card, in the chat");
  assert.equal(textOf(byClass("chat-accord-progress-note-body")[0]!), "Wait for the fix.");
  const fold = root().find((node) => node.props?.label === "Fold" && typeof node.props?.onClick === "function");
  act(() => { fold.props.onClick(); });
  assert.equal(byClass("chat-accord-progress-stage").length, 0, "its cross folds it back into the line");
  act(() => { row().props.onClick(); });
  const head = root().find((node) => node.type === "button" && node.props?.className === "chat-accord-dock-toggle");
  act(() => { head.props.onClick(); });
  assert.equal(byClass("chat-card-row").length, 1, "and so does its head");
  // Reached: the line says so.
  const reached = [...messages.slice(0, 3), note("n4", `@drew signed ${ref} v1 (2/2 signed)`), messages[4]!] as unknown as ChatMessage[];
  act(() => { renderer!.unmount(); renderer = render(messages[4]!, { accordOf: (launchId: string) => accordOfMessages(reached, launchId), participants }); });
  assert.equal(textOf(byClass("chat-card-row-outcome")[0]!), "Accord reached · v1");
  // Its document's notes not loaded: the line names it and opens nothing.
  act(() => { renderer!.unmount(); renderer = render(messages[4]!, { accordOf: () => undefined, participants }); });
  assert.equal(textOf(byClass("chat-card-row-preview")[0]!), "Ship or wait");
  assert.equal(root().findAll((node) => node.type === "button").length, 0);
});

test("the pinned card follows the chat's record of its lines: one written on another device takes it, also once out of the loaded messages; a refused one gives it back", (t) => {
  stubPage(t);
  const ref = "[Ship or wait](#artifact:art-1)";
  const note = (id: string, content: string) => ({
    id, role: "system", content, createdAt: NOW, status: "done",
    metadata: { appMessageSource: "app_artifact_note", accordLaunchMessageId: "launch-1", accordLaunch: { facilitator: "taylor", members: ["drew"] } }
  }) as unknown as ChatMessage;
  const notes = [note("n1", `@taylor created draft collection ${ref} · Drafts 0/2`), note("n2", `@taylor published ${ref} · v1`),
    note("n3", `@taylor signed ${ref} v1 (1/2 signed)`)];
  const line = (id: string, extra: Record<string, unknown> = {}) => ({
    id, role: "system", content: "Accord folded: Ship or wait", createdAt: NOW, status: "done",
    metadata: { appMessageSource: ACCORD_CLOSED_SOURCE, accordClosed: { launchMessageId: "launch-1", title: "Ship or wait" }, ...extra }
  }) as unknown as ChatMessage;
  const participants = [{ id: "p-taylor", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code" }] as unknown as ChatParticipant[];
  let seen: ReturnType<typeof useDockedAccord> | undefined;
  function Harness(props: { messages: ChatMessage[]; closed?: string[]; documents?: ArtifactSummary[] }): JSX.Element {
    seen = useDockedAccord(props.messages, props.messages.filter((message) => message.role === "system").map((message) => message.id).join(","), participants, props.documents ?? NO_DOCUMENTS, props.closed);
    return <ChatAccordDockSlot docked={seen.docked} conversationId="chat-1" participants={participants} />;
  }
  let renderer: ReturnType<typeof create> | undefined;
  const show = (messages: ChatMessage[], closed?: string[], documents?: ArtifactSummary[]) => act(() => {
    const tree = <TooltipProvider><Harness messages={messages} closed={closed} documents={documents} /></TooltipProvider>;
    if (renderer) renderer.update(tree);
    else renderer = create(tree);
  });
  const pinned = () => renderer!.root.findAll((node) => node.props?.["data-testid"] === "chat-accord-dock").length;
  show(notes);
  assert.equal(pinned(), 1, "pinned");
  show([...notes, line("from-phone")]);
  assert.equal(pinned(), 0, "a line her phone wrote takes it from above the composer");
  assert.equal(seen?.accordLines.accordOf("launch-1")?.progress.signatures.given, 1);
  show([...notes, note("n4", `@drew signed ${ref} v1 (2/2 signed)`), line("from-phone")]);
  assert.equal(accordLineOutcome(seen!.accordLines.accordOf("launch-1")!.progress), "Accord reached · v1", "the line moves on with its document");
  // Paged out: the line is not loaded, the chat's record (worked out over
  // the whole chat) has it.
  show(notes, ["launch-1"]);
  assert.equal(pinned(), 0, "still a line once its line is out of the loaded messages");
  // Her server refused the only line, and the record lost it: pinned again.
  show([...notes, line("refused", { serverRejected: "This chat has no such Accord." })], []);
  assert.equal(pinned(), 1);
  assert.deepEqual(chatTopLevelMessages({ messages: [...notes, line("refused", { serverRejected: "x" })] } as unknown as Conversation).map((message) => message.id), [],
    "a refused line draws nothing");
  // Her cross here takes it at once; the record coming clears that.
  act(() => { setAccordDockClosing("launch-1", true); });
  assert.equal(pinned(), 0);
  show(notes, ["launch-1"]);
  assert.equal(accordDockClosing("launch-1"), false, "the chat's record has it now");
  // Its document's record knows what the loaded notes do not: the signature above them, a signer taken off.
  const document = (requiredSigners: string[]) => [{ accordRecord: { launchMessageId: "launch-1", artifactId: "art-1", name: "Ship or wait", owner: "taylor", createdAt: NOW,
    draftAuthors: ["taylor", "drew"], submitted: ["taylor", "drew"], version: { number: 1, author: "taylor" }, requiredSigners, signed: ["taylor", "drew"] } }] as unknown as ArtifactSummary[];
  const given = () => [seen!.listed.map(({ progress }) => progress.signatures.given), accordLineOutcome(seen!.accordLines.accordOf("launch-1")!.progress)];
  show([notes[2]!], ["launch-1"], document(["taylor", "drew", "gera"]));
  assert.deepEqual(given(), [[2], "v1 · 2/3 signed"]);
  show([notes[2]!], ["launch-1"], document(["taylor", "drew"]));
  assert.deepEqual(given(), [[2], "Accord reached · v1"]);
});
