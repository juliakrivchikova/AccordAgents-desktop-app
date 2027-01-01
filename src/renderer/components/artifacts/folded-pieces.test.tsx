import assert from "node:assert/strict";
import test from "node:test";
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { documentText, passageOf } from "../../../shared/documentText";
import type { ArtifactLock, ChatComment, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import { CHANGE_STOP, useTextStops } from "./artifact-changes";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactText } from "./artifact-text";

const CONTENT = "# Plan\n\nFirst step.\n\n```decision\nid: q\nquestion: Which day?\noption: Friday\noption: Monday\n```\n\nSecond step.\n\n## Later\n\nThe rest.\n\nThe end.";
const { text } = documentText(CONTENT);
const passage = (first: string, last: string) => passageOf(text, text.indexOf(first), text.indexOf(last) + last.length)!;
const lock = (id: string, first: string, last: string): ArtifactLock => ({ id, setAt: "2027-01-01T00:00:00.000Z", passage: passage(first, last) });
const main = { id: "main", handle: "main", name: "Main session", provider: { kind: "claude-code" } } as ChatCommentsView["members"][number];
const comment: ChatComment = { id: "c1", to: "main", text: "All of it?", createdAt: "2027-01-01T00:00:00.000Z", place: { kind: "artifact", artifactId: "paper", name: "Plan", version: 1, passage: passage("The rest", "The rest") } };
const madeDecision = [{ id: "q", question: "Which day?", answer: { option: "Friday", at: "2027-01-01T00:00:00.000Z", messageId: "m1" } }] as PublishedArtifactReadResult["decisions"];

test("approved text is one line that a press or the arrows open, and is not folded while a question or a comment in it waits", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const Paper = ({ detail }: { detail: PublishedArtifactReadResult }): JSX.Element => {
    const body = useRef<HTMLDivElement>(null);
    const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
    const { current, step } = useTextStops(body, CHANGE_STOP);
    const end = text.indexOf("The end");
    return (
      <div ref={body}>
        <button type="button" onClick={() => step(false)}>Next</button>
        <span ref={setSlot} />
        <ArtifactDecisionsContext.Provider value={useArtifactDecisions(detail)}>
          <ArtifactText detail={detail} foldSlot={slot} changes={[{ from: text.indexOf("rest"), to: text.indexOf("rest") + 4 }, { from: end, to: end + 7 }]} currentChange={current} />
        </ArtifactDecisionsContext.Provider>
      </div>
    );
  };
  const show = (locks: ArtifactLock[], { waiting = [], decisions = madeDecision }: { waiting?: ChatComment[]; decisions?: PublishedArtifactReadResult["decisions"] } = {}) => act(async () => {
    const nothing = async (): Promise<void> => undefined;
    const view: ChatCommentsView = { conversationId: "chat", members: [main], recipient: () => main, waiting, sent: [], save: nothing, remove: nothing, send: nothing };
    const detail = { summary: { id: "paper", name: "Plan", owner: "main", headVersion: 1 }, version: { version: 1, versionEventId: "v1", content: CONTENT }, locks, decisions } as PublishedArtifactReadResult;
    root.render(<TooltipProvider><ChatCommentsContext.Provider value={view}><Paper detail={detail} /></ChatCommentsContext.Provider></TooltipProvider>);
  });
  const press = (label: string | RegExp) => act(async () => [...host.querySelectorAll("button")].find((button) => [button.textContent, button.ariaLabel].some((said) => said?.match(label)))!.click());
  const lines = () => [...host.querySelectorAll(".folded-piece")].map((line) => line.textContent);
  const canFold = () => host.querySelectorAll(".is-collapse").length > 0;
  const { scrollIntoView, getBoundingClientRect } = Element.prototype;
  const shown: string[] = [];
  Element.prototype.scrollIntoView = function show() { shown.push(this.textContent!); };
  // All of it is on screen.
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 1);
  const [intro, later] = [lock("intro", "Plan", "Second step."), lock("later", "Later", "The rest.")];
  try {
    await show([intro, later]);
    assert.deepEqual(lines(), ["Plan2 paragraphs", "Later1 paragraph"]);
    assert.equal(host.querySelectorAll(".locked-box").length, 2, "a question she has answered goes into the one line");
    await press("Plan");
    assert.deepEqual([lines(), canFold()], [["Later1 paragraph"], true]);
    // As the search goes from a hit in one to a hit in the other.
    await act(async () => { for (const button of ["[aria-label=Collapse]", ".folded-piece"]) host.querySelector<HTMLButtonElement>(button)!.click(); });
    assert.deepEqual(lines(), ["Plan2 paragraphs"]);
    await press(/^Collapse$/);
    assert.equal(lines().length, 2);

    await press("Next");
    assert.deepEqual([lines(), shown], [["Plan2 paragraphs"], ["rest"]], "the arrow opens the text it goes into");
    await press(/^Collapse$/);

    await show([intro, later], { waiting: [comment] });
    assert.deepEqual([lines(), canFold()], [["Plan2 paragraphs"], false]);
    await press("Expand approved");
    assert.deepEqual(lines(), []);
    await press("Collapse approved");
    assert.deepEqual(lines(), ["Plan2 paragraphs"], "what waits in a text keeps it open");
    await show([intro, later]);
    assert.deepEqual([lines(), canFold()], [["Plan2 paragraphs"], true], "sent and done, it is folded by her alone");

    await show([intro], { decisions: [] });
    assert.deepEqual([lines(), canFold()], [[], false]);
  } finally {
    Object.assign(Element.prototype, { scrollIntoView, getBoundingClientRect });
    await act(async () => { root.unmount(); host.remove(); });
  }
});
