import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";

import { fileCommentPlace } from "../../../shared/chatComments";
import { refusal } from "../../../shared/lockedChange";
import type { ChatComment, CommentedLine } from "../../../shared/types";
import "../files/code-editor.test-helpers";
import CodeEditor from "../files/code-editor";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { draftedComment } from "./use-comment-drafts";
import { useFileComments } from "./use-file-comments";
import { WaitingRows } from "./waiting-rows";
import { waitingRows } from "./waiting-rows-model";

const FILE = { path: "/p/a.txt", displayPath: "a.txt" };
const members = [{ id: "main", handle: "main", name: "Main session", roleConfigId: "main-session", provider: { kind: "claude-code" } }, { id: "ann", handle: "ann", name: "Export", provider: { kind: "codex-cli" } }] as ChatCommentsView["members"];
const comment = (id: string, lines: CommentedLine[], text = id, to = "main"): ChatComment => ({ id, to, text, createdAt: `2026-12-30T20:00:0${id.length}.000Z`, place: fileCommentPlace(FILE, lines) });

let chats = 0;

/** The file beside the chat's batch, as the app has them. */
async function mount(waiting: ChatComment[], editor: { text: string; original?: string; changes?: "inline" | "gutter" }) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: [string, unknown][] = [];
  const conversationId = `chat-${chats += 1}`;
  let batch = waiting;
  Object.assign(window, { consensus: { chatComments: async () => ({ to: "ann" }) } });
  const File = (): JSX.Element => {
    const comments = useFileComments(FILE);
    return <CodeEditor {...editor} filename="a.txt" readOnly={false} onChange={() => undefined} comments={comments} />;
  };
  const render = () => act(async () => {
    const view: ChatCommentsView = {
      conversationId, members, waiting: batch, sent: [], recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (item) => { calls.push(["save", item]); batch = [...batch.filter(({ id }) => id !== item.id), item]; },
      remove: async (id) => { calls.push(["remove", id]); batch = batch.filter((item) => item.id !== id); },
      send: async (item) => { calls.push(["send", item?.id ?? "all"]); }
    };
    root.render(<ChatCommentsContext.Provider value={view}><File /><WaitingRows rows={waitingRows([], batch, [], undefined)} arrives={false} onSent={() => calls.push(["sent", ""])} /></ChatCommentsContext.Provider>);
  });
  await render();
  const view = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement)!;
  const press = (within: Element, label: string) => act(async () => {
    const button = [...within.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === label);
    assert.ok(button, label);
    button.click();
  });
  const write = (field: HTMLTextAreaElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  /** The text of the line or removed line a card or box stands under. */
  const above = (text: string): string | undefined => [...host.querySelectorAll<HTMLElement>(".cm-content .comment-slot")]
    .find((slot) => (slot.querySelector("textarea")?.value ?? slot.textContent ?? "").includes(text))?.previousElementSibling?.textContent ?? undefined;
  return { host, view, calls, render, press, write, above, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("a comment stands under its lines and moves with them as the file is typed in", async () => {
  const h = await mount([comment("x", [{ new: 2, text: "two" }])], { text: "one\ntwo\nthree\n" });
  assert.equal(h.above("x"), "two");
  await act(async () => h.view.dispatch({ changes: { from: 0, insert: "zero\n" }, userEvent: "input.type" }));
  assert.equal(h.above("x"), "two");
  await h.unmount();
});

test("on a change, a comment on a removed line stands under it, one on an unchanged line under that", async () => {
  const h = await mount([comment("gone", [{ kind: "removed", old: 2, text: "old" }]), comment("same", [{ old: 3, new: 3, text: "three" }])],
    { text: "one\nnew\nthree\n", original: "one\nold\nthree\n", changes: "inline" });
  assert.equal(h.above("gone"), "old");
  assert.equal(h.above("same"), "three");
  await h.unmount();
});

test("a waiting comment is edited in its place in the focused field, and what is typed goes with Send all", async () => {
  const h = await mount([comment("x", [{ new: 2, text: "two" }], "Why?", "ann")], { text: "one\ntwo\n" });
  await h.press(h.host.querySelector(".comment-card")!, "Edit");
  const field = h.host.querySelector<HTMLTextAreaElement>(".comment-slot textarea")!;
  assert.equal(document.activeElement, field);
  assert.equal(field.value, "Why?");
  await h.write(field, "Why two?");
  assert.equal(document.activeElement, field, "typing keeps the field");
  await h.press(h.host.querySelector(".comment-batch")!, "Send all");
  assert.deepEqual(h.calls.map(([name, value]) => [name, (value as ChatComment).text ?? value, (value as ChatComment).to]),
    [["save", "Why two?", "ann"], ["send", "all", undefined], ["sent", "", undefined]]);
  assert.equal(h.host.querySelector(".comment-slot textarea"), null);
  await h.unmount();
});

test("the batch names each member once over its comments", async () => {
  const h = await mount([comment("a", [{ new: 1, text: "one" }]), comment("bb", [{ new: 2, text: "two" }], "bb", "ann"), comment("ccc", [{ new: 2, text: "two" }])], { text: "one\ntwo\n" });
  await h.press(h.host.querySelector(".comment-batch")!, "Show the comments");
  const list = h.host.querySelector(".comment-batch-list")!;
  assert.deepEqual([...list.querySelectorAll("h4, .comment-batch-item")].map((item) => item.textContent?.trim()),
    ["Main session", "a.txt, line 1a", "a.txt, line 2ccc", "Export", "a.txt, line 2bb"]);
  await h.press(list, "Delete");
  assert.deepEqual(h.calls, [["remove", "a"]]);
  await h.unmount();
});

test("of an answer to a change of locked text only what is wrong with it is edited in the batch, and may be taken out", async () => {
  const place = { kind: "decision", artifactId: "a", name: "Plan", version: 1, question: "Change locked text?", wording: "Two" } as const;
  const kept = { id: "kept", to: "main", createdAt: "", ...refusal({ ...place, decisionId: "lock 1" }, "Too long") };
  const allowed: ChatComment = { id: "allowed", to: "main", createdAt: "", text: "Allow this change", place: { ...place, decisionId: "lock 2", option: { label: "Allow this change" } } };
  const h = await mount([kept, allowed], { text: "one\n" });
  await h.press(h.host, "Show the comments");
  const [first, second] = h.host.querySelectorAll("[data-testid=comment-batch-item]");
  assert.match(first!.textContent!, /Keep as it is:\s+Too long/);
  assert.ok(!second!.querySelector("[aria-label=Edit]"), "nothing of it was written");
  await h.press(first!, "Edit");
  const field = h.host.querySelector<HTMLTextAreaElement>("[data-testid=comment-box] textarea")!;
  assert.deepEqual([field.value, field.placeholder], ["Too long", "What's wrong? (optional)"]);
  await h.write(field, "");
  await h.press(h.host, "Save");
  assert.deepEqual(h.calls.map(([call, item]) => [call, (item as ChatComment).text]), [["save", "Keep as it is"]]);
  await h.unmount();
});

test("an answer opened for editing in the app of before goes out as it reads: the change let through stays so", () => {
  const draft = { id: "d", createdAt: "", place: { kind: "decision", artifactId: "a", name: "Plan", version: 1, decisionId: "lock 1", question: "Change locked text?", wording: "Two", option: { label: "Allow this change" } } } as const;
  const sent = (text: string, label = "Allow this change") => draftedComment({ ...draft, text, place: { ...draft.place, option: { label } } }, "main");
  assert.deepEqual([sent("Allow this change"), sent("Keep as it is", "Keep as it is"), sent("Allow it, but shorter")].map(({ text, place }) => [text, place.kind === "decision" && place.option?.label]),
    [["Allow this change", "Allow this change"], ["Keep as it is", "Keep as it is"], ["Keep as it is:\n\nAllow it, but shorter", "Keep as it is"]]);
});
