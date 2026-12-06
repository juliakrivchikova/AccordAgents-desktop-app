import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";

import CodeEditor from "./code-editor";

// jsdom lays nothing out; CodeMirror measures through these.
if (typeof window.requestAnimationFrame !== "function") {
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => window.setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = (handle: number): void => window.clearTimeout(handle);
}
const emptyRects = (): DOMRectList => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

async function mount(text: string, diff?: { original: string; changes: "inline" | "gutter" }, filename = "notes.txt") {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const reported: string[] = [];
  const render = (next: string) => act(async () => {
    root.render(<CodeEditor text={next} filename={filename} readOnly={false} onChange={(value) => reported.push(value)} {...diff} />);
  });
  await render(text);
  const view = (): EditorView => EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement)!;
  const type = (lineNumber: number, insert: string) => act(async () => {
    view().dispatch({ changes: { from: view().state.doc.line(lineNumber).to, insert }, userEvent: "input.type" });
  });
  return { host, reported, render, type, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("typing in a CRLF file reports CRLF text", async () => {
  const editor = await mount("one\r\ntwo\r\n");
  await editor.type(1, "!");
  assert.equal(editor.reported.at(-1), "one!\r\ntwo\r\n");
  await editor.unmount();
});

test("a file rewritten on disk as CRLF is saved CRLF after the next keystroke, and the reload itself reports nothing", async () => {
  const editor = await mount("one\ntwo\n");
  await editor.render("one\r\ntwo\r\n");
  assert.deepEqual(editor.reported, [], "a disk update is not typing");
  await editor.type(1, "!");
  assert.equal(editor.reported.at(-1), "one!\r\ntwo\r\n");
  await editor.unmount();
});

test("a mixed file keeps the endings of lines the User did not touch", async () => {
  const editor = await mount("a\r\nb\nc\r\n");
  await editor.type(3, "!");
  assert.equal(editor.reported.at(-1), "a\r\nb\nc!\r\n");
  await editor.unmount();
});

test("Changes shows the removed lines without making them the file's text", async () => {
  const editor = await mount("one\nnew\nthree\n", { original: "one\nold\nthree\n", changes: "inline" });
  assert.ok(editor.host.querySelector(".cm-deletedChunk"), "the removed line is shown");
  await editor.type(1, "!");
  assert.equal(editor.reported.at(-1), "one!\nnew\nthree\n");
  await editor.unmount();
});

test("Edit marks the changed line beside it", async () => {
  const editor = await mount("one\nnew\nthree\n", { original: "one\nold\nthree\n", changes: "gutter" });
  assert.equal(editor.host.querySelectorAll(".cm-change-modified").length, 1);
  assert.equal(editor.host.querySelector(".cm-deletedChunk"), null, "no removed lines in Edit");
  await editor.unmount();
});

test("Edit marks a line added beside a changed one as added, not changed", async () => {
  // The diff takes the new lines as one insertion inside the changed line: one chunk.
  const editor = await mount("  return a * b; // checked\n}\n\nexport const c = 1;\n}\n", { original: "  return a * b;\n}\n", changes: "gutter" });
  assert.equal(editor.host.querySelectorAll(".cm-change-modified").length, 1);
  assert.equal(editor.host.querySelectorAll(".cm-change-added").length, 3);
  await editor.unmount();
});

test("Changes numbers each row as it was and as it is, with its sign", async () => {
  const editor = await mount("a\nnew\nb\nc\nd\ne\nextra\nf\n", { original: "a\nold\nb\nc\nd\ne\nf\n", changes: "inline" });
  const rows = [...editor.host.querySelectorAll(".cm-diff-gutter .cm-gutterElement:not([style*='hidden']) .cm-diff-cells")]
    .map((cells) => [...cells.children].map((cell) => cell.textContent).join("|"));
  assert.deepEqual(rows, ["1|1|", "2||−", "|2|+", "3|3|", "4|4|", "5|5|", "6|6|", "|7|+", "7|8|", "8|9|"]);
  await editor.unmount();
});

test("Changes colors the removed lines in the file's language once it has loaded", async () => {
  const editor = await mount("const a = 2;\n", { original: "const a = 1;\n", changes: "inline" }, "a.js");
  for (let tries = 0; tries < 50 && !editor.host.querySelector(".cm-deletedLine .code-tok-keyword"); tries += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  assert.ok(editor.host.querySelector(".cm-deletedLine .code-tok-keyword"), "the removed line's keyword is colored");
  await editor.unmount();
});

test("Changes labels a fold of unchanged lines with their count, and a click on it opens them", async () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  const editor = await mount([...lines.slice(0, 19), "changed"].join("\n") + "\n", { original: lines.join("\n") + "\n", changes: "inline" });
  const label = editor.host.querySelector(".cm-diff-fold");
  assert.equal(label?.textContent, "16 unchanged lines");
  await act(async () => {
    label?.closest(".cm-gutterElement")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  });
  assert.equal(editor.host.querySelector(".cm-diff-fold"), null, "the fold opened");
  await editor.unmount();
});
