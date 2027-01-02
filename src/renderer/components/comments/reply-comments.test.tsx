import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatAgentActivityEvent, ChatComment, ChatImageAttachment, ChatMessage, ReplyCommentPlace } from "../../../shared/types";
import { ChatImageAttachmentStrip } from "../chat/chat-image-attachments";
import { ChatInlineTranscript } from "../chat/chat-streaming";
import { imageInputsOf, storedDraftImages } from "../chat/use-chat-composer-images";
import type { ChatActivityDisclosureState } from "../chat/use-chat-activity-disclosure";
import { ChatCommentsContext, type ChatCommentsView } from "./chat-comments-context";
import { MessageLinkContext } from "../content/markdown-links";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { CommentableReply, ReplyText } from "./reply-text";
import { SentComments } from "./sent-comments";
import { draftPictures } from "./use-comment-drafts";
import { WaitingRows } from "./waiting-rows";
import { waitingRows } from "./waiting-rows-model";

const members = [{ id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } }, { id: "ann", handle: "ann", name: "Export", provider: { kind: "codex-cli" } }] as ChatCommentsView["members"];
const TEXT = "Two ways:\n\n- save **all** of it\n- save `part` of ![it](x.png)\n\nWhich one?";
const picture = (id: string): ChatImageAttachment => ({ id, filename: `${id}.png`, mimeType: "image/png", sizeBytes: 9, width: 4, height: 2 }) as ChatImageAttachment;
const line = { width: 9, height: 9, left: 0, top: 0, bottom: 9 } as DOMRect;
Range.prototype.getClientRects = () => [line] as unknown as DOMRectList;

/** A step the classic view shows before the reply's last paragraph once its steps are opened. */
const steps = [{ id: "s1", kind: "command", label: "ls", status: "completed", afterContentLength: TEXT.indexOf("Which"), createdAt: "" }] as unknown as ChatAgentActivityEvent[];
const disclosure = { expandedActivityIds: new Set(), fullyExpandedDetailIds: new Set(), revealedDetailIds: new Set() } as unknown as ChatActivityDisclosureState;

let chats = 0;

/** Ann's reply with its text and two pictures, as the chat draws it; `inChat` false, as the rows are where the User cannot write. */
async function mount({ status = "done", inChat = true }: { status?: string; inChat?: boolean } = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const conversationId = `reply-chat-${chats += 1}`;
  Object.assign(window, { consensus: {
    chatImagePreviewUrl: async ({ attachmentId }: { attachmentId: string }) => `preview:${attachmentId}`,
    readChatAttachment: async ({ attachmentId }: { attachmentId: string }) => ({ dataBase64: attachmentId })
  } });
  const message = { id: "r1", role: "participant", participantId: "ann", status, content: TEXT, createdAt: "" } as ChatMessage;
  const pictures = [picture("a"), picture("b")];
  let waiting: ChatComment[] = [];
  let opened = false;
  let root = createRoot(host);
  const render = () => act(async () => {
    const view: ChatCommentsView = {
      conversationId, members, waiting, sent: [], signs: () => [], keepsAnswers: () => false, recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (comment) => { waiting = [...waiting.filter(({ id }) => id !== comment.id), comment]; }, remove: async () => undefined, send: async () => true
    };
    root.render(
      <TooltipProvider><ChatCommentsContext.Provider value={inChat ? view : undefined}><CommentableReply message={message} handle="ann">
        {opened ? <ChatInlineTranscript activityDisclosure={disclosure} content={TEXT} activityEvents={steps} /> : <ReplyText content={TEXT} />}
        <ChatImageAttachmentStrip conversationId={conversationId} attachments={pictures} />
      </CommentableReply></ChatCommentsContext.Provider></TooltipProvider>
    );
  });
  await render();
  const select = (from: string, to: string) => act(async () => {
    const words = (text: string): Node => {
      const walker = document.createTreeWalker(host.querySelector(".markdown-text")!, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (walker.currentNode.textContent!.includes(text)) return walker.currentNode;
      throw new Error(text);
    };
    const [first, last] = [words(from), words(to)];
    window.getSelection()!.setBaseAndExtent(first, first.textContent!.indexOf(from), last, last.textContent!.indexOf(to) + to.length);
    document.dispatchEvent(new Event("pointerup"));
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const press = (within: Element | null | undefined, label: string) => act(async () => {
    const button = [...within?.querySelectorAll("button") ?? []].find((item) => item.textContent?.trim() === label);
    assert.ok(button, label);
    button.click();
  });
  const write = async (text: string) => {
    const field = host.querySelector("textarea")!;
    assert.equal(document.activeElement, field, "she writes at once");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  /** The row goes off screen and comes back. */
  const scrollAwayAndBack = async () => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
  };
  const openSteps = () => { opened = true; return render(); };
  return { host, conversationId, render, openSteps, select, press, write, scrollAwayAndBack, waiting: () => waiting, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("a piece of a reply and a picture in it are commented on, for the member who wrote it", async () => {
  const h = await mount();
  await h.select("all", "part");
  await h.press(h.host.querySelector("[data-text-menu]"), "Comment");
  await h.write("Both");
  await h.press(h.host.querySelector(".comment-box"), "Add comment");
  await h.render();
  assert.equal(h.host.querySelector("li:nth-child(2) .comment-card p")?.textContent, "Both", "under the last line it is on");
  assert.deepEqual([...h.host.querySelectorAll(".commented-text")].map((mark) => mark.textContent), ["all", " of it", "save ", "part"]);

  await h.press(h.host.querySelectorAll(".commentable-picture")[1], "Comment");
  await h.write("Brighter");
  await h.press(h.host.querySelector(".comment-box"), "Add comment");
  await h.render();
  assert.equal(h.host.querySelectorAll(".commentable-picture[data-commented]").length, 1);
  assert.deepEqual(h.waiting().map(({ to, place }) => [to, (place as ReplyCommentPlace).passage.quote, (place as ReplyCommentPlace).picture?.id]), [["ann", "all of it\nsave part", undefined], ["ann", "b.png", "b"]]);
  await h.unmount();
});

test("a box drawn again as the chat is scrolled back to it keeps its words and leaves the focus where it is", async () => {
  const h = await mount();
  await h.select("Which", "one");
  await h.press(h.host.querySelector("[data-text-menu]"), "Comment");
  await h.write("The first");
  await h.scrollAwayAndBack();
  assert.equal(h.host.querySelector("textarea")?.value, "The first");
  assert.notEqual(document.activeElement, h.host.querySelector("textarea"));
  await h.unmount();
});

test("a reply that is still written, and one in a chat she cannot write to, take no comments", async () => {
  for (const state of [{ status: "pending" }, { inChat: false }]) {
    const h = await mount(state);
    await h.select("Two", "ways");
    assert.equal(h.host.querySelector("[data-text-menu], .commentable-picture"), null);
    await h.unmount();
  }
});

test("the classic view's steps opened between the words leave a comment under its words, once", async () => {
  const h = await mount();
  await h.select("Which", "one");
  await h.press(h.host.querySelector("[data-text-menu]"), "Comment");
  await h.write("The first");
  await h.openSteps();
  const texts = [...h.host.querySelectorAll(".chat-inline-transcript > .reply-text")];
  assert.deepEqual(texts.map((text) => text.querySelector("textarea")?.value), [undefined, "The first"]);
  await h.unmount();
});

test("a comment on a picture shows the picture, sent or waiting; one that is gone leaves its name", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  Object.assign(window, { consensus: { chatImagePreviewUrl: async ({ attachmentId }: { attachmentId: string }) => `preview:${attachmentId}` } });
  const words = { from: 0, to: 1, quote: "x", before: "", after: "" };
  const comments: ChatComment[] = [
    { id: "r", to: "main", text: "Wider", createdAt: "", images: [picture("x")], place: { kind: "reply", messageId: "r1", author: { id: "ann", handle: "ann" }, passage: words, picture: { id: "a", filename: "a.png" } } },
    { id: "p", to: "main", text: "Darker", createdAt: "", place: { kind: "artifact", artifactId: "plan", name: "Plan", version: 1, passage: words, picture: { id: "b", filename: "b.png" } } }
  ];
  const view = { conversationId: "c", members, waiting: comments, sent: [], signs: () => [], recipient: () => members[0] } as unknown as ChatCommentsView;
  const opened: string[] = [];
  await act(async () => root.render(
    <MessageLinkContext.Provider value={(id) => { opened.push(`go to ${id}`); return true; }}><AttachmentPanelContext.Provider value={{ requestOpenAttachment: async ({ attachmentId }) => { opened.push(attachmentId); } }}>
      <ChatCommentsContext.Provider value={view}>
        <SentComments conversationId="c" comments={comments} />
        <WaitingRows rows={waitingRows([], comments, [], undefined)} arrives={false} />
      </ChatCommentsContext.Provider>
    </AttachmentPanelContext.Provider></MessageLinkContext.Provider>
  ));
  // The comment on the reply, which is the last line: it sends that one alone.
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>("[aria-label='Show the comments']")].at(-1)!.click());
  const places = ["[data-testid=sent-comments]", ".comment-batch-list"].map((place) => host.querySelector(place)!);
  const shown = [["Open a.png", "preview:a"], ["Open x.png", "preview:x"], ["Open b.png", "preview:b"]];
  for (const [index, place] of places.entries()) {
    const pictures = [...place.querySelectorAll<HTMLButtonElement>("[data-testid=comment-picture]")];
    assert.deepEqual(pictures.map((button) => [button.getAttribute("aria-label"), button.querySelector("img")?.getAttribute("src")]), shown.slice(0, 3 - index), "and the one attached to it after its words");
    await act(async () => pictures.forEach((button) => button.click()));
  }
  assert.deepEqual(opened.splice(0), ["a", "x", "b", "a", "x"]);
  await act(async () => places[1]!.querySelector<HTMLButtonElement>(".comment-batch-go")!.click());
  assert.deepEqual(opened, ["go to r1"], "the row beside the picture goes to the reply");
  assert.deepEqual(places.map((place) => place.textContent!.includes(".png")), [false, false], "the picture stands for its name");
  assert.match(places[0]!.textContent!, /Plan/, "which paper it is of");

  await act(async () => places.forEach((place) => place.querySelector("img")!.dispatchEvent(new Event("error"))));
  assert.deepEqual(places.map((place) => [place.textContent!.includes("a.png"), place.querySelectorAll("img").length]), [[true, 2], [true, 1]]);
  await act(async () => { root.unmount(); host.remove(); });
});

test("pictures pasted into a comment stay with it until it is added, without words too, and nothing but a picture is taken", async () => {
  URL.createObjectURL = () => "blob:picture";
  const file = (name: string, type: string): File => new (window as unknown as typeof globalThis).File(["abc"], name, { type });
  const h = await mount();
  await h.select("Which", "one");
  await h.press(h.host.querySelector("[data-text-menu]"), "Comment");
  const paste = (...files: File[]) => act(async () => {
    const field = h.host.querySelector("textarea")!;
    field.dispatchEvent(Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { items: [], files } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const chips = () => [...h.host.querySelectorAll(".pending-image-item")].map((chip) => [chip.querySelector("strong")!.textContent, chip.querySelector(":scope > div > span")!.textContent]);
  const add = () => [...h.host.querySelectorAll<HTMLButtonElement>(".comment-box button")].find((button) => button.textContent === "Add comment")!;
  assert.equal(add().disabled, true);
  await paste(file("a.png", "image/png"), file("b.pdf", "application/pdf"));
  assert.deepEqual(chips(), [["a.png", "3 B"], ["b.pdf", "Use PNG, JPEG, or WebP."]]);
  assert.equal(add().disabled, true, "until she takes off what cannot go");
  await act(async () => h.host.querySelector<HTMLButtonElement>("[aria-label='Remove b.pdf']")!.click());
  await h.scrollAwayAndBack();
  assert.deepEqual(chips(), [["a.png", "3 B"]]);

  await h.press(h.host.querySelector(".comment-box"), "Add comment");
  await h.render();
  assert.deepEqual([h.waiting().map(({ text }) => text), h.host.querySelector(".comment-box")], [[""], null]);
  const { id } = h.waiting()[0]!;
  assert.deepEqual(draftPictures(h.conversationId, id), [], "the added comment has them now");

  // Edit brings them back into the box, whole; one that could not be read holds the comment, and is read again with the next box.
  h.waiting()[0]!.images = [picture("kept")];
  await h.render();
  const { readChatAttachment } = window.consensus;
  window.consensus.readChatAttachment = () => Promise.reject(new Error("no file"));
  await act(async () => h.host.querySelector<HTMLButtonElement>(".comment-card [aria-label='Edit']")!.click());
  assert.deepEqual(chips(), [["kept.png", "Could not read this image."]]);
  assert.equal(storedDraftImages(draftPictures(h.conversationId, id)).length, 1, "a restart does not save the comment without it");
  window.consensus.readChatAttachment = readChatAttachment;
  await h.scrollAwayAndBack();
  assert.deepEqual(imageInputsOf(draftPictures(h.conversationId, id)), [{ filename: "kept.png", mimeType: "image/png", dataBase64: "kept" }]);
  assert.equal(chips().length, 1);
  await h.unmount();
});
