import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { withWaitingComment } from "../../../shared/chatComments";
import { lockRequests } from "../../../shared/requestedChange";
import type { ArtifactDecision, ArtifactLock, ChatComment, PublishedArtifactReadResult, SentComment } from "../../../shared/types";
import { draftKey, isEmptyDraftList, setStoredDraft } from "../../app/composer-draft-store";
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
async function mount(decisions?: ArtifactDecision[], paper: { version?: number; archivedAt?: string; locks?: ArtifactLock[]; owner?: string; keeps?: boolean } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const state = { waiting: [] as ChatComment[], sent: [] as SentComment[], taken: [] as string[], decisions, open: 0 };
  const conversationId = `decisions-${chats += 1}`;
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
      remove: async (id) => { state.taken.push(id); state.waiting = state.waiting.filter((item) => item.id !== id); draw(); },
      send: async ({ comment } = {}) => { state.sent = [{ ...comment!, messageId: `m${state.sent.length + 1}` }]; state.waiting = []; draw(); return true; }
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
  const line = () => card().querySelector("[aria-expanded] strong")?.textContent;
  const field = () => card().querySelector("textarea");
  return { conversationId, state, card, press, write, sendAll, waiting, line, field, render, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("an answer that the paper keeps asks no more before it is sent", async () => {
  const question = "Which format?";
  const { state, card, unmount } = await mount([{ id: "format", question, answer: { option: "PDF", at: "2027-01-01T10:00:00.000Z", messageId: "", unsent: true } }], { keeps: true });
  assert.deepEqual([state.open, card().dataset.mark], [0, undefined]);
  await unmount();
});

test("back at the answer she sent, one picked just before is taken back though the paper does not show it yet", async () => {
  const { state, press, unmount } = await mount([{ id: "format", question: "Which format?", answer: { option: "PDF", at: "2027-01-01T10:00:00.000Z", messageId: "m1" } }], { keeps: true });
  await press("Which format?");
  await press("Write your own answer");
  await press("PDF");
  assert.deepEqual([state.waiting, [...new Set(state.taken)]], [[], ["answer paper format"]]);
  await unmount();
});

test("what is chosen on a card waits with the comments, one answer to a question, for the paper's owner", async () => {
  const { state, press, write, waiting, field, unmount } = await mount();
  await press("PDF");
  await press("Markdown");
  assert.deepEqual(waiting(), [["ann", "Markdown", "Markdown"]]);
  assert.equal(state.open, 1, "an answer that waits decides nothing yet");
  await press("Write your own answer");
  assert.deepEqual(waiting(), [], "an option is given up for words of her own");
  await write("  Both ");
  assert.deepEqual(waiting(), [["ann", "Both", undefined]]);
  await press("PDF");
  await press("Write your own answer");
  assert.deepEqual([field()!.value, waiting()], ["Both", []], "what she wrote is there again");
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
  await press("Submit");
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

const lock = { id: "l", setAt: "", passage: { from: 0, to: 4, quote: "Text", before: "", after: "" }, asked: { id: "a", to: "Words", by: "main", at: "" } };

test("a change of locked text is answered to the member who asked for it, with the text it would become", async () => {
  const { state, press, waiting, unmount } = await mount(undefined, { locks: [lock] });
  assert.equal(state.open, 2, "beside the question in the text");
  await press("Allow this change");
  assert.deepEqual(waiting(), [["main", "Allow this change", "Allow this change"]]);
  const { place } = state.waiting[0]!;
  assert.equal(place.kind === "decision" && place.wording, "Words");
  await unmount();
});

test("keeping locked text opens a field for what is wrong with the change, which may stay empty; allowing it closes the field", async () => {
  const { card, press, write, sendAll, waiting, line, field, unmount } = await mount(undefined, { locks: [lock] });
  const buttons = () => [...card().querySelectorAll("[aria-pressed]")].map((item) => [item.textContent, item.getAttribute("aria-pressed")]);
  assert.deepEqual([buttons(), card().dataset.state, Boolean(field())], [[["Keep as it is", "false"], ["Allow this change", "false"]], "open", false]);
  await press("Keep as it is");
  assert.ok(document.activeElement === field());
  assert.deepEqual([buttons()[0], card().dataset.state], [["Keep as it is", "true"], undefined]);
  assert.equal(field()!.placeholder, "What's wrong? (optional)");
  assert.deepEqual(waiting(), [["main", "Keep as it is", "Keep as it is"]], "a refusal with nothing written");
  await write(" It is no text. ");
  assert.deepEqual(waiting(), [["main", "Keep as it is:\n\nIt is no text.", "Keep as it is"]]);
  await press("Allow this change");
  assert.ok(!field());
  assert.deepEqual(waiting(), [["main", "Allow this change", "Allow this change"]]);
  await press("Keep as it is");
  assert.deepEqual([field()!.value, waiting()], ["It is no text.", [["main", "Keep as it is:\n\nIt is no text.", "Keep as it is"]]], "what she wrote is back with it");
  await write("Too long");
  await sendAll();
  assert.deepEqual([line(), card().querySelector(".decision-card-made")!.textContent!.includes("Too long")], ["Keep as it is", true]);
  // Opened again: taking the words out is a change of the answer, putting them back is none.
  await press("Change locked text?");
  await write("");
  assert.deepEqual(waiting(), [["main", "Keep as it is", "Keep as it is"]]);
  await write("Too long");
  assert.deepEqual(waiting(), []);
  // Other words for it stay until she answers again; then they are gone.
  await write("Too short");
  await press("Allow this change");
  await press("Keep as it is");
  assert.deepEqual(waiting(), [["main", "Keep as it is:\n\nToo short", "Keep as it is"]]);
  await press("Allow this change");
  await sendAll();
  await press("Change locked text?");
  await press("Keep as it is");
  assert.deepEqual([field()!.value, waiting()], ["", [["main", "Keep as it is", "Keep as it is"]]]);
  await unmount();
});

test("a change she answered in her own words before shows them as they are, and waits as what is wrong with it while they are not sent", async () => {
  const made = [{ id: "lock a", question: "Change locked text?", answer: { words: "Say it shorter", at: "2026-12-30T20:00:00.000Z", messageId: "m1" } }];
  const { card, press, waiting, line, field, unmount } = await mount(made, { locks: [lock] });
  assert.equal(line(), "Say it shorter");
  await press("Change locked text?");
  assert.deepEqual([card().querySelector("[aria-pressed=true]")?.textContent, field()!.value, waiting()], ["Keep as it is", "Say it shorter", []]);
  await unmount();
});

test("an answer of her own begun without a word before refuses nothing", async () => {
  const { conversationId, card, press, waiting, field, unmount } = await mount(undefined, { locks: [lock] });
  const place = { kind: "decision", artifactId: "paper", name: "Export", version: 2, decisionId: "lock a", question: "Change locked text?", wording: "Words" };
  await act(async () => setStoredDraft(draftKey("comments", `files:${conversationId}`), [{ id: "old", text: "", createdAt: "", place }], [], isEmptyDraftList));
  assert.deepEqual([card().dataset.state, Boolean(field())], ["open", false]);
  await press("Keep as it is");
  assert.deepEqual(waiting(), [["main", "Keep as it is", "Keep as it is"]]);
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
