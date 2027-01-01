import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";

import { fileCommentPlace } from "../../../shared/chatComments";
import type { ChatComment, CommentedLine } from "../../../shared/types";
import "../files/code-editor.test-helpers";
import CodeEditor from "../files/code-editor";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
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
