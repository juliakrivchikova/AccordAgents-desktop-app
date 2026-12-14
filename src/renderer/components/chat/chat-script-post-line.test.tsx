import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatMessageItem } from "./chat-message-item";
import { chatMessage } from "./chat-sessions-fixtures.test";
import { hasClass, itemProps, textOf } from "./chat-sessions-view.test-helpers";

// A scheduled task's post in the sessions view (the User, 2026-12-14): a long
// post read as the agent's own words, its quoted table drawn raw, and pushed
// the running reply off the screen.
const POST = chatMessage("post", "script", 5, {
  participantLabel: "PR watcher",
  content: ["@main PR watcher: Cobra PR 2015 has 2 new comments", "", "> ### Review", "> - fix the flaky test", "> - rename the helper", "", "Check them."].join("\n"),
  metadata: { scriptName: "PR watcher", threadId: "post" }
});

function renderPost(extra: Partial<Parameters<typeof ChatMessageItem>[0]> = {}): ReactTestInstance {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<TooltipProvider><ChatMessageItem {...itemProps(POST, { presentation: "sessions", ...extra })} /></TooltipProvider>);
  });
  return renderer!.root;
}

const byTestId = (root: ReactTestInstance, id: string): ReactTestInstance[] =>
  root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === id);

test("a scheduled task's post is one folded line: its first line, the task's name and time; opened in place, its quote is a quote", () => {
  const root = renderPost();
  const [post] = byTestId(root, "chat-script-post");
  assert.ok(post, "the post's line");
  assert.equal(textOf(post.find(hasClass("chat-card-row-preview"))), "PR watcher: Cobra PR 2015 has 2 new comments", "its first line, the main session's mention left out");
  assert.match(textOf(post.find(hasClass("chat-card-row-outcome"))), /^PR watcher · \S/);
  assert.doesNotMatch(textOf(post), /flaky test/, "folded: none of the rest of its text");
  const row = post.find(hasClass("chat-card-row"));
  act(() => { row.props.onClick(); });
  const quote = post.find((node) => node.type === "blockquote");
  assert.ok(hasClass("markdown-quote")(quote));
  assert.deepEqual(quote.findAllByType("li").map(textOf), ["fix the flaky test", "rename the helper"]);
  assert.match(textOf(post), /Check them\./, "the whole text");
  assert.doesNotMatch(textOf(post), /> /, "no raw quote marks");
  act(() => { row.props.onClick(); });
  assert.equal(post.findAll((node) => node.type === "blockquote").length, 0, "folded again");
});

test("a post its member has not taken yet can be sent now or taken back from its line", () => {
  const sent: string[] = [];
  const root = renderPost({
    waiting: [{ runId: "run-waiting", behindRunId: "run-main" }],
    onStopRun: (runId) => sent.push(`stop:${runId}`),
    onSendNow: (runId, waitingRunId) => sent.push(`now:${runId}:${waitingRunId}`)
  });
  const [post] = byTestId(root, "chat-script-post");
  assert.ok(post);
  act(() => { byTestId(post, "chat-waiting-send-now")[0]!.props.onClick(); });
  assert.deepEqual(sent, ["now:run-main:run-waiting"]);
  assert.equal(byTestId(post, "chat-waiting-take-back").length, 1);
});

test("in the classic view the post is still a message", () => {
  const root = renderPost({ presentation: undefined });
  assert.equal(byTestId(root, "chat-script-post").length, 0);
});
