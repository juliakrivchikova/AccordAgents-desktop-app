import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { compareWhole } from "../../../shared/documentComparison";
import { documentText, passageOf } from "../../../shared/documentText";
import type { ArtifactFile, ArtifactLock, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import type { ArtifactLocking } from "./artifact-locks";
import { ArtifactText } from "./artifact-text";
import { PaperFilesContext } from "./paper-picture";

const BEFORE = "The window:\n\n![Window](window.png)";
const CONTENT = `${BEFORE}\n\n*Its caption.*\n\n![Window](window.png)\n\n\`\`\`decision\nid: q\nquestion: Which one?\noption: A | One | ![A](window.png)\noption: B | Two | ![B](window.png)\n\`\`\``;
const { text } = documentText(CONTENT);
const second = text.lastIndexOf("Window");
const file = { id: "file", filename: "window.png", mimeType: "image/png", width: 800, height: 600 } as ArtifactFile;
const main = { id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } } as ChatCommentsView["members"][number];
const lockOn = (from: number, to: number): ArtifactLock => ({ id: "lock", setAt: "2027-01-02T00:00:00.000Z", passage: passageOf(text, from, to)! });

test("a picture of a paper is commented on and approved from the menu on it, each by its own place", async () => {
  Object.assign(window, { consensus: { chatImagePreviewUrl: async () => "preview:" } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const [locked, unlocked]: unknown[][] = [[], []];
  const locking: ArtifactLocking = {
    lock: async ({ from, to }) => locked.push([from, to]) > 0, unlock: async (what) => unlocked.push(what) > 0, seen: () => undefined
  };
  const show = ({ locks = [], isReading, isBeside }: { locks?: ArtifactLock[]; isReading?: boolean; isBeside?: boolean } = {}) => act(async () => {
    const nothing = async (): Promise<void> => undefined;
    const view = {
      conversationId: "chat", members: [main], recipient: () => main, waiting: [], sent: [], signs: () => [], keepsAnswers: () => false,
      save: nothing, remove: nothing, send: nothing
    } as unknown as ChatCommentsView;
    const detail = { summary: { id: "paper", conversationId: "chat", name: "Plan", owner: "main", headVersion: 2 }, version: { version: 2, versionEventId: "v2", content: CONTENT }, locks, files: [file] } as unknown as PublishedArtifactReadResult;
    root.render(<TooltipProvider><ChatCommentsContext.Provider value={view}><PaperFilesContext.Provider value={{ conversationId: "chat", files: [file] }}>
      <ArtifactText detail={detail} changes={[]} locking={isReading ? { seen: () => undefined } : locking} beside={isBeside ? { id: "version:1", content: BEFORE, rows: compareWhole(BEFORE, CONTENT).rows } : undefined} />
    </PaperFilesContext.Provider></ChatCommentsContext.Provider></TooltipProvider>);
  });
  const menus = () => [...host.querySelectorAll(".commentable-picture")].map((picture) => [...picture.querySelectorAll<HTMLButtonElement>(".text-selection-menu button")]);
  const names = () => menus().map((buttons) => buttons.map((button) => button.textContent!.trim()));
  const press = (button: HTMLElement | undefined, detail = 1) => act(async () => { button!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); });
  const inDialog = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find((button) => button.textContent === name);
  try {
    await show();
    assert.deepEqual(names(), [["Comment", "Approve & lock"], ["Comment", "Approve & lock"]], "those of a question have no menu");
    await press(menus()[1]![1]);
    await press(menus()[1]![0]);
    const box = host.querySelector(".comment-box")!;
    assert.deepEqual([...host.querySelectorAll(".commentable-picture")].map((picture) => picture.compareDocumentPosition(box) === Node.DOCUMENT_POSITION_FOLLOWING), [true, true], "the comment stands under the second one");
    assert.deepEqual(locked, [[second, second + "Window".length]], "the second of two that name the same file, without its neighbours");

    await show({ locks: [lockOn(second, second + 6)] });
    assert.deepEqual(names(), [["Comment", "Approve & lock"], ["Comment", "Unlock"]]);
    await press(menus()[1]![1], 2);
    assert.equal(document.querySelector("[role=dialog]"), null, "the second press of a double click is not for the button that came in its place");
    await press(menus()[1]![1]);
    assert.match(document.querySelector("[role=dialog]")!.textContent!, /Unlock this picture\?/);
    await press(inDialog("Unlock"));
    assert.deepEqual(unlocked, [{ versionEventId: "v2", from: second, to: second + 6 }]);

    // Locked with the words around it.
    await show({ locks: [lockOn(0, text.length)] });
    assert.deepEqual(names().at(-1), ["Comment", "Unlock"]);

    await show({ isReading: true });
    assert.deepEqual(names(), [["Comment"], ["Comment"]]);

    await show({ isBeside: true });
    const before = host.querySelectorAll('[data-apart="before"] .commentable-picture .text-selection-menu button');
    assert.deepEqual([...before].map((button) => button.textContent!.trim()), ["Comment"], "the earlier text is not locked from here");
  } finally {
    await act(async () => { root.unmount(); host.remove(); });
  }
});
