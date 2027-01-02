import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { withWaitingComment } from "../../../shared/chatComments";
import { lockRequests } from "../../../shared/requestedChange";
import type { ArtifactDecision, ArtifactLock, ChatComment, PublishedArtifactReadResult, SentComment } from "../../../shared/types";
import "../files/code-editor.test-helpers";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import { useArtifactChanges } from "./artifact-changes";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { PaperText, usePaperParts } from "./decision-card";
import { LockRequestView } from "./lock-request";

const CONTENT = "Text\n\n```decision\nid: format\nquestion: Which format?\noption: Markdown | Reads anywhere\noption: PDF\nrecommended: 1\n```";
const members = [{ id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } }, { id: "ann", handle: "ann", name: "Export", provider: { kind: "codex-cli" } }] as ChatCommentsView["members"];

let chats = 0;

/** The paper beside its chat's batch: `save`, `remove` and `send` do what the chat does. */
async function mount(decisions?: ArtifactDecision[], paper: { version?: number; archivedAt?: string; locks?: ArtifactLock[]; owner?: string; keeps?: boolean; conversationId?: string } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const state = { waiting: [] as ChatComment[], sent: [] as SentComment[], decisions, open: 0, isCalledOff: false, fails: "" };
  const { conversationId = `decisions-${chats += 1}` } = paper;
  const Paper = (): JSX.Element => {
    const { version = 2, archivedAt, locks, owner = "ann", keeps } = paper;
    const value = useArtifactDecisions({
      summary: { id: "paper", name: "Export", headVersion: 2, archivedAt, owner, ...(keeps ? { paper: { status: "draft", signable: false } } : {}) }, version: { version, content: CONTENT, author: "main" }, decisions: state.decisions, locks
    } as PublishedArtifactReadResult);
    state.open = value.open;
    const parts = usePaperParts();
    return (
      <ArtifactDecisionsContext.Provider value={value}>
        {locks ? <LockRequestView request={lockRequests(CONTENT, locks)[0]!} parts={parts} paperName="Export" /> : <PaperText content={CONTENT} />}
      </ArtifactDecisionsContext.Provider>
    );
  };
  // As the chat does, a change is on screen before it is answered.
  const draw = (): void => {
    const chat: ChatCommentsView = {
      conversationId, members, ...state, recipient: (to) => members.find(({ id }) => id === to) ?? members[0],
      save: async (item) => { state.waiting = withWaitingComment(state.waiting, item); draw(); },
      remove: async (id) => { state.waiting = state.waiting.filter((item) => item.id !== id); draw(); },
      send: async ({ comment }) => { if (state.fails) throw new Error(state.fails); if (state.isCalledOff) return false; state.sent = [{ ...comment!, messageId: `m${state.sent.length + 1}` }]; state.waiting = []; draw(); return true; }
    };
    root.render(<ChatCommentsContext.Provider value={chat}><Paper /></ChatCommentsContext.Provider>);
  };
  const render = () => act(async () => draw());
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
  /** As Send all does, and the app once the paper has the answers. */
  const sendAll = async () => {
    state.sent = state.waiting.map((item) => ({ ...item, messageId: `m${state.sent.length + 1}` }) as SentComment);
    state.waiting = [];
    await render();
  };
  const line = () => card().querySelector(".decision-card-said strong")?.textContent;
  /** Its first row, its border, the word at its end, the row that is lit, and both buttons. */
  const looks = () => [
    card().querySelector(".card-heading > span")?.textContent, card().dataset.state, card().querySelector(".card-heading-end small")?.textContent, card().querySelector(".chat-choice-option.selected strong")?.parentElement?.textContent,
    ...[...card().querySelectorAll<HTMLButtonElement>(".card-buttons button")].map((button) => `${button.textContent}${button.disabled ? " off" : button.getAttribute("aria-pressed") === "true" ? " on" : ""}`)
  ];
  const field = () => card().querySelector("textarea");
  return { conversationId, state, card, press, write, sendAll, waiting, line, looks, field, render, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("an answer that the paper keeps asks no more before it is sent", async () => {
  const question = "Which format?";
  const { state, card, unmount } = await mount([{ id: "format", question, answer: { option: "PDF", at: "2027-01-01T10:00:00.000Z", messageId: "", unsent: true } }], { keeps: true });
  assert.deepEqual([state.open, card().dataset.mark], [0, undefined]);
  await unmount();
});

test("a row she picks is no answer yet; Add to batch makes it one, and another press or another row takes it out again", async () => {
  const { state, card, press, write, waiting, looks, unmount } = await mount(undefined, { keeps: true });
  assert.deepEqual([looks(), state.open], [["Decision needed", "open", undefined, undefined, "Add to batch off", "Apply now off"], 1]);
  await press("PDF");
  assert.deepEqual([looks(), state.open, waiting()], [["Decision needed", "open", undefined, "PDF", "Add to batch", "Apply now"], 1, []]);
  await press("Add to batch");
  const batched = ["Decided", undefined, "Not sent", "PDF", "Add to batch on", "Apply now"];
  assert.deepEqual([looks(), state.open, waiting()], [batched, 0, [["ann", "PDF", "PDF"]]]);
  await press("Add to batch");
  assert.deepEqual([looks(), state.open, waiting()], [["Decision needed", "open", undefined, "PDF", "Add to batch", "Apply now"], 1, []]);
  await press("Add to batch");
  await press("Recommended");
  assert.deepEqual([looks()[0], looks()[3], waiting()], ["Decision needed", "MarkdownRecommended", []]);
  // Words of her own: nothing to add before there are any.
  await press("Write your own answer");
  assert.deepEqual(looks().slice(3), ["Write your own answer", "Add to batch off", "Apply now off"]);
  await write("  Both ");
  assert.deepEqual([waiting(), state.open], [[], 1]);
  await press("Add to batch");
  await write("Both of them");
  assert.deepEqual([waiting(), looks()[0]], [[["ann", "Both of them", undefined]], "Decided"], "changed, they stay in the batch");
  await write("");
  assert.deepEqual([waiting(), state.open, looks().slice(3)], [[], 1, ["Write your own answer", "Add to batch off", "Apply now off"]], "an empty field takes them out");
  await write("Both");
  await press("PDF");
  await press("Write your own answer");
  assert.equal(card().querySelector("textarea")!.value, "Both", "what she wrote is there again");
  await unmount();
});

test("what she picked and not added stays on the card as the paper closes, until she answers anywhere else", async () => {
  const first = await mount(undefined, { keeps: true });
  await first.press("PDF");
  await first.unmount();
  const again = await mount(undefined, { keeps: true, conversationId: first.conversationId });
  assert.deepEqual([again.looks().slice(0, 4), again.waiting()], [["Decision needed", "open", undefined, "PDF"], []]);
  // Added on her phone meanwhile: the batch counts.
  again.state.waiting = [{ id: "answer paper format", to: "ann", text: "Markdown", createdAt: "2027-01-01T00:00:00.000Z", place: { kind: "decision", artifactId: "paper", name: "Export", version: 2, decisionId: "format", question: "Which format?", option: { label: "Markdown" } } }];
  await again.render();
  assert.deepEqual([again.looks().slice(0, 4), again.state.open], [["Decided", undefined, "Not sent", "MarkdownRecommended"], 0]);
  await again.unmount();
});

test("Apply now sends what is picked at once, in the batch or not, and nothing else; called off, the card is as it was", async () => {
  const { state, press, write, waiting, line, looks, unmount } = await mount(undefined, { keeps: true });
  state.isCalledOff = true;
  await press("PDF");
  await press("Apply now");
  assert.deepEqual([state.sent, looks().slice(0, 4)], [[], ["Decision needed", "open", undefined, "PDF"]]);
  state.isCalledOff = false;
  await press("Write your own answer");
  await write("Both");
  await press("Add to batch");
  await press("Apply now");
  assert.deepEqual([state.sent.map(({ text }) => text), waiting(), line(), state.open], [["Both"], [], "Both", 0]);
  // Answered otherwise: its member is told what she had said.
  await press("Which format?");
  await press("PDF");
  assert.deepEqual([line(), looks().slice(0, 3)], ["Both", ["Decided", "decided", undefined]], "only picked, the decision stands");
  await press("Apply now");
  const { place } = state.sent[0]!;
  assert.deepEqual([place.kind === "decision" && place.before, line()], ["Both", "PDF"]);
  await unmount();
});

test("an answer that did not go stays picked on its card, and why comes into sight: in a low window the buttons stand over its place", async () => {
  const shown: unknown[] = [];
  const { scrollIntoView } = Element.prototype;
  Element.prototype.scrollIntoView = function show() { shown.push(this.textContent); };
  const { state, card, press, looks, unmount } = await mount(undefined, { keeps: true });
  state.fails = "This chat has no member to answer.";
  await press("PDF");
  await press("Apply now");
  assert.deepEqual([card().querySelector("[role=alert]")?.textContent, shown, looks()[3]], [state.fails, [state.fails], "PDF"]);
  await unmount();
  Element.prototype.scrollIntoView = scrollIntoView;
});

test("the answers to a paper whose owner has left are for the main session, and one that waits stays with the member it was turned to", async () => {
  const { state, press, write, waiting, render, unmount } = await mount(undefined, { owner: "gone" });
  await press("Write your own answer");
  await write("PDF and more");
  await press("Add to batch");
  assert.deepEqual(waiting(), [["main", "PDF and more", undefined]]);
  state.waiting = [{ ...state.waiting[0]!, to: "ann" }];
  await render();
  await write("Markdown");
  assert.deepEqual(waiting(), [["ann", "Markdown", undefined]]);
  await unmount();
});

test("a sent answer is a decision at once, and choosing it again leaves nothing to send", async () => {
  const { state, press, waiting, line, looks, render, unmount } = await mount();
  await press("PDF");
  await press("Apply now");
  assert.equal(line(), "PDF", "the message is in the chat before the paper has the answer");
  assert.equal(state.open, 0);
  // Answered again on the phone meanwhile: the paper has the later one.
  state.decisions = [{ id: "format", question: "Which format?", answer: { option: "Markdown", at: "2099-01-01T00:00:00.000Z", messageId: "phone" } }];
  await render();
  assert.equal(line(), "Markdown");
  await press("Which format?");
  await press("PDF");
  await press("Add to batch");
  assert.deepEqual([waiting(), line(), looks()[2]], [[["ann", "PDF", "PDF"]], "PDF", "Not sent"]);
  await press("Recommended");
  assert.deepEqual([waiting(), line(), looks().slice(3)], [[], "Markdown", ["MarkdownRecommended", "Add to batch off", "Apply now off"]]);
  await unmount();
});

test("a card is only read in an older version and in an archived paper", async () => {
  const made = [{ id: "format", question: "Which format?", answer: { words: "Both", at: "2026-12-30T20:00:00.000Z", messageId: "m1" } }];
  for (const paper of [{ version: 1 }, { archivedAt: "2026-12-30T20:00:00.000Z" }]) {
    const { state, card, unmount } = await mount(paper.version ? undefined : made, paper);
    assert.equal(card().querySelectorAll("input:not(:disabled), .card-buttons, textarea").length, 0);
    assert.equal(state.open, 0);
    await unmount();
  }
});

const lock = { id: "l", setAt: "", passage: { from: 0, to: 4, quote: "Text", before: "", after: "" }, asked: { id: "a", to: "Words", by: "main", at: "" } };

test("a change of locked text is answered to the member who asked for it, with the text it would become", async () => {
  const { state, press, waiting, looks, unmount } = await mount(undefined, { locks: [lock] });
  assert.equal(state.open, 2, "beside the question in the text");
  await press("Accept");
  await press("Add to batch");
  assert.deepEqual([waiting(), looks().slice(0, 4)], [[["main", "Allow this change", "Allow this change"]], ["Changes to locked text requested", undefined, "Not sent", "Accept"]]);
  const { place } = state.waiting[0]!;
  assert.equal(place.kind === "decision" && place.wording, "Words");
  await unmount();
});

test("Decline says no and nothing else; an answer of her own keeps the text too, and says what she wants instead", async () => {
  const { press, write, sendAll, waiting, line, looks, field, unmount } = await mount(undefined, { locks: [lock] });
  await press("Decline");
  assert.deepEqual([looks(), field()], [["Changes to locked text requested", "open", undefined, "Decline", "Add to batch", "Apply now"], null]);
  await press("Add to batch");
  assert.deepEqual(waiting(), [["main", "Keep as it is", "Keep as it is"]]);
  await press("Write your own answer");
  assert.ok(document.activeElement === field());
  assert.deepEqual([waiting(), looks().slice(4)], [[], ["Add to batch off", "Apply now off"]], "without a word it refuses nothing");
  await write(" Say four ");
  await press("Add to batch");
  assert.deepEqual(waiting(), [["main", "Keep as it is:\n\nSay four", "Keep as it is"]]);
  await sendAll();
  assert.deepEqual([line(), looks()[0]], ["Say four", "Changes to locked text declined"]);
  // Opened again: the same words are no other answer.
  await press("Changes to locked text declined");
  assert.deepEqual([field()!.value, looks().slice(3)], ["Say four", ["Write your own answer", "Add to batch off", "Apply now off"]]);
  await press("Decline");
  await press("Add to batch");
  assert.deepEqual([waiting(), line(), looks().slice(0, 3)], [[["main", "Keep as it is", "Keep as it is"]], "Decline", ["Changes to locked text requested", "decided", "Not sent"]]);
  await unmount();
});

test("a change she answered in her own words before shows them as they are", async () => {
  const made = [{ id: "lock a", question: "Change locked text?", answer: { words: "Say it shorter", at: "2026-12-30T20:00:00.000Z", messageId: "m1" } }];
  const { press, waiting, line, field, unmount } = await mount(made, { locks: [lock] });
  assert.equal(line(), "Say it shorter");
  await press("Changes to locked text declined");
  assert.deepEqual([field()!.value, waiting()], ["Say it shorter", []]);
  await unmount();
});

test("a question asked instead of another and an answer she changed are changes of the paper, what stayed is not", async () => {
  const newSince = async (content: string, had = "PDF"): Promise<unknown[]> => {
    const answered = (option: string): ArtifactDecision[] => [{ id: "format", question: "Which format?", answer: { option, at: "", messageId: "m" } }];
    let seen: unknown[] = [];
    const Paper = (): null => {
      const changes = useArtifactChanges({ summary: { id: "paper" }, version: { versionEventId: "draft", content }, decisions: answered("PDF"), read: { id: "version:1", content: CONTENT, decisions: answered(had) } } as never, () => undefined)!;
      seen = [changes.count, ...changes.questions, ...[...changes.answers].map(([id, { option }]) => `${id} was ${option}`)];
      return null;
    };
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Paper />));
    await act(async () => root.unmount());
    return seen;
  };
  assert.deepEqual(await newSince(CONTENT), [0]);
  assert.deepEqual(await newSince(CONTENT.replace("id: format", "id: format-2")), [1, "format-2"]);
  assert.deepEqual(await newSince(CONTENT, "Markdown"), [1, "format was Markdown"]);
});
