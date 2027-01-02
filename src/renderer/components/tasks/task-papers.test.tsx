import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type TaskRecord } from "../../../shared/tasks";
import type { ArtifactSummary } from "../../../shared/types";
import { ArtifactsContext, type ArtifactsContextValue } from "../artifacts/artifacts-context";
import { usePapersNow } from "./task-papers";
import { TaskView, type TaskViewProps } from "./task-view";
import type { TaskChange } from "./use-tasks";

/** The papers of a task (the User, 2026-12-30 and 2027-01-02). */

const since = "2026-12-30T10:00:00.000Z";
const record = (papers?: TaskRecord["papers"]): TaskRecord => ({
  id: "task-1", project: "/repo", title: "Export a chat", column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 4,
  createdAt: since, updatedAt: since, createdBy: "@main", updatedBy: "@main", columnAt: since, columnSeq: 1, movedBy: "@main",
  labels: { column: "In progress", columnKind: "working", type: "Feature" }, assignee: { participantId: "p-1", handle: "main" }, notes: "", history: [], checklist: [],
  ...(papers ? { papers } : {})
});
const plan = { artifactId: "plan", conversationId: "chat-1", name: "Plan", version: 3 };
const ofPaper = (signable: boolean, state?: string, status = "published") => ({ paper: { status, signable, ...(state ? { inForce: { version: 1, versionEventId: "v", approval: { state } } } : {}) } }) as Partial<ArtifactSummary>;
const paper = (id: string, patch: Partial<ArtifactSummary> = {}): ArtifactSummary => ({ id, name: `Paper ${id}`, lifecycle: "published", ...patch } as ArtifactSummary);

const Shown = (props: TaskViewProps): JSX.Element => <TaskView {...props} papersNow={usePapersNow(props.task.papers)} />;

async function mounted(t: test.TestContext, papers: TaskRecord["papers"], listed: ArtifactSummary[], context?: ArtifactsContextValue) {
  const [changes, opened]: [TaskChange[], unknown[]] = [[], []];
  const before = window.consensus;
  window.consensus = { ...before, listArtifacts: async () => ({ ok: true, value: listed }), openTaskChat: async (target: unknown) => opened.push(target) > 0 } as unknown as typeof window.consensus;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); window.consensus = before; });
  const update = async (change: TaskChange) => { changes.push(change); return undefined; };
  await act(async () => root.render(
    <TooltipProvider><ArtifactsContext.Provider value={context}><Shown task={record(papers)} board={defaultTaskBoard("/repo")} update={update} rewrite={async () => undefined} reload={() => undefined} /></ArtifactsContext.Provider></TooltipProvider>
  ));
  const openMenu = async (): Promise<string[]> => {
    await act(async () => { host.querySelector("[data-testid=task-attach-paper]")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })); });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    return [...document.querySelectorAll("[role=menuitem]")].map((item) => item.textContent ?? "");
  };
  return { host, changes, opened, openMenu, row: () => host.querySelector("[data-testid=task-paper]")!, rows: () => [...host.querySelectorAll("[data-testid=task-paper]")].map((row) => row.textContent) };
}

test("Attach paper lists the chat's published papers that are not on the task, and marks those that wait for the User", async (t) => {
  const { changes, openMenu } = await mounted(t, [plan], [paper("plan"), paper("a", { openDecisions: 2 }), paper("b"), paper("old", { archivedAt: since }), paper("draft", { lifecycle: "drafting" })]);
  assert.deepEqual(await openMenu(), ["Paper a2 decisions needed", "Paper b"]);
  await act(async () => document.querySelector<HTMLElement>("[role=menuitem]")!.click());
  assert.deepEqual(changes, [{ addPapers: ["a"] }]);
  assert.equal(document.querySelector("[role=menu]"), null);
});

test("with no paper left to attach the menu says so; a task without papers has no list, and attaches one beside its links", async (t) => {
  const none = await mounted(t, undefined, []);
  assert.equal(none.host.querySelector("[data-testid=task-papers]"), null);
  assert.ok(none.host.querySelector("[data-testid=task-links] [data-testid=task-attach-paper]"));
  const { openMenu } = await mounted(t, [plan], [paper("plan")]);
  assert.deepEqual(await openMenu(), []);
  assert.equal(document.querySelector("[role=menu]")!.textContent, "This chat has no other papers.");
});

test("a paper opens beside its own chat, or in that chat's window from the board; its row takes it off", async (t) => {
  const beside: string[] = [];
  const own = await mounted(t, [plan], [], { byId: new Map([["plan", paper("plan")]]), openArtifact: (id) => { beside.push(id); } });
  assert.equal(own.row().textContent, "Paper plan", "by its name now, and nothing of a signature a server of before statuses does not know");
  await act(async () => own.row().querySelector("button")!.click());
  assert.deepEqual([beside, own.opened], [["plan"], []]);
  await act(async () => own.row().querySelector<HTMLElement>("[aria-label='Take the paper off']")!.click());
  assert.deepEqual(own.changes, [{ removePapers: ["plan"] }]);
  const board = await mounted(t, [plan], []);
  await act(async () => board.row().querySelector("button")!.click());
  assert.deepEqual(board.opened, [{ conversationId: "chat-1", artifactId: "plan" }]);
});

test("the list says which papers are signed: what is not comes first, a Draft over a signed version stays signed, and nothing is made up", async (t) => {
  const ids = ["free", "redrafted", "unsigned", "unread", "elsewhere", "first-draft"];
  const papers = ids.map((artifactId) => ({ ...plan, artifactId, name: artifactId, ...(artifactId === "elsewhere" ? { status: "signed" as const, openDecisions: 1 } : {}) }));
  const { rows } = await mounted(t, papers, [
    paper("free", ofPaper(false, "none-required")), paper("redrafted", ofPaper(true, "approved", "draft")), paper("unsigned", { ...ofPaper(true, "partially-signed"), openDecisions: 2 }),
    paper("unread"), paper("first-draft", ofPaper(true, undefined, "draft"))
  ]);
  assert.deepEqual(rows(), [
    "Paper unsigned2 decisions neededNot signed", "Paper unread", "Paper first-draftNot signed", "Paper redraftedSigned", "elsewhere1 decision neededSigned", "Paper freeSignature not needed"
  ]);
});
