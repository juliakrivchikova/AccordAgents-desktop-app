// A paper the User brings to 100% before her eyes asks at once whether she
// signs it (the User, 2027-01-02); one that is there already asks nothing.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { PublishedArtifactReadResult } from "../../../shared/types";
import { SignOffer } from "./sign-offer";

const AT = "2027-01-02T12:00:00.000Z";

const paperOf = (id: string, { draft = false, signers = ["user", "main"], text = "one", signed = false } = {}): PublishedArtifactReadResult => {
  const approval = { state: "unsigned" as const, requiredSigners: signers, signedCurrent: [] };
  const version = { version: 1, versionEventId: `${id} ${text}`, contentHash: text, author: "main", createdAt: AT, signatures: signed ? [{ signer: "user", signedAt: AT }] : [] };
  return {
    lifecycle: "published", history: [version], version: { ...version, content: text },
    summary: {
      id, conversationId: "chat", name: "Plan", owner: "main", contributors: [], labels: [], lifecycle: "published", headVersion: 1, draftRosterRevision: 0,
      requiredDraftCount: 0, submittedDraftCount: 0, createdAt: AT, updatedAt: AT, approval, paper: { status: draft ? "draft" : "published", signable: signers.length > 0 }
    }
  };
};

async function open(first: PublishedArtifactReadResult, isWhole: boolean) {
  const calls: string[] = [];
  const at = { refuses: "" };
  const answer = (name: string, value: unknown) => async ({ version, versionEventId }: { version?: number; versionEventId: string }) => {
    calls.push([name, version, versionEventId].filter(Boolean).join(" "));
    return at.refuses === name ? { ok: false, error: { code: "invalid_request", message: `No ${name}.` } } : { ok: true, value };
  };
  const out = paperOf(first.summary.id);
  Object.defineProperty(window, "consensus", { configurable: true, value: { publishPaper: answer("publish", { ...out, version: { ...out.version, versionEventId: "out" } }), signArtifact: answer("sign", out.summary) } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  /** `begun`: a comment she is writing is all that waits. */
  const show = (detail: PublishedArtifactReadResult, whole: boolean | "begun", isRead = true): Promise<void> => act(async () => root.render(
    <SignOffer detail={detail} progress={{ percent: whole === true ? 100 : 99, left: [], isDone: whole !== false }} isRead={isRead} onDone={() => undefined} />
  ));
  await show(first, isWhole);
  const dialog = (): string | undefined => document.querySelector('[role="dialog"]')?.textContent ?? undefined;
  const press = async (name: string): Promise<void> => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 650)); });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(({ textContent }) => textContent === name)!.click());
  };
  return { calls, at, show, dialog, press, close: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("it is asked as the paper gets to 100% on screen, and not again of the text she said Not now to", async () => {
  const plan = paperOf("p");
  const paper = await open(plan, true);
  await paper.show(plan, "begun");
  await paper.show(plan, true);
  assert.equal(paper.dialog(), undefined, "it was there as she opened it, and she deleted what she began to write");
  await paper.show(plan, false);
  await paper.show(plan, true, false);
  await paper.show(plan, true);
  await paper.show(plan, false);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await paper.show(plan, true);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  assert.equal(paper.dialog(), undefined, "it got there behind another tab, then in a window she did not see");
  await paper.show(plan, false);
  await paper.show(plan, "begun");
  assert.equal(paper.dialog(), undefined);
  await paper.show(plan, true);
  assert.equal(paper.dialog(), "Do you want to sign the full paper?Plan · v1Not nowSign");
  await paper.show(plan, false);
  assert.equal(paper.dialog(), undefined, "something waits again");
  await paper.show(plan, true);
  await paper.press("Not now");
  await paper.show(plan, false);
  await paper.show(plan, true);
  assert.deepEqual([paper.dialog(), paper.calls], [undefined, []]);
  const answered = (option: string): PublishedArtifactReadResult => ({ ...paperOf("p", { text: "two" }), decisions: [{ id: "day", question: "Which day?", answer: { option, at: AT, messageId: "m" } }] });
  await paper.show(paperOf("p", { text: "two" }), true, false);
  await paper.show(answered("Friday"), true);
  await paper.show(answered("Friday"), "begun");
  await paper.show(answered("Friday"), true);
  assert.equal(paper.dialog(), undefined, "she picked another answer and gave it up");
  await paper.show(answered("Saturday"), true);
  await paper.press("Sign");
  assert.deepEqual([paper.calls, paper.dialog()], [["sign 1 p two"], undefined], "another answer applied; before the paper is read again");
  for (const other of [paperOf("q", { signers: [] }), paperOf("r", { signers: ["main", "codex"] }), paperOf("s", { signed: true })]) {
    await paper.show(other, false);
    await paper.show(other, true);
    assert.equal(paper.dialog(), undefined, `${other.summary.id} is not hers to sign`);
  }
  await paper.close();
});

test("a Draft is published and signed by one press; one that is not published is not signed, and the window says why", async () => {
  const draft = paperOf("d", { draft: true });
  const paper = await open(draft, false);
  await paper.show(draft, true);
  assert.equal(paper.dialog(), "Do you want to sign the full paper?Plan · DraftNot nowPublish and sign");
  paper.at.refuses = "publish";
  await paper.press("Publish and sign");
  assert.match(paper.dialog()!, /No publish\./);
  paper.at.refuses = "";
  await paper.press("Publish and sign");
  assert.deepEqual(paper.calls, ["publish d one", "publish d one", "sign 1 out"]);
  await paper.close();
});
