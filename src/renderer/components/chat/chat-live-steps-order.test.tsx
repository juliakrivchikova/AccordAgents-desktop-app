// A running reply in the order it was made, as Claude Code shows it (the
// User, 2026-11-28): each run of steps folded into "N steps ›" above the words
// that followed it, the live line at the bottom under the latest words, the
// notices and the posts where they came. In 1.11.12-beta.5 the live line was
// stuck at the top, above words written before its step.
import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatAgentActivityEvent, ChatInterimPost, ChatMessage } from "../../../shared/types";
import { ChatMessageItem } from "./chat-message-item";
import { ChatSessionsPresentationContext } from "./chat-member-mark";
import { ChatSessionsTimelineRow } from "./chat-sessions-timeline-row";
import { MAIN, chatMessage, sessionsConversation } from "./chat-sessions-fixtures.test";
import { activity, itemProps, noop, sessionsOf, textOf } from "./chat-sessions-activity-fixtures.test";

/** What a running reply shows, top to bottom: its folds, words, live line,
 *  notices and posts (not what an opened fold lists). */
function orderOf(root: ReactTestInstance): string[] {
  const found: string[] = [];
  const walk = (node: ReactTestInstance | string): void => {
    if (typeof node === "string") return;
    const testId = typeof node.type === "string" ? node.props["data-testid"] : undefined;
    const className = typeof node.type === "string" && typeof node.props.className === "string" ? node.props.className.split(/\s+/) : [];
    if (testId === "chat-steps-fold") return void found.push(`fold:${textOf(node)}${node.props["aria-expanded"] ? " open" : ""}`);
    if (testId === "chat-live-step") return void found.push(`live:${textOf(node)}${node.props["aria-expanded"] ? " open" : ""}`);
    if (testId === "chat-live-steps-rows") return;
    if (testId === "chat-sessions-activity-row" || className.includes("chat-inline-activity-event")) return void found.push(`notice:${textOf(node)}`);
    if (className.includes("chat-interim-post")) return void found.push(`post:${textOf(node)}`);
    if (className.includes("chat-sessions-activity-words") || className.includes("markdown-text") || className.includes("streaming-message-text")) {
      return void found.push(`text:${textOf(node).trim()}`);
    }
    node.children.forEach(walk);
  };
  walk(root);
  return found;
}

const running = (id: string, posts?: ChatInterimPost[]): ChatMessage => chatMessage(id, "participant", 12, {
  participantId: MAIN.id, status: "pending", content: "", metadata: { runId: `run-${id}`, ...(posts ? { interimPosts: posts } : {}) }
});
const progress = (content: string, events: ChatAgentActivityEvent[]) =>
  ({ liveProgress: { participantLabel: "main", state: "running" as const, partialContent: content, activityEvents: events }, onStopRun: noop } as Partial<Parameters<typeof ChatMessageItem>[0]>);

// Made once, outside any act(): a renderer made inside one draws nothing yet.
const sessions = sessionsOf(sessionsConversation());

function sessionsTree(message: ChatMessage, content: string, events: ChatAgentActivityEvent[]): JSX.Element {
  return (
    <TooltipProvider>
      <ChatSessionsPresentationContext.Provider value>
        <ChatSessionsTimelineRow itemProps={itemProps(message, progress(content, events))} context={{ sessions, onOpenMember: noop, onOpenTask: noop }} />
      </ChatSessionsPresentationContext.Provider>
    </TooltipProvider>
  );
}

function classicTree(message: ChatMessage, content: string, events: ChatAgentActivityEvent[]): JSX.Element {
  return <TooltipProvider><ChatMessageItem {...itemProps(message, progress(content, events))} /></TooltipProvider>;
}

// Step, words, step, words, step.
const FIRST = "I ran the tests.";
const SECOND = "\n\nThe file is fine.";
const turn = (): ChatAgentActivityEvent[] => [
  activity("s1", "command", "Running command", 0, "npm test"),
  activity("s2", "tool", "Reading file", FIRST.length, "src/a.ts"),
  activity("s3", "command", "Running command", FIRST.length + SECOND.length, "npm run build")
];

for (const [view, tree] of [["sessions", sessionsTree], ["classic", classicTree]] as const) {
  test(`${view} view: a running reply's steps and words in the order they came, the live line at the bottom under the latest words`, () => {
    let renderer: ReactTestRenderer | undefined;
    const message = running(`order-${view}`);
    act(() => { renderer = create(tree(message, FIRST + SECOND, turn())); });
    const root = renderer!.root;
    assert.deepEqual(orderOf(root), ["fold:1 step", `text:${FIRST}`, "fold:1 step", "text:The file is fine.", "live:npm run build"],
      "each run folded above the words that followed it; the step in progress last");

    // Pressed, the live line opens to its run; once words follow it, the run
    // is "1 step ›" above them, still open.
    act(() => root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-live-step").props.onClick());
    const more = FIRST + SECOND + "\n\nThe build passed.";
    act(() => renderer!.update(tree(message, more, turn())));
    assert.deepEqual(orderOf(root), ["fold:1 step", `text:${FIRST}`, "fold:1 step", "text:The file is fine.", "fold:1 step open", "text:The build passed."],
      "words written after the newest step: no live line; the run that was live keeps its place, still open");
    act(() => renderer!.unmount());
  });
}

// A member on a machine that has not taken its turn yet: the wait is its live
// line under "Working for", not an italic note under the reply (the User,
// 2026-12-22), and its first step takes that line's place.
for (const [view, tree] of [["sessions", sessionsTree], ["classic", classicTree]] as const) {
  test(`${view} view: a reply waiting for its machine says so as its live line, which its first step replaces`, () => {
    const waiting = chatMessage(`machine-${view}`, "participant", 12, { participantId: MAIN.id, status: "pending", content: "",
      metadata: { runId: `run-machine-${view}`, machinePending: { machineName: "Mac mini", at: new Date().toISOString(), reason: "updating to 1.2.3" } } });
    let renderer: ReactTestRenderer | undefined;
    act(() => { renderer = create(tree(waiting, "", [])); });
    assert.deepEqual(orderOf(renderer!.root), ["live:Waiting for Mac mini · updating to 1.2.3"]);
    act(() => renderer!.update(tree(waiting, "", [activity("s1", "command", "Running command", 0, "npm test")])));
    assert.deepEqual(orderOf(renderer!.root), ["live:npm test"]);
    act(() => renderer!.unmount());
  });
}

test("classic view: the step a CLI's progress names takes the wait's place too", () => {
  const waiting = chatMessage("machine-activity", "participant", 12, { participantId: MAIN.id, status: "pending", content: "",
    metadata: { runId: "run-machine-activity", machinePending: { machineName: "Mac mini", at: new Date().toISOString() } } });
  const props = { ...progress("", []), liveProgress: { participantLabel: "main", state: "running" as const, partialContent: "", activityEvents: [], activity: "Running npm test" } };
  const root = create(<TooltipProvider><ChatMessageItem {...itemProps(waiting, props as Partial<Parameters<typeof ChatMessageItem>[0]>)} /></TooltipProvider>).root;
  assert.deepEqual(orderOf(root), ["live:Running npm test"]);
});

test("a step made in the middle of a sentence is drawn after that sentence; words after it mean the member is writing, so no live line", () => {
  const content = "I'll read the file and then check.";
  const root = create(sessionsTree(running("mid"), content, [activity("s1", "tool", "Reading file", 18, "src/a.ts")])).root;
  assert.deepEqual(orderOf(root), [`text:${content}`, "fold:1 step"]);
});

test("a running reply's notices about the run and its posts stay where they came, the live line in its own place among them", () => {
  const notice = activity("n2", "status", "@main has produced no provider output for 5 minutes.", 0);
  const steps = [activity("s1", "command", "Running command", 0, "npm test"), notice, activity("s3", "command", "Running command", 0, "npm run lint")];
  assert.deepEqual(orderOf(create(sessionsTree(running("notice"), "", steps)).root),
    ["fold:1 step", `notice:${notice.label}`, "live:npm run lint"], "a notice ends a run; the newest run is live");

  const post = (afterActivitySequence: number): ChatInterimPost => ({ id: `p${afterActivitySequence}`, content: "Tests started.", createdAt: new Date().toISOString(), afterContentLength: 8, afterActivitySequence });
  const before = [activity("s1", "command", "Running command", 8, "npm test"), activity("s2", "command", "Running command", 8, "npm run lint")];
  assert.deepEqual(orderOf(create(sessionsTree(running("post-between", [post(1)]), "Looking.", before)).root),
    ["text:Looking.", "fold:1 step", "post:Tests started.", "live:npm run lint"], "a post between two steps: the step before it folds above it");
  assert.deepEqual(orderOf(create(sessionsTree(running("post-after", [post(2)]), "Looking.", before)).root),
    ["text:Looking.", "live:npm run lint", "post:Tests started."], "a post made after the step in progress comes below the live line");
});

test("classic view: a CLI that reports no steps, only the step it is at, has its live line at the bottom under its words", () => {
  const message = running("no-events");
  const props = { ...progress("I'll run the tests.", []), liveProgress: { participantLabel: "main", state: "running" as const, partialContent: "I'll run the tests.", activityEvents: [], activity: "Running npm test" } };
  const root = create(<TooltipProvider><ChatMessageItem {...itemProps(message, props as Partial<Parameters<typeof ChatMessageItem>[0]>)} /></TooltipProvider>).root;
  assert.deepEqual(orderOf(root), ["text:I'll run the tests.", "live:Running npm test"]);
});
