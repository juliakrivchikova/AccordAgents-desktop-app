import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";

import { batchKey, fileCommentPlace } from "../../../shared/chatComments";
import { refusal } from "../../../shared/lockedChange";
import type { ChatComment, CommentedLine } from "../../../shared/types";
import "../files/code-editor.test-helpers";
import CodeEditor from "../files/code-editor";
import { ArtifactsContext, type ArtifactsContextValue } from "../artifacts/artifacts-context";
import { MessageLinkContext } from "../content/markdown-links";
import { FileChangesPanelContext } from "../files/file-panel-context";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { goToPlace, useDrawnPlace } from "./drawn-places";
import { draftedComment, keepEdits } from "./use-comment-drafts";
import { useFileComments } from "./use-file-comments";
import { PaperSendBar } from "./paper-send-bar";
import { WaitingRows } from "./waiting-rows";
import { waitingRows } from "./waiting-rows-model";

const FILE = { path: "/p/a.txt", displayPath: "a.txt" };
const members = [{ id: "main", handle: "main", name: "Main session", roleConfigId: "main-session", provider: { kind: "claude-code" } }, { id: "ann", handle: "ann", name: "Export", provider: { kind: "codex-cli" } }] as ChatCommentsView["members"];
const comment = (id: string, lines: CommentedLine[], text = id, to = "main"): ChatComment => ({ id, to, text, createdAt: `2026-12-30T20:00:0${id.length}.000Z`, place: fileCommentPlace(FILE, lines) });

let chats = 0;

/** The file beside the chat's batch, as the app has them. `beside`: the paper open in the panel. */
async function mount(waiting: ChatComment[], editor: { beside?: string; text: string; original?: string; changes?: "inline" | "gutter"; filename?: string }) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: [string, unknown][] = [];
  const conversationId = `chat-${chats += 1}`;
  let batch = waiting;
  const sending: string[] = [];
  Object.assign(window, { consensus: { chatComments: async () => ({ to: "ann" }) } });
  const papers: ArtifactsContextValue = { byId: new Map([["plan", {}]]) as unknown as ArtifactsContextValue["byId"], openArtifact: (id, focus) => calls.push(["paper", [id, focus]]) };
  const File = (): JSX.Element => {
    const comments = useFileComments(FILE);
    return <CodeEditor filename="a.txt" {...editor} readOnly={false} onChange={() => undefined} comments={comments} />;
  };
  const render = () => act(async () => {
    const view: ChatCommentsView = {
      conversationId, members, waiting: batch, sent: [], sending: [...sending], signs: () => [], keepsAnswers: () => false, recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (item) => { calls.push(["save", item]); batch = [...batch.filter(({ id }) => id !== item.id), item]; },
      remove: async (id) => { calls.push(["remove", id]); batch = batch.filter((item) => item.id !== id); },
      send: async ({ comment, batch: key }) => { if (!comment) await keepEdits(conversationId, batch.filter(({ place }) => batchKey(place) === key), view.save); calls.push(["send", comment?.id ?? key]); return true; }
    };
    root.render(
      <ChatCommentsContext.Provider value={view}><ArtifactsContext.Provider value={papers}>
        <MessageLinkContext.Provider value={(id) => { calls.push(["message", id]); return true; }}>
          <FileChangesPanelContext.Provider value={{ openCommented: (place) => calls.push(["file", place.path]) }}>
            <File /><WaitingRows rows={waitingRows([], batch, [], undefined)} arrives={false} onSent={() => calls.push(["sent", ""])} />
            {editor.beside && <PaperSendBar artifactId={editor.beside} summary={undefined} />}
          </FileChangesPanelContext.Provider>
        </MessageLinkContext.Provider>
      </ArtifactsContext.Provider></ChatCommentsContext.Provider>
    );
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
  return { host, view, calls, sending, render, press, write, above, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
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

test("a comment on a removed line stays under it once the file's language has loaded", async () => {
  const h = await mount([comment("gone", [{ kind: "removed", old: 2, text: "const old = 1;" }])],
    { text: "one();\nconst now = 1;\n", original: "one();\nconst old = 1;\n", changes: "inline", filename: "a.ts" });
  await act(async () => { for (let i = 0; i < 100 && !h.host.querySelector(".cm-deletedLine .code-tok-keyword"); i += 1) await new Promise((done) => setTimeout(done, 20)); });
  assert.ok(h.host.querySelector(".cm-deletedLine .code-tok-keyword"), "the removed line has its language's colors");
  assert.equal(h.above("gone"), "const old = 1;");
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
    [["save", "Why two?", "ann"], ["send", "files", undefined], ["sent", "", undefined]]);
  assert.equal(h.host.querySelector(".comment-slot textarea"), null);
  await h.unmount();
});

const on = (artifactId: string): ChatComment => ({ ...comment(artifactId, []), place: { kind: "artifact", artifactId, name: artifactId, version: 1, passage: { from: 0, to: 3, quote: "All", before: "", after: "" } } });

test("each line above the composer sends what is on it alone, and one of them at a time shows its list", async () => {
  const h = await mount([on("plan"), on("list"), comment("x", [{ new: 1, text: "one" }])], { text: "one\n" });
  const lines = [...h.host.querySelectorAll(".comment-batch")];
  for (const line of lines) await h.press(line, "Send all");
  // A line that left brought the one above it under the pointer.
  await act(async () => lines[0]!.querySelector(".text-ui-link")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })));
  assert.deepEqual(h.calls.filter(([name]) => name === "send"), [["send", "plan"], ["send", "list"], ["send", "files"]]);
  const listed = (): (string | undefined)[] => [...h.host.querySelectorAll(".comment-batch")].map((line) => line.querySelector(".comment-batch-text")?.textContent ?? undefined);
  for (const line of lines.slice(0, 2)) await h.press(line, "Show the comments");
  assert.deepEqual([listed(), lines.map((line) => line.querySelector("[aria-expanded]")?.getAttribute("aria-expanded"))[1]], [[undefined, "list", undefined], "true"]);
  await h.unmount();
});

test("a paper's line and its bar in the panel are busy together, and an edit opened in one list leaves the keys there", async () => {
  const h = await mount([on("plan")], { text: "one\n", beside: "plan" });
  const [line, bar] = [".comment-batch", ".paper-send"].map((place) => h.host.querySelector(place)!);
  for (const list of [line!, bar!]) await h.press(list, "Show the comments");
  for (const [list, closes] of [[line!, line!], [bar!, line!], [line!, bar!], [bar!, bar!]] as const) {
    await h.press(list, "Edit");
    assert.equal(h.host.querySelectorAll(".comment-batch-list textarea").length, 2, "what she writes is drawn in both");
    assert.ok(list.contains(document.activeElement));
    await h.press(closes, "Cancel");
  }
  h.sending.push("plan");
  await h.render();
  assert.deepEqual([line!.querySelector<HTMLButtonElement>(".text-ui-link")!.disabled, bar!.querySelector<HTMLButtonElement>(".ml-auto")!.disabled], [true, true]);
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

test("a press on a row of the batch goes to what the comment is about", async () => {
  const passage = { from: 0, to: 3, quote: "All", before: "", after: "" };
  const other = (id: string, place: ChatComment["place"]): ChatComment => ({ ...comment(id, []), place });
  const shown: Element[] = [];
  const { scrollIntoView } = Element.prototype;
  Element.prototype.scrollIntoView = function show() { shown.push(this); };
  const long = Array.from({ length: 400 }, (_, index) => `line ${index + 1}`);
  const h = await mount([
    comment("here", [{ new: 300, text: "line 300" }]),
    other("elsewhere", { ...fileCommentPlace({ path: "/p/b.txt", displayPath: "b.txt" }, [{ new: 1, text: "b" }]) }),
    other("reply", { kind: "reply", messageId: "r1", author: { id: "ann", handle: "ann" }, passage }),
    other("words", { kind: "artifact", artifactId: "plan", name: "Plan", version: 2, passage }),
    other("answer", { kind: "decision", artifactId: "plan", name: "Plan", version: 3, decisionId: "format", question: "Which?" })
  ], { text: long.join("\n") });
  try {
    for (const line of h.host.querySelectorAll(".comment-batch")) {
      await h.press(line, "Show the comments");
      for (const row of line.querySelectorAll<HTMLElement>(".comment-batch-go")) {
        await act(async () => {
          row.click();
          // The editor scrolls to lines it has not drawn first.
          await new Promise((done) => setTimeout(done, 100));
        });
      }
    }
    assert.deepEqual(h.calls, [["paper", ["plan", { at: "words", version: 2 }]], ["paper", ["plan", { at: "format" }]], ["file", "/p/b.txt"], ["message", "r1"]]);
    assert.deepEqual(shown.map((element) => [element.className.split(" ")[0], element.textContent?.startsWith("here")]), [["comment-card", true]], "the comment on the open file, far below what was drawn of it");
  } finally {
    Element.prototype.scrollIntoView = scrollIntoView;
    await h.unmount();
  }
});

test("a comment its editor cannot draw is scrolled to once, and the User may scroll on", async () => {
  let scrolls = 0;
  const Hidden = (): null => {
    useDrawnPlace("hidden", { find: () => undefined, reveal: () => { scrolls += 1; return true; } });
    return null;
  };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Hidden />));
  assert.equal(goToPlace("hidden"), true, "its file is on screen: nothing else is opened");
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(scrolls, 1);
  await act(async () => root.unmount());
});

test("of an answer to a change of locked text only her own words are edited in the batch", async () => {
  const place = { kind: "decision", artifactId: "a", name: "Plan", version: 1, question: "Change locked text?", wording: "Two" } as const;
  const kept = { id: "kept", to: "main", createdAt: "", ...refusal({ ...place, decisionId: "lock 1" }, "Too long") };
  const allowed: ChatComment = { id: "allowed", to: "main", createdAt: "", text: "Allow this change", place: { ...place, decisionId: "lock 2", option: { label: "Allow this change" } } };
  const declined: ChatComment = { ...allowed, id: "declined", text: "Keep as it is", place: { ...place, decisionId: "lock 3", option: { label: "Keep as it is" } } };
  const h = await mount([kept, allowed, declined], { text: "one\n" });
  await h.press(h.host, "Show the comments");
  const [first, ...others] = h.host.querySelectorAll("[data-testid=comment-batch-item]");
  assert.deepEqual([first!, ...others].map((item) => [item.querySelector(".comment-batch-text")?.textContent, Boolean(item.querySelector("[aria-label=Edit]"))]), [["Too long", true], ["Accept", false], ["Decline", false]]);
  await h.press(first!, "Edit");
  const field = h.host.querySelector<HTMLTextAreaElement>("[data-testid=comment-box] textarea")!;
  assert.deepEqual([field.value, field.placeholder], ["Too long", "Your answer"]);
  await h.write(field, "");
  assert.ok([...h.host.querySelectorAll("button")].find(({ textContent }) => textContent === "Save")!.disabled, "without a word it is none");
  await h.write(field, "Say four");
  await h.press(h.host, "Save");
  assert.deepEqual(h.calls.map(([call, item]) => [call, (item as ChatComment).text]), [["save", "Keep as it is:\n\nSay four"]]);
  await h.unmount();
});

test("an answer opened for editing in the app of before goes out as it reads: the change let through stays so", () => {
  const draft = { id: "d", createdAt: "", place: { kind: "decision", artifactId: "a", name: "Plan", version: 1, decisionId: "lock 1", question: "Change locked text?", wording: "Two", option: { label: "Allow this change" } } } as const;
  const sent = (text: string, label = "Allow this change") => draftedComment({ ...draft, text, place: { ...draft.place, option: { label } } }, "main");
  assert.deepEqual([sent("Allow this change"), sent("Keep as it is", "Keep as it is"), sent("Allow it, but shorter")].map(({ text, place }) => [text, place.kind === "decision" && place.option?.label]),
    [["Allow this change", "Allow this change"], ["Keep as it is", "Keep as it is"], ["Keep as it is:\n\nAllow it, but shorter", "Keep as it is"]]);
});
