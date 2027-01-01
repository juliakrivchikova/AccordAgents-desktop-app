import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { documentText } from "../../../shared/documentText";
import type { EditedWords, PublishedArtifactReadResult } from "../../../shared/types";
import { withWordsEdited } from "../../../shared/wordsEdit";
import "../files/code-editor.test-helpers";
import { ArtifactText } from "./artifact-text";
import type { PaperEditing } from "./use-words-edit";

const CONTENT = "- A laptop.\n- **Three tasks** for January: how long it takes and who.\n\nThe end.";
const box = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 } as DOMRect;
Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;

/** A paper read in the panel; what is saved becomes its next version, as the app does it. */
function paper(conversationId: string) {
  let content = CONTENT;
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  const saved: EditedWords[] = [];
  const opened: (string | undefined)[] = [];
  let answer: "saved" | "failed" = "saved";
  let held: Promise<void> | undefined;
  const editing: PaperEditing = {
    reword: async (words, onSaved) => {
      saved.push(words);
      await held;
      if (answer !== "saved") return;
      const made = withWordsEdited(content, words);
      assert.ok("content" in made);
      content = made.content;
      onSaved();
      draw();
    },
    openWhole: (at) => { opened.push(at && content.slice(at.from, at.to)); }
  };
  const draw = (): void => root.render(<ArtifactText detail={{ summary: { id: "paper", conversationId, name: "Plan" }, version: { version: 1, content } } as PublishedArtifactReadResult} changes={[]} editing={editing} />);
  const open = () => act(async () => {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    draw();
  });
  const close = () => act(async () => { root.unmount(); host.remove(); });
  const field = () => host.querySelector<HTMLElement>(".edited-words");
  const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click());
  /** Selects these words where they are drawn, as a drag does, and presses Edit. */
  const edit = async (words: string) => {
    const { text } = documentText(content);
    const [from, to] = [text.indexOf(words), text.indexOf(words) + words.length];
    const placeOf = (at: number, isEnd: boolean): [Node, number] => {
      const leaf = [...host.querySelectorAll<HTMLElement>("[data-at]")].filter(({ dataset }) => Number(dataset.at) < at || (!isEnd && Number(dataset.at) === at)).at(-1)!;
      return [leaf.firstChild!, at - Number(leaf.dataset.at)];
    };
    await act(async () => {
      window.getSelection()!.setBaseAndExtent(...placeOf(from, false), ...placeOf(to, true));
      document.dispatchEvent(new Event("pointerup"));
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await press("Edit");
  };
  /** What the browser does as she types: it changes the field, then says so. */
  const type = (from: number, to: number, words: string) => act(async () => {
    const before = field()!.textContent!;
    const walker = document.createTreeWalker(field()!, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode() as Text | null;
    if (first && to <= first.length) first.replaceData(from, to - from, words);
    else field()!.textContent = before.slice(0, from) + words + before.slice(to);
    const at = document.createTreeWalker(field()!, NodeFilter.SHOW_TEXT).nextNode() ?? field()!;
    window.getSelection()!.collapse(at, at === field() ? 0 : from + words.length);
    field()!.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
  const key = (name: string, init: KeyboardEventInit = {}) => act(async () => { field()!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })); });
  const canSave = () => ![...host.querySelectorAll("button")].find((button) => button.textContent === "Save")!.disabled;
  return { open, close, field, press, edit, type, key, canSave, saved, opened, draw, text: () => host.textContent, content: () => content,
    answers: (next: typeof answer) => { answer = next; },
    /** The next save waits for its answer until this is called. */
    waits: () => {
      let give = (): void => undefined;
      held = new Promise((resolve) => { give = resolve; });
      return () => act(async () => { give(); await held; });
    }, becomes: (next: string) => act(async () => { content = next; draw(); }) };
}

test("the words change in their line, as they are drawn, and Enter saves them, but not one that an input method takes", async () => {
  const { open, close, field, edit, type, key, canSave, saved, content, text } = paper("words-type");
  await open();
  await edit("tasks for January");
  assert.equal(field()!.innerHTML, "<strong>tasks</strong> for January");
  assert.match(text()!, /Three tasks for January: how long it takes and who\./, "the line around them stands as it did");
  assert.equal(canSave(), false);
  await type(0, 5, "jobs");
  assert.equal(field()!.innerHTML, "<strong>jobs</strong> for January");
  assert.equal(canSave(), true);
  await key("z", { metaKey: true });
  assert.deepEqual([field()!.textContent, canSave()], ["tasks for January", false]);
  await key("z", { metaKey: true, shiftKey: true });
  await key("Enter", { isComposing: true });
  assert.equal(saved.length, 0);
  await key("Enter");
  assert.equal(content(), CONTENT.replace("tasks", "jobs"));
  assert.equal(field(), null);
  await close();
});

test("what she typed stays until it is saved or given up: refused, another chat, a changed paper", async () => {
  const { open, close, field, edit, type, press, key, answers, waits, becomes, text, content, saved } = paper("words-kept");
  await open();
  await edit("how long it takes");
  await close();
  await open();
  assert.equal(field(), null, "nothing typed, nothing kept");
  await edit("how long it takes");
  await type(0, 17, "when");
  answers("failed");
  await key("Enter");
  assert.deepEqual([field()!.textContent, document.activeElement === field()], ["when", true]);
  // She went on elsewhere while it was asked.
  const composer = document.body.appendChild(document.createElement("textarea"));
  const refused = waits();
  await key("Enter");
  composer.focus();
  await refused();
  assert.deepEqual([field()!.textContent, document.activeElement === composer], ["when", true]);
  composer.remove();
  await close();
  await open();
  assert.equal(field()!.textContent, "when");
  await edit("A laptop.");
  assert.equal(field()!.textContent, "when", "one edit at a time: she comes back to it");
  await becomes(`First.\n\n${CONTENT}`);
  assert.equal(field()!.textContent, "when");
  await becomes(CONTENT.replace("how long it takes", "the days"));
  assert.equal(field(), null);
  assert.match(text()!, /This text has changed in the paper since\. What you wrote is kept\.when/);
  await press("Discard");
  assert.doesNotMatch(text()!, /when/);
  await edit("the days");
  await type(0, 8, "two weeks");
  await becomes(CONTENT.replace("how long it takes", "two weeks"));
  assert.doesNotMatch(text()!, /What you wrote/, "the server took it after all");
  await becomes(CONTENT.replace("how long it takes", "the days"));
  assert.equal(field(), null);
  await edit("the days");
  await type(0, 8, "x");
  await key("Escape");
  assert.deepEqual([field(), content(), saved.length], [null, CONTENT.replace("how long it takes", "the days"), 2]);
  await close();
});

test("each edit begins with its words selected, and what she typed since a save stays", async () => {
  const { open, close, field, edit, type, key, text, answers, waits } = paper("words-again");
  await open();
  await edit("laptop");
  await type(0, 6, "tablet");
  await type(0, 6, "laptop");
  await edit("who");
  const isSelected = () => document.activeElement === field() && window.getSelection()!.toString() === field()!.textContent;
  assert.deepEqual([field()!.textContent, isSelected()], ["who", true], "another place, from an edit that changed nothing");
  await key("z", { metaKey: true });
  assert.equal(field()!.textContent, "who", "what was typed there is not taken back here");
  await type(0, 3, "where");
  await edit("laptop");
  assert.equal(field()!.textContent, "where");
  const answer = waits();
  await key("Enter");
  await close();
  await open();
  await type(0, 5, "where to");
  await answer();
  assert.match(text()!, /What you wrote is kept\.where to/);
  await close();
  answers("saved");
});

test("words of two items are changed in the whole text, selected there", async () => {
  const { open, close, field, edit, opened } = paper("words-whole");
  await open();
  await edit("laptop.\nThree tasks");
  assert.deepEqual([field(), opened], [null, ["laptop.\n- **Three tasks"]]);
  await close();
});
