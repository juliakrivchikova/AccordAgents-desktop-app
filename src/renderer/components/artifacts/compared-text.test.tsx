import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { selectedText } from "@/components/content/markdown-notes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { documentChanges } from "../../../shared/documentChanges";
import { compareWhole } from "../../../shared/documentComparison";
import { documentText, passageOf } from "../../../shared/documentText";
import { documentWords } from "../../../shared/documentWords";
import type { ArtifactLock, ChatComment, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import { ArtifactText } from "./artifact-text";

const BEFORE = "# Plan\n\nStart at ten.\n\nGone with it.\n\n## Where\n\nIn the office.";
const AFTER = "# Plan\n\nStart at eleven.\n\n## Where\n\nIn the office.\n\nNew here.";
const at = "2027-01-02T00:00:00.000Z";
const passage = (content: string, words: string, last = words) => {
  const { text } = documentText(content);
  return passageOf(text, text.indexOf(words), text.indexOf(last) + last.length)!;
};
const main = { id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } } as ChatCommentsView["members"][number];
const on = (id: string, version: number, content: string, words: string): ChatComment =>
  ({ id, to: "main", text: `about ${id}`, createdAt: at, place: { kind: "artifact", artifactId: "paper", name: "Plan", version, passage: passage(content, words) } });
const lock = (words: string, last: string): ArtifactLock => ({ id: "lock", setAt: at, passage: passage(AFTER, words, last) });
const changes = documentChanges(documentWords(BEFORE), documentWords(AFTER));

test("beside an earlier version each comment stands under its own text, every change has its place, and folded text opens from either side", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = (waiting: ChatComment[], locks: ArtifactLock[] = []) => act(async () => {
    const nothing = async (): Promise<void> => undefined;
    const view = { conversationId: "chat", members: [main], recipient: () => main, waiting, sent: [], signs: () => [], keepsAnswers: () => false, save: nothing, remove: nothing, send: nothing } as unknown as ChatCommentsView;
    const detail = { summary: { id: "paper", conversationId: "chat", name: "Plan", owner: "main", headVersion: 2 }, version: { version: 2, versionEventId: "v2", content: AFTER }, locks } as PublishedArtifactReadResult;
    root.render(<TooltipProvider><ChatCommentsContext.Provider value={view}>
      <ArtifactText detail={detail} changes={changes} beside={{ id: "version:1", content: BEFORE, rows: compareWhole(BEFORE, AFTER).rows }} />
    </ChatCommentsContext.Provider></TooltipProvider>);
  });
  const under = (side: string) => [...host.querySelectorAll(`.compared-under[data-side=${side}]`)].map((cell) => cell.textContent).filter(Boolean);
  const lines = () => [...host.querySelectorAll(".folded-piece")].map((line) => line.textContent);
  try {
    await show([on("old words", 1, BEFORE, "Gone with it"), on("new words", 2, AFTER, "New here")]);
    assert.equal(under("before").length, 1);
    assert.match(under("before")[0]!, /about old words/);
    assert.equal(under("after").length, 1);
    assert.match(under("after")[0]!, /about new words/);
    const stops = new Set([...host.querySelectorAll<HTMLElement>('[data-mark^="change:"]')].map((mark) => mark.dataset.mark));
    assert.equal(stops.size, changes.length, "the arrows stop at each change, one that only took something out too");
    assert.ok(host.querySelector('[data-side="before"] [data-mark="change:1"]')?.textContent?.includes("Gone with it"));

    // A selection is read from the side it is on.
    const area = host.querySelector<HTMLElement>(".artifact-text")!;
    const select = (side: string, words: string) => {
      const leaf = [...host.querySelectorAll(`.comparison-cell[data-side=${side}] [data-at]`)].find((node) => node.textContent?.includes(words))!;
      window.getSelection()!.selectAllChildren(leaf);
      return [selectedText(area, window.getSelection()), selectedText(area, window.getSelection(), "before")].map((found) => found && [found.from, found.to]);
    };
    const [gone, added] = [passage(BEFORE, "Gone with it."), passage(AFTER, "New here.")];
    assert.deepEqual(select("before", "Gone"), [undefined, [gone.from, gone.to]]);
    assert.deepEqual(select("after", "New here"), [[added.from, added.to], undefined]);

    await show([], [lock("Where", "In the office.")]);
    assert.deepEqual(lines(), ["Where1 paragraph", "Where1 paragraph"], "one line on both sides");
    assert.equal(host.querySelectorAll(".text-lock").length, 1, "the earlier text is not locked");
    assert.equal(host.querySelectorAll('.locked-box [data-side="after"]').length, 2, "its words stay in the page for the search");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-side="before"] .folded-piece')!.click());
    assert.deepEqual(lines(), []);
    assert.deepEqual([...host.querySelectorAll<HTMLElement>("[data-lock]")].map((cell) => cell.dataset.lock), ["first", "last"]);
    await act(async () => host.querySelector<HTMLButtonElement>("[aria-label=Collapse]")!.click());
    assert.equal(lines().length, 2);

    await show([on("old office", 1, BEFORE, "In the office")], [lock("Where", "In the office.")]);
    assert.deepEqual(lines(), [], "what waits across from folded text keeps it open");
  } finally {
    await act(async () => { root.unmount(); host.remove(); });
  }
});
