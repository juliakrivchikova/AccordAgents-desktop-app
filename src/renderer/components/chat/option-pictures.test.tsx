import assert from "node:assert/strict";
import test from "node:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatImageAttachment, ChatUserQuestion } from "../../../shared/types";
import { ChatFiles } from "../files/chat-files";
import { ChatQuestionBlock } from "./chat-user-question-card";
import { EMPTY_QUESTION_DRAFT, userQuestionDraftAnswers, type QuestionDraft } from "./question-draft";

const picture = (id: string, width = 1600, height = 900): ChatImageAttachment =>
  ({ id, filename: `${id}.png`, mimeType: "image/png", sizeBytes: 1, width, height, storageKey: `attachments/${id}.png`, createdAt: "2027-01-01T00:00:00.000Z" });
const WHERE: ChatUserQuestion = {
  id: "q1", question: "Where?", multiSelect: false, allowsOther: true,
  options: [{ label: "Bar", description: "Always in sight", picture: picture("bar") }, { label: "No change" }, { label: "Menu", picture: picture("menu") }]
};

/** The question on a card, its pictures opening in the real viewer. */
async function mount(question: ChatUserQuestion) {
  Object.assign(window, { consensus: { chatImagePreviewUrl: async ({ attachmentId }: { attachmentId: string }) => `preview:${attachmentId}` } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let answers = {};
  const Card = (): JSX.Element => {
    const [draft, setDraft] = useState<QuestionDraft>(EMPTY_QUESTION_DRAFT);
    answers = userQuestionDraftAnswers({ questions: [question] }, { q1: draft });
    return <ChatQuestionBlock cardId="card" spokenName="card" conversationId="chat" question={question} draft={draft} submitting={false} onChange={setDraft} />;
  };
  await act(async () => { root.render(<TooltipProvider><ChatFiles conversationId="chat" participants={[]} repoFileOpenAction={undefined}><Card /></ChatFiles></TooltipProvider>); });
  const press = (find: () => Element | null | undefined) => act(async () => { (find() as HTMLElement).click(); });
  const bar = () => document.querySelector("[data-testid=picture-choice]");
  return {
    host, bar, picked: () => answers,
    open: (label: string) => press(() => host.querySelector(`[aria-label="Open ${label}"]`)),
    words: (label: string) => press(() => [...host.querySelectorAll("label")].find(({ textContent }) => textContent?.includes(label))),
    next: () => press(() => document.querySelector("[data-testid=picture-next]")),
    choose: () => press(() => bar()?.querySelector("button")),
    unmount: () => act(async () => { root.unmount(); host.remove(); })
  };
}

test("a press on a picture opens it among the options that have one, and Choose there picks it", async () => {
  const { host, bar, picked, open, words, next, choose, unmount } = await mount(WHERE);
  const list = host.querySelector("[role=radiogroup]")!;
  assert.deepEqual([list.getAttribute("data-tiles"), list.getAttribute("data-count"), host.querySelectorAll(".option-tile").length], ["wide", "2", 2]);
  await open("Bar");
  assert.deepEqual(picked(), {}, "opened, it is not picked");
  assert.match(bar()!.textContent!, /1\.BarAlways in sight1 of 2Choose/);
  assert.match(document.querySelector("[role=dialog]")!.textContent!, /Where\?/);
  await next();
  assert.match(bar()!.textContent!, /3\.Menu2 of 2Choose/);
  await choose();
  assert.deepEqual([picked(), bar()], [{ q1: { selected: ["Menu"] } }, null]);
  await words("Bar");
  assert.deepEqual(picked(), { q1: { selected: ["Bar"] } });
  await open("Bar");
  assert.match(bar()!.textContent!, /Chosen/);
  await choose();
  assert.deepEqual([picked(), bar()], [{ q1: { selected: ["Bar"] } }, null], "chosen, it stays so");
  await unmount();
});

test("of several answers each is added and taken back with the viewer open", async () => {
  const { bar, picked, open, next, choose, unmount } = await mount({ ...WHERE, multiSelect: true });
  await open("Bar");
  await choose();
  await next();
  await choose();
  assert.deepEqual(picked(), { q1: { selected: ["Bar", "Menu"] } });
  assert.match(bar()!.textContent!, /Chosen/);
  await choose();
  assert.deepEqual(picked(), { q1: { selected: ["Bar"] } });
  assert.match(bar()!.textContent!, /Choose/);
  await unmount();
});

test("narrow pictures say so, and a question in words has nothing of it", async () => {
  const narrow = await mount({ ...WHERE, options: [{ label: "Bar", picture: picture("bar", 400, 900) }, { label: "Menu", picture: picture("menu", 400, 900) }] });
  assert.equal(narrow.host.querySelector("[role=radiogroup]")!.getAttribute("data-tiles"), "tall");
  await narrow.unmount();
  const words = await mount({ ...WHERE, options: [{ label: "Bar" }, { label: "Menu" }] });
  assert.equal(words.host.querySelector("[data-tiles], .option-tile"), null);
  await words.unmount();
});
