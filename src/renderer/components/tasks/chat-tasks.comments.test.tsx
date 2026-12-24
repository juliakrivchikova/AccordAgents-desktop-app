import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type TaskRecord } from "../../../shared/tasks";
import { shownComments } from "./task-comments";
import { TaskView } from "./task-view";
import { noop, bridge, board, summary, drew } from "./chat-tasks.test-helpers";

test("the User comments under a task and answers a comment, sees whom one did not reach, and takes a subscriber off", async () => {
  const asked: Array<Record<string, unknown>> = [];
  let reloads = 0;
  bridge.consensus = {
    tasksRequest: async (request: Record<string, unknown>) => {
      asked.push(request);
      if (request.action === "project-members") return { ok: true, value: { members: [] } };
      return { ok: true, value: {} };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop
  };
  const record: TaskRecord = {
    ...summary("Release 1.12", { assignee: drew, commentCount: 1 }), notes: "", history: [],
    subscribers: [{ conversationId: "chat-2", participantId: "p-rel", handle: "rel", chatTitle: "Release", at: "2026-12-02T10:00:00.000Z", by: "@rel", columns: ["In review", "Done"], comments: "replies" }],
    comments: [{
      id: "c-1", taskId: "Release 1.12", seq: 1, at: "2026-12-02T10:00:00.000Z", by: "@rel", chat: { id: "chat-2", title: "Release" },
      body: "Don't release the version, I'll release it myself.", chain: 0,
      deliveries: [{ handle: "drew", conversationId: "chat-1", participantId: "p-drew", outcome: "not-delivered", reason: "its chat is archived" }]
    }]
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => {
    root.render(<TooltipProvider><TaskView task={record} board={board} update={async () => undefined} rewrite={async () => undefined} reload={() => { reloads += 1; }} /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const type = async (text: string): Promise<void> => {
    const box = host.querySelector<HTMLTextAreaElement>("[data-testid=task-comment-form] textarea")!;
    await domAct(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const send = async (): Promise<void> => {
    await domAct(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=task-comment-send]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    const comment = host.querySelector("[data-testid=task-comment]")!;
    assert.match(comment.textContent ?? "", /@relRelease.*Don't release the version/);
    assert.equal(host.querySelector("[data-testid=task-comment-problem]")?.textContent, "Did not reach @drew: its chat is archived.");
    await type("Agreed: Drew stops at the build.");
    await send();
    const sent = asked.filter((request) => request.action === "comment");
    assert.deepEqual(sent.map((request) => [request.taskId, request.body, request.replyTo]), [["Release 1.12", "Agreed: Drew stops at the build.", undefined]]);
    assert.equal(typeof sent[0]!.requestId, "string");
    assert.equal(reloads, 1);
    // An answer to the comment names it.
    await domAct(async () => { comment.querySelector<HTMLButtonElement>("button[aria-label=Reply]")!.click(); });
    assert.match(host.querySelector(".task-comment-replying")?.textContent ?? "", /Replying to @rel/);
    await type("OK.").then(send);
    assert.equal(asked.filter((request) => request.action === "comment").at(-1)!.replyTo, "c-1");
    // Who, its chat in plain words, under them what wakes it (the User, 2026-12-03).
    assert.deepEqual([...host.querySelector("[data-testid=task-subscriber]")!.children].map((child) => child.textContent).slice(0, 3),
      ["@rel", "Release", "In review, Done · replies to its comments"]);
    // A subscriber taken off from the task.
    await domAct(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=task-subscriber] button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(asked.filter((request) => request.action === "subscribe"),
      [{ action: "subscribe", taskId: "Release 1.12", on: false, member: { conversationId: "chat-2", participantId: "p-rel" } }]);
  } finally {
    await domAct(async () => { root.unmount(); });
    host.remove();
  }
});

test("a comment draft whose answer was lost is sent again as the same comment; a changed draft is a new one", async () => {
  const asked: Array<Record<string, unknown>> = [];
  let answers = [{ ok: false, error: { code: "server_unavailable", message: "Your server did not answer." } }, { ok: true, value: {} }, { ok: true, value: {} }];
  bridge.consensus = {
    tasksRequest: async (request: Record<string, unknown>) => {
      if (request.action === "project-members") return { ok: true, value: { members: [] } };
      asked.push(request);
      const [next, ...rest] = answers;
      answers = rest;
      return next ?? { ok: true, value: {} };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop
  };
  const record: TaskRecord = { ...summary("Release 1.12", { assignee: drew }), notes: "", history: [], subscribers: [], comments: [] };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => {
    root.render(<TooltipProvider><TaskView task={record} board={board} update={async () => undefined} rewrite={async () => undefined} reload={noop} /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const type = async (text: string): Promise<void> => {
    const box = host.querySelector<HTMLTextAreaElement>("[data-testid=task-comment-form] textarea")!;
    await domAct(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const send = async (): Promise<void> => {
    await domAct(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=task-comment-send]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    await type("Hold the release.");
    await send();
    assert.equal(host.querySelector("[data-testid=task-comment-form] .task-error")?.textContent, "Your server did not answer.");
    await send();
    assert.equal(asked[1]!.requestId, asked[0]!.requestId, "the same draft, the same comment");
    await type("Hold the release until Friday.");
    await send();
    assert.notEqual(asked[2]!.requestId, asked[1]!.requestId, "an edited draft is another comment");
  } finally {
    await domAct(async () => { root.unmount(); });
    host.remove();
  }
});

test("older comments join the newest ones only without a gap: a comment made since does not hide the one in between", () => {
  const comment = (seq: number) => ({ id: `c-${seq}`, taskId: "t", seq, at: "2026-12-02T10:00:00.000Z", by: "User", body: `#${seq}`, chain: 0, deliveries: [] });
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => comment(from + index));
  assert.deepEqual(shownComments(range(6, 15), range(16, 25)).map((item) => item.seq), range(6, 25).map((item) => item.seq));
  // #26 came: the newest are 17..26; the older page 6..15 waits until #16 is read.
  assert.deepEqual(shownComments(range(6, 15), range(17, 26)).map((item) => item.seq), range(17, 26).map((item) => item.seq));
  assert.deepEqual(shownComments(range(6, 16), range(17, 26)).map((item) => item.seq), range(6, 26).map((item) => item.seq));
  assert.deepEqual(shownComments([], []), []);
});
