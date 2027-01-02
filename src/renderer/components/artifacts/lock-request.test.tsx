import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { selectedText } from "@/components/content/markdown-notes";
import { documentText, passageOf } from "../../../shared/documentText";
import type { ArtifactDecision, ArtifactLock, ChatComment, PublishedArtifactReadResult } from "../../../shared/types";
import { READY, installFakes } from "../chat/dictation-harness.test";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactText } from "./artifact-text";

const CONTENT = "# Meeting\n\nIt takes about three hours. A free slot.\n\n1. one\n2. two\n3. three\n\nThe end of it.";
const { text: TEXT } = documentText(CONTENT);
const passage = (words: string) => passageOf(TEXT, TEXT.indexOf(words), TEXT.indexOf(words) + words.length)!;
const asks = (id: string, from: string, to: string) => ({ id, from, to, by: "main", at: "", why: `Why ${id}`, passage: passage(from) });
const members = [{ id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } }] as ChatCommentsView["members"];

async function mount(locks: ArtifactLock[], waiting: ChatComment[] = []) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const state = { waiting, sending: [] as string[], sent: [] as ChatCommentsView["sent"], decisions: [] as ArtifactDecision[], saving: undefined as Promise<void> | undefined, send: (async () => true) as ChatCommentsView["send"] };
  const Paper = (): JSX.Element => {
    const detail = {
      summary: { id: "paper", name: "Meeting", headVersion: 1, owner: "main" }, version: { version: 1, content: CONTENT, author: "main", versionEventId: "v1" }, history: [{ version: 1, author: "main" }], decisions: state.decisions, locks
    } as unknown as PublishedArtifactReadResult;
    return <ArtifactDecisionsContext.Provider value={useArtifactDecisions(detail)}><ArtifactText detail={detail} changes={[]} locking={{ unlock: async () => true, seen: () => undefined }} /></ArtifactDecisionsContext.Provider>;
  };
  const draw = (): void => {
    const chat: ChatCommentsView = {
      conversationId: "requests", members, sent: state.sent, sending: state.sending, signs: () => [], keepsAnswers: () => false, waiting: state.waiting, recipient: () => members[0],
      save: async (item) => { await state.saving; state.waiting = [...state.waiting.filter(({ id }) => id !== item.id), item]; draw(); },
      remove: async (id) => { state.waiting = state.waiting.filter((item) => item.id !== id); draw(); }, send: (request) => state.send(request)
    };
    root.render(<TooltipProvider><ChatCommentsContext.Provider value={chat}><Paper /></ChatCommentsContext.Provider></TooltipProvider>);
  };
  const render = () => act(async () => draw());
  await render();
  const press = async (label: string, within: ParentNode = host) => {
    await act(async () => { [...within.querySelectorAll("button")].find((button) => button.textContent === label)!.click(); });
    await render();
  };
  /** What stands in the text one under another: a request by its title, its lock by "lock". */
  const read = () => [...host.querySelectorAll<HTMLElement>(".markdown-text > *, .locked-box > *")].filter((item) => !item.matches(".locked-box"))
    .map((item) => item.querySelector("h5, .decision-card-made small")?.textContent ?? (item.matches(".text-lock") ? "lock" : item.matches("ol") ? `${item.getAttribute("start")}: ${[...item.children].map((one) => one.textContent).join(" ")}` : item.textContent));
  return { host, state, press, read, render, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

const whole: ArtifactLock = { id: "whole", setAt: "", passage: passage(TEXT), asks: [asks("a", "three hours", "two hours"), asks("b", "two", "two and a half")] };

test("a request stands in the place of its rows, inside the lock; once it is answered the text is back over one line", async () => {
  const { host, state, press, read, render, unmount } = await mount([whole]);
  assert.deepEqual(read(), ["Meeting", "Change locked text?", "1: one", "Change locked text?", "3: three", "The end of it.", "lock"]);
  assert.equal(host.querySelectorAll(".locked-box .lock-request").length, 2);
  const [first] = host.querySelectorAll<HTMLElement>(".lock-request");
  assert.deepEqual([...first!.querySelectorAll("[role]")].filter((item) => /tion$/.test(item.getAttribute("role")!)).map((item) => [item.getAttribute("role"), item.querySelector(".comparison-words")?.textContent]), [["deletion", "three"], ["insertion", "two"]]);
  await press("Apply this change", first!);
  assert.deepEqual([state.waiting.map(({ text }) => text), read()[1], first!.isConnected], [["Allow this change"], "Change locked text?", true], "picking moves nothing");

  const { place } = state.waiting[0]!;
  state.decisions = [{ id: "lock a", question: "Change locked text?", answer: { option: "Keep as it is", at: "2027-01-01T00:00:00.000Z", messageId: "m" } }];
  state.waiting = [];
  await render();
  assert.equal(place.kind === "decision" && place.replaces, "three hours");
  assert.deepEqual(read(), ["Meeting", "It takes about three hours. A free slot.", "lock", "Change locked text?", "1: one", "Change locked text?", "3: three", "The end of it.", "lock"]);
  await unmount();
});

test("the line of an answered request about all of a long lock stands under the text it changes", async () => {
  const all = { ...asks("a", TEXT, CONTENT.replace("three hours", "two hours")), from: undefined };
  const { state, read, render, unmount } = await mount([{ ...whole, asks: [all] }]);
  assert.deepEqual(read().slice(0, 3), ["Meeting", "Change locked text?", "1: one two three"]);
  state.decisions = [{ id: "lock a", question: "Change locked text?", answer: { option: "Allow this change", at: "2027-01-01T00:00:00.000Z", messageId: "m" } }];
  await render();
  assert.deepEqual(read().filter((item) => item !== "lock").slice(0, 4), ["Meeting", "It takes about three hours. A free slot.", "Change locked text?", "1: one two three"]);
  await unmount();
});

test("a change she let through stays in its place, and takes no other answer, until the paper has it", async () => {
  const { host, state, press, read, render, unmount } = await mount([whole]);
  const [first] = host.querySelectorAll<HTMLElement>(".lock-request");
  await press("Apply this change", first!);
  const isHeld = (): boolean => host.querySelector(".lock-request-answer")!.hasAttribute("inert");
  const [{ id, place }] = state.waiting as [ChatComment];
  state.sending = [id];
  await render();
  assert.deepEqual([read()[1], isHeld()], ["Change locked text?", true], "her finger is asked for");
  state.sending = [];
  await render();
  assert.equal(isHeld(), false, "called off: it is as it was");

  state.waiting = [];
  state.sent = [{ id, to: "main", text: "Allow this change", createdAt: "2027-01-01T00:00:00.000Z", messageId: "m", place }] as unknown as ChatCommentsView["sent"];
  await render();
  assert.deepEqual([read()[1], read()[2], isHeld(), first!.isConnected], ["Change locked text?", "1: one", true, true], "the chat has her answer, the paper not its change");
  state.decisions = [{ id: "lock a", question: "Change locked text?", answer: { option: "Allow this change", at: "2027-01-01T00:00:00.000Z", messageId: "m" } }];
  await render();
  assert.equal(read()[1], "It takes about three hours. A free slot.", "a server that leaves the change to its member");
  await unmount();
});

test("Send beside a request sends what its card shows at once, and nothing else; called off, it is as it was", async () => {
  const { host, state, press, render, unmount } = await mount([whole]);
  const [first, second] = host.querySelectorAll<HTMLElement>(".lock-request");
  const head = (card: HTMLElement): string => card.querySelector(".lock-request-state")!.textContent!;
  await press("Apply this change", second!);
  await press("Decline", first!);
  const field = first!.querySelector("textarea")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Say four"); field.dispatchEvent(new window.Event("input", { bubbles: true })); });
  const sent: unknown[] = [];
  let isSent = false;
  state.send = async ({ comment }) => { sent.push([comment!.text, comment!.place.kind === "decision" && comment!.place.option?.label]); return isSent; };
  await render();
  await press("Send", first!);
  assert.deepEqual([head(first!), head(second!), first!.querySelector("textarea")?.value], ["Not sentSend", "Not sentSend", "Say four"]);
  // Send all takes it along already.
  state.sending = state.waiting.map((answer) => answer.id);
  await render();
  const isIdle = (card: HTMLElement): boolean => card.querySelector<HTMLButtonElement>(".lock-request-state button")!.disabled && card.querySelector(".lock-request-answer")!.hasAttribute("inert");
  assert.deepEqual([isIdle(first!), isIdle(second!)], [true, true]);
  state.sending = [];
  // Pressed while the paper still takes the other pick.
  isSent = true;
  state.saving = new Promise(() => undefined);
  await render();
  await press("Apply this change", first!);
  await press("Send", first!);
  assert.deepEqual(sent, [["Keep as it is:\n\nSay four", "Keep as it is"], ["Allow this change", "Allow this change"]]);
  await unmount();
});

test("a comment on words a request stands for stays, under it; the lock in their line is on it; its words are not the paper's", async () => {
  const comment: ChatComment = { id: "c", to: "main", text: "Which hours?", createdAt: "", place: { kind: "artifact", artifactId: "paper", name: "Meeting", version: 1, passage: passage("free slot") } };
  const other: ArtifactLock = { id: "other", setAt: "", passage: passage("slot") };
  const { host, read, unmount } = await mount([{ id: "line", setAt: "", passage: passage("It takes about three hours"), asks: [asks("a", "three", "two")] }, other], [comment]);
  assert.equal(read()[1], "Change locked text?");
  assert.match(read()[2]!, /Which hours\?/);
  assert.equal(host.querySelectorAll(".lock-request-head > .text-lock").length, 1);
  const commented = [...host.querySelectorAll(".comparison .commented-text")];
  assert.deepEqual(commented.map((mark) => [mark.textContent, mark.closest("[role]")?.getAttribute("role")]), [["free slot", "deletion"]]);
  const area = host.querySelector<HTMLElement>(".artifact-text")!;
  const select = (from: Node, to: Node): unknown => { window.getSelection()!.setBaseAndExtent(from, 0, to, 1); return selectedText(area, window.getSelection()); };
  const words = host.querySelectorAll(".comparison [data-at]");
  assert.equal(select(words[0]!, words[1]!), undefined);
  await unmount();
});

test("a long comparison opens whole in a window with the same answer: applying closes it, declining stays with the field", async () => {
  const { offsetHeight } = Object.getOwnPropertyDescriptors(HTMLElement.prototype);
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 900 });
  const { host, state, press, unmount } = await mount([whole]);
  const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
  try {
    [...host.querySelectorAll<HTMLElement>("button")].find(({ textContent }) => textContent === "Open full comparison")!.focus();
    await press("Open full comparison");
    assert.match(dialog()!.textContent!, /Change locked text\?Meeting/);
    await press("Decline", dialog()!);
    assert.ok(document.activeElement === dialog()!.querySelector("textarea"));
    await press("Apply this change", dialog()!);
    assert.deepEqual([dialog(), state.waiting.map(({ text }) => text), host.querySelector("[aria-pressed=true]")?.textContent], [null, ["Allow this change"], "Apply this change"]);
    assert.equal(document.activeElement?.textContent, "Open full comparison", "the focus is back where the window was opened");
  } finally {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight!);
    await unmount();
  }
});

test("Send of a request takes what she is dictating of what she would change", async () => {
  const fakes = installFakes(READY);
  const { host, state, press, unmount } = await mount([whole]);
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  const sent: string[] = [];
  state.send = async ({ comment }) => { sent.push(comment!.text); return true; };
  await settle();
  const [first] = host.querySelectorAll<HTMLElement>(".lock-request");
  await press("Decline", first!);
  await act(async () => first!.querySelector<HTMLButtonElement>("[data-testid=composer-dictation-start]")!.click());
  await settle();
  await press("Send", first!);
  await settle();
  assert.deepEqual(sent, []);
  await act(async () => fakes.transcribe[0]!.resolve({ text: "Only one hour", language: "en" }));
  await settle();
  assert.deepEqual(sent, ["Keep as it is:\n\nOnly one hour"]);
  await unmount();
});
