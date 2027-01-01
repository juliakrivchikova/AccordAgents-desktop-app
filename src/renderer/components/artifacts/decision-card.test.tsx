import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { withWaitingComment } from "../../../shared/chatComments";
import { lockedChangeCards } from "../../../shared/lockedChange";
import type { ArtifactDecision, ArtifactLock, ChatComment, PublishedArtifactReadResult, SentComment } from "../../../shared/types";
import "../files/code-editor.test-helpers";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { DecisionCardView, PaperText } from "./decision-card";

const CONTENT = "Text\n\n```decision\nid: format\nquestion: Which format?\noption: Markdown | Reads anywhere\noption: PDF\nrecommended: 1\n```";
const members = [{ id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } }, { id: "ann", handle: "ann", name: "Export", provider: { kind: "codex-cli" } }] as ChatCommentsView["members"];

let chats = 0;

/** The paper beside its chat's batch: `save`, `remove` and `send` do what the chat does. */
async function mount(decisions?: ArtifactDecision[], paper: { version?: number; archivedAt?: string; locks?: ArtifactLock[]; owner?: string } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const state = { waiting: [] as ChatComment[], sent: [] as SentComment[], decisions, open: 0 };
  const conversationId = `decisions-${chats += 1}`;
  const Paper = (): JSX.Element => {
    const { version = 2, archivedAt, locks, owner = "ann" } = paper;
    const value = useArtifactDecisions({
      summary: { id: "paper", name: "Export", headVersion: 2, archivedAt, owner }, version: { version, content: CONTENT, author: "main" }, decisions: state.decisions, locks
    } as PublishedArtifactReadResult);
    state.open = value.open;
    return <ArtifactDecisionsContext.Provider value={value}>{locks ? <DecisionCardView card={lockedChangeCards(locks)[0]!} /> : <PaperText content={CONTENT} />}</ArtifactDecisionsContext.Provider>;
  };
  const render = () => act(async () => {
    const chat: ChatCommentsView = {
      conversationId, members, ...state, recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (item) => { state.waiting = withWaitingComment(state.waiting, item); },
      remove: async (id) => { state.waiting = state.waiting.filter((item) => item.id !== id); },
      send: async (item) => { state.sent = [{ ...item!, messageId: `m${state.sent.length + 1}` }]; state.waiting = []; }
    };
    root.render(<ChatCommentsContext.Provider value={chat}><Paper /></ChatCommentsContext.Provider>);
  });
  await render();
  const card = (): HTMLElement => host.querySelector<HTMLElement>("[data-testid=decision-card]")!;
  const press = async (label: string) => {
    await act(async () => {
      const target = [...card().querySelectorAll<HTMLElement>("label, button")].find((item) => item.textContent?.includes(label));
      assert.ok(target, label);
      (target.querySelector("input") ?? target).click();
    });
    await render();
  };
  const write = async (text: string) => {
    const field = card().querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await render();
  };
  const waiting = () => state.waiting.map(({ to, text, place }) => [to, text, place.kind === "decision" && place.option?.label]);
  const line = () => card().querySelector("[aria-expanded] strong")?.textContent;
  return { state, card, press, write, waiting, line, render, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("what is chosen on a card waits with the comments, one answer to a question, for the paper's owner", async () => {
  const { state, press, write, waiting, unmount } = await mount();
  await press("PDF");
  await press("Markdown");
  assert.deepEqual(waiting(), [["ann", "Markdown", "Markdown"]]);
  assert.equal(state.open, 1, "an answer that waits decides nothing yet");
  await press("Write your own answer");
  assert.deepEqual(waiting(), [], "an option is given up for words of her own");
  await write("  Both ");
  assert.deepEqual(waiting(), [["ann", "Both", undefined]]);
  await write("");
  assert.deepEqual(waiting(), []);
  await unmount();
});

test("the answers to a paper whose owner has left are for the main session, and one that waits stays with the member it was turned to", async () => {
  const { state, press, waiting, render, unmount } = await mount(undefined, { owner: "gone" });
  await press("PDF");
  assert.deepEqual(waiting(), [["main", "PDF", "PDF"]]);
  state.waiting = [{ ...state.waiting[0]!, to: "ann" }];
  await render();
  await press("Markdown");
  assert.deepEqual(waiting(), [["ann", "Markdown", "Markdown"]]);
  await unmount();
});

test("a sent answer is a decision at once, and choosing it again leaves nothing to send", async () => {
  const { state, card, press, waiting, line, render, unmount } = await mount();
  await press("PDF");
  await press("Send now");
  assert.equal(line(), "PDF", "the message is in the chat before the paper has the answer");
  assert.equal(state.open, 0);
  // Answered again on the phone meanwhile: the paper has the later one.
  state.decisions = [{ id: "format", question: "Which format?", answer: { option: "Markdown", at: "2099-01-01T00:00:00.000Z", messageId: "phone" } }];
  await render();
  assert.equal(line(), "Markdown");
  await press("Which format?");
  await press("PDF");
  assert.deepEqual(waiting(), [["ann", "PDF", "PDF"]]);
  assert.match(card().textContent!, /PDFNot sent/);
  await press("Recommended");
  assert.deepEqual(waiting(), []);
  await unmount();
});

test("a card is only read in an older version and in an archived paper", async () => {
  const made = [{ id: "format", question: "Which format?", answer: { words: "Both", at: "2026-12-30T20:00:00.000Z", messageId: "m1" } }];
  for (const paper of [{ version: 1 }, { archivedAt: "2026-12-30T20:00:00.000Z" }]) {
    const { state, card, unmount } = await mount(paper.version ? undefined : made, paper);
    assert.equal(card().querySelectorAll("input:not(:disabled), .chat-choice-actions, textarea").length, 0);
    assert.equal(state.open, 0);
    await unmount();
  }
});

test("a change of locked text is answered to the member who asked for it, with the text it would become", async () => {
  const lock = { id: "l", setAt: "", passage: { from: 0, to: 4, quote: "Text", before: "", after: "" }, asked: { id: "a", to: "Words", by: "main", at: "" } };
  const { state, press, waiting, unmount } = await mount(undefined, { locks: [lock] });
  assert.equal(state.open, 2, "beside the question in the text");
  await press("Allow this change");
  assert.deepEqual(waiting(), [["main", "Allow this change", "Allow this change"]]);
  const { place } = state.waiting[0]!;
  assert.equal(place.kind === "decision" && place.wording, "Words");
  await unmount();
});
