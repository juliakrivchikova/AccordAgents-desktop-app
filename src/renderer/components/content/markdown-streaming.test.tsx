// A streamed reply is parsed whole on every chunk, but only the block still
// being written is drawn again (MarkdownBlockView): what shows at each chunk
// must be exactly what drawing that text afresh shows, through open code
// blocks, growing tables and lists, and corrections of earlier text.
import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { MarkdownText } from "./markdown-text";
import { StreamingMessageContent } from "../chat/chat-streaming";
import type { ChatActivityDisclosureState } from "../chat/use-chat-activity-disclosure";

const REPLY = [
  "# Plan",
  "",
  "I read the handler and **two** callers, see [the plan](#artifact:plan-1) and @codex.",
  "It returns a window of messages (see below).",
  "",
  "1. Open the chat.",
  "2. Read the `window`.",
  "",
  "| Step | Time |",
  "| --- | --- |",
  "| open | 40 ms |",
  "| read | 12 ms |",
  "",
  "```ts",
  "const value = read(file);",
  "if (value) return value.trim();",
  "```",
  "",
  "3. Check the result.",
  "- one",
  "- two",
  "",
  "Done: https://example.com/report."
].join("\n");

/** The text drawn afresh, its effects run as in the streamed one; as JSON,
 *  so handlers (new functions on every draw) are left out. */
const render = (content: string): string => {
  let fresh: ReactTestRenderer | undefined;
  act(() => { fresh = create(<MarkdownText content={content} />); });
  return JSON.stringify(fresh!.toJSON());
};

test("a reply drawn chunk by chunk shows at every chunk what drawing it afresh shows, corrections included", () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(<MarkdownText content="" />); });
  const show = (content: string) => {
    act(() => renderer!.update(<MarkdownText content={content} />));
    assert.equal(JSON.stringify(renderer!.toJSON()), render(content), JSON.stringify(content));
  };
  for (let length = 1; length <= REPLY.length; length += 7) show(REPLY.slice(0, length));
  show(REPLY);
  // Earlier text corrected: a word of the first paragraph, a table cell, the code.
  show(REPLY.replace("two", "three"));
  show(REPLY.replace("40 ms", "41 ms").replace("value.trim()", "value"));
  // A block turned into another (the table's separator gone), and the text cut short.
  show(REPLY.replace("| --- | --- |\n", ""));
  show(REPLY.slice(0, 40));
});

test("the blocks a streaming reply has finished are not drawn again while it writes the next one", () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(<MarkdownText content={"First paragraph.\n\nSecond"} />); });
  const paragraphs = () => renderer!.root.findAllByType("p").map((paragraph) => paragraph.props);
  const [first, second] = paragraphs();
  act(() => renderer!.update(<MarkdownText content={"First paragraph.\n\nSecond one"} />));
  // Compared as identities: a failed comparison of props would print whole fibers.
  assert.ok(paragraphs()[0] === first, "the finished paragraph is kept as it was drawn");
  assert.ok(paragraphs()[1] !== second, "the paragraph being written is drawn again");
  act(() => renderer!.update(<MarkdownText content={"First paragraph, corrected.\n\nSecond one"} />));
  assert.ok(paragraphs()[0] !== first, "a corrected paragraph is drawn again");
});

const DISCLOSURE: ChatActivityDisclosureState = {
  expandedProcessingTranscriptMessageIds: new Set(),
  expandedActivityIds: new Set(),
  fullyExpandedDetailIds: new Set(),
  revealedDetailIds: new Set(),
  toggleProcessingTranscript: () => undefined,
  toggleActivity: () => undefined,
  toggleDetailLength: () => undefined,
  toggleDetailReveal: () => undefined
};

test("the classic view does not draw a reply's completed paragraphs again on every token of the next one", () => {
  const tree = (content: string) => <StreamingMessageContent activityDisclosure={DISCLOSURE} content={content} stepShown />;
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(tree("First paragraph.\n\nSecond")); });
  const completed = (): ReactTestInstance => renderer!.root.find((node) => node.props.className === "chat-inline-transcript");
  const before = completed().props;
  act(() => renderer!.update(tree("First paragraph.\n\nSecond one")));
  assert.ok(completed().props === before, "the completed paragraphs are not drawn again");
  assert.match(JSON.stringify(renderer!.toJSON()), /Second one/);
});
