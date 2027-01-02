import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactSummary, ChatComment, PaperChat, PaperTab, PaperTabsChange, PaperViewRequest, PaperWindowState, PublishedArtifactReadResult } from "../../../shared/types";
import { isEmptyDraftList, setStoredDraft } from "../../app/composer-draft-store";
import { addPaperStep, lastPaperStep } from "../artifacts/paper-steps";
import { PapersApp } from "./papers-app";

const at = "2027-01-02T00:00:00.000Z";
const names: Record<string, string> = { plan: "Plan", list: "List" };
const summary = (id: string, more: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id, conversationId: "chat", name: names[id]!, owner: "main", contributors: ["user"], labels: [], lifecycle: "published", headVersion: 2, draftRosterRevision: 0, requiredDraftCount: 0, submittedDraftCount: 0,
  createdAt: at, updatedAt: at, approval: { state: "none-required", requiredSigners: [], signedCurrent: [] }, ...more
});
const meta = (version: number) => ({ version, versionEventId: `v${version}`, contentHash: `${version}`.repeat(64), author: "main", createdAt: version > 2 ? new Date().toISOString() : at, signatures: [] });
const comment = (id: string, artifactId: string): ChatComment =>
  ({ id, to: "m", text: `about ${artifactId}`, createdAt: at, place: { kind: "artifact", artifactId, name: names[artifactId]!, version: 2, passage: { from: 0, to: 4, quote: "Text", before: "", after: "" } } });

/** The window with two papers of one chat, and what it asks of the main process. */
async function openWindow(waits: ChatComment[], list: Partial<ArtifactSummary> = {}) {
  const asked = { tabs: [] as PaperTabsChange[], sent: [] as unknown[], views: [] as string[] };
  let tell: (state: PaperWindowState) => void = () => undefined;
  let listed: () => void = () => undefined;
  const stop = (): void => undefined;
  const chat: PaperChat = { id: "chat", title: "Chat", metadata: { chatView: "sessions", mainSessionParticipantId: "m", participants: [{ id: "m", handle: "main", kind: "claude-code" }] as never, waitingComments: waits } };
  const state: PaperWindowState = { tabs: ["plan", "list"].map((artifactId) => ({ conversationId: "chat", artifactId, name: names[artifactId]! })), active: "plan", others: [] };
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener: stop, removeEventListener: stop }), consensus: {
    getPaperWindow: async () => state, onPaperWindow: (hear: typeof tell) => { tell = hear; return stop; }, changePaperTabs: (change: PaperTabsChange) => void asked.tabs.push(change),
    getPaperChat: async () => chat, onPaperChat: () => stop, getSettings: async () => ({}), listConversations: async () => [], onTasksUpdated: () => stop, onFlushFileEdits: () => stop, onFileEditsFlushCancelled: () => stop,
    listArtifacts: async () => ({ ok: true, value: [summary("plan"), summary("list", list)] }), onArtifactsUpdated: (hear: (chat: { conversationId: string }) => void) => { listed = () => hear({ conversationId: "chat" }); return stop; }, listArtifactDrafts: async () => ({ ok: true, value: [] }),
    readArtifact: async ({ artifactId, version = (artifactId === "list" && list.headVersion) || 2 }: { artifactId: string; version?: number }): Promise<{ ok: true; value: PublishedArtifactReadResult }> =>
      ({ ok: true, value: { lifecycle: "published", summary: summary(artifactId, artifactId === "list" ? list : {}), version: { ...meta(version), content: `Text of ${artifactId}, version ${version}.` }, history: [1, 2, 3].map(meta) } }),
    paperView: async ({ artifactId, view }: PaperViewRequest) => void asked.views.push(`${artifactId} ${view}`),
    chatComments: async (request: unknown) => { asked.sent.push(request); return { waiting: [], sent: [] }; }
  } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><PapersApp /></TooltipProvider>));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  const shown = (): HTMLElement => host.querySelector<HTMLElement>(".paper-pane:not([data-hidden])")!;
  return {
    host, asked, shown,
    press: (words: string, within: Element = shown()) => act(async () => { [...within.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent === words || button.ariaLabel === words)!.click(); }),
    select: (active: string, focus?: PaperTab["focus"]) => act(async () => {
      tell({ ...state, active, tabs: state.tabs.map((tab) => (tab.artifactId === active ? { ...tab, focus } : tab)) });
      await new Promise((done) => setTimeout(done, 20));
    }),
    /** A member went on with "list". */
    changes: (more: Partial<ArtifactSummary>) => act(async () => { Object.assign(list, more); listed(); await new Promise((done) => setTimeout(done, 20)); }),
    close: () => act(async () => { root.unmount(); host.remove(); })
  };
}

test("Send all in the window sends what is on the paper on screen, and the rest waits in the chat", async () => {
  const papers = await openWindow([comment("c1", "plan"), comment("c2", "list")]);
  try {
    assert.match(papers.shown().querySelector(".paper-send-bar")!.textContent!, /1 comment/);
    assert.equal(papers.host.querySelectorAll(".paper-tab-dot").length, 2, "each tab says what of hers is not sent");
    await papers.press("Send all");
    const [request] = papers.asked.sent as { action: string; batch?: string }[];
    assert.deepEqual([request?.action, request?.batch], ["send", "plan"]);
  } finally {
    await papers.close();
  }
});

test("the first look at a paper of several versions offers the one before, and its Show changes stays as she left it over another version, in the next window and apart from other papers", async () => {
  let papers = await openWindow([]);
  const changes = (): HTMLInputElement => papers.shown().querySelector('input[aria-label="Show changes"]')!;
  try {
    assert.equal(papers.shown().querySelector(".paper-send-bar"), null, "with nothing to send there is no bar");
    assert.equal(changes().checked, false);
    assert.equal(papers.shown().querySelector(".compared-text"), null);
    await act(async () => changes().click());
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    const sides = ["before", "after"].map((side) => papers.shown().querySelector(`.comparison-cell[data-side=${side}]`)?.textContent);
    assert.deepEqual(sides, ["1−Text of plan, version 1.", "1+Text of plan, version 2."]);
    await papers.select("plan", { seq: 1, place: { version: 1 } });
    await papers.press("Back to v2");
    assert.equal(changes().checked, true, "she looked at v1 meanwhile");
    await papers.select("list");
    assert.equal(changes().checked, false);
    await papers.close();
    papers = await openWindow([]);
    assert.equal(changes().checked, true);
  } finally {
    await papers.close();
  }
});

test("a paper behind another tab asks nothing until it is on screen", async () => {
  const paper = { status: "draft", signable: false, change: { id: "ch", from: "v2", to: "v3", by: "main", at, note: "Reworded" } } as unknown as ArtifactSummary["paper"];
  const papers = await openWindow([], { paper });
  const asks = (): boolean => /This paper has changed/.test(document.body.textContent ?? "");
  try {
    assert.equal(asks(), false);
    assert.ok(papers.host.querySelector('[data-paper-tab="list"] .text-ui-warning'), "its tab says that it waits");
    assert.deepEqual(papers.asked.views, [], "her server hears of what is on screen alone");
    await papers.select("list");
    assert.equal(asks(), true);
    assert.deepEqual(papers.asked.views, ["list reading"]);
  } finally {
    await papers.close();
  }
});

test("a version that came out behind another tab is there when she turns to it, with no question", async () => {
  const inForce = (version: number): Partial<ArtifactSummary> => ({ headVersion: version, paper: { status: "published", signable: false, inForce: { version, versionEventId: `v${version}`, approval: summary("list").approval } } });
  const papers = await openWindow([], inForce(2));
  try {
    assert.deepEqual(papers.asked.tabs.at(-1), { type: "seen", isSeen: true });
    await papers.select("list");
    await papers.select("plan");
    await papers.changes(inForce(3));
    await papers.select("list");
    assert.match(papers.shown().querySelector(".artifact-text")!.textContent!, /version 3/);
    assert.equal(document.querySelector('[role="dialog"], .newer-paper-line'), null);
  } finally {
    await papers.close();
  }
});

test("a link to a version shows it in the tab that holds the paper, once", async () => {
  const papers = await openWindow([]);
  const text = (): string => papers.shown().querySelector(".artifact-text")!.textContent!;
  const link = { seq: 7, place: { version: 1 } };
  try {
    await papers.select("list", link);
    assert.match(text(), /version 1/);
    await papers.press("Back to v2");
    await papers.select("list", { ...link });
    assert.match(text(), /version 2/);
  } finally {
    await papers.close();
  }
});

test("a comment being written in another window is drawn here and leaves the keys where they are", async () => {
  const papers = await openWindow([comment("c1", "plan")]);
  const box = () => papers.shown().querySelector<HTMLTextAreaElement>("textarea");
  try {
    await papers.press("Edit");
    assert.equal(document.activeElement, box());
    await papers.press("Cancel");
    assert.equal(box(), null);
    await act(async () => setStoredDraft<readonly object[]>("comments|files:chat", [{ ...comment("c1", "plan"), editing: "place" }], [], isEmptyDraftList));
    assert.equal(box()?.value, "about plan");
    assert.notEqual(document.activeElement, box());
  } finally {
    await act(async () => setStoredDraft<readonly object[]>("comments|files:chat", [], [], isEmptyDraftList));
    await papers.close();
  }
});

test("what is not taken back in one window is not taken back in another", () => {
  const ended = (what: object): void => void window.dispatchEvent(new StorageEvent("storage", { key: "accordagents.papers.stepsEnded.v1", newValue: JSON.stringify(what) }));
  const last = (): string | undefined => { const step = lastPaperStep("plan"); return step?.kind === "lock" ? step.lockId : undefined; };
  for (const lockId of ["l1", "l2"]) addPaperStep("plan", { kind: "lock", lockId, changed: [lockId] });
  ended({ paperId: "list" });
  ended({ paperId: "plan", locks: ["l3", "l2"] });
  assert.equal(last(), "l1", "its lock was changed there");
  ended({ paperId: "plan" });
  assert.equal(last(), undefined, "signed there");
});
