import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { toast } from "sonner";

import type { Conversation } from "../../../../shared/types";
import { TaskView } from "../task-view";
import { useTaskRecord } from "../use-tasks";
import { board, openPanel, settle } from "./board-panel.test-helpers";

/** What the User writes or starts in the task's panel is not lost on the way. */

const NOTES = "textarea[aria-label=Description]";
const SAVE = "[data-testid=task-text-form] button[type=submit]";

test("a description being written is saved over other changes of the task, but not unseen over another text", async () => {
  const view = await openPanel();
  try {
    await view.click("[aria-label='Edit description']");
    await view.type(NOTES, "Mine");
    await view.elsewhere({ priority: "minor" });
    await view.click(SAVE);
    assert.equal(view.tasks.get("a")!.notes, "Mine", "another field changed: nothing to ask");

    await view.click("[aria-label='Edit description']");
    await view.type(NOTES, "Mine again");
    await view.elsewhere({ notes: "Theirs" });
    await view.click(SAVE);
    assert.equal(view.tasks.get("a")!.notes, "Theirs", "says so first");
    assert.ok(view.find("[data-testid=task-text-form] [role=alert]"));
    assert.equal(view.find<HTMLTextAreaElement>(NOTES).value, "Mine again");
    await view.click(SAVE);
    assert.equal(view.tasks.get("a")!.notes, "Mine again", "and saves when asked again");
  } finally {
    await view.done();
  }
});

const SidePanelTask = (): JSX.Element | null => {
  const { value, update, rewrite, reload } = useTaskRecord("a");
  return value ? <TaskView task={value} board={board} update={update} rewrite={rewrite} reload={reload} /> : null;
};

test("in the chat's side panel too: a description changed meanwhile is not written over unseen, and the title is saved", async () => {
  const view = await openPanel(<SidePanelTask />);
  try {
    await view.click("[aria-label='Edit title and description']");
    await view.type("input[aria-label=Title]", "My title");
    await view.type(NOTES, "Mine");
    await view.elsewhere({ notes: "Theirs" });
    await view.click(SAVE);
    assert.deepEqual([view.tasks.get("a")!.title, view.tasks.get("a")!.notes], ["My title", "Theirs"]);
    assert.ok(view.find("[data-testid=task-text-form] [role=alert]"));
    const arrive = view.hold();
    await view.click(SAVE);
    assert.ok(view.find<HTMLTextAreaElement>(NOTES).readOnly, "nothing typed on the way is lost");
    await arrive();
    assert.equal(view.tasks.get("a")!.notes, "Mine");

    await view.click("[aria-label='Edit title and description']");
    await view.type("input[aria-label=Title]", "Both");
    await view.type(NOTES, "At once");
    const sent = view.updates();
    await view.click(SAVE);
    assert.equal(view.tasks.get("a")!.notes, "At once");
    assert.equal(view.updates() - sent, 2, "one request for each, none refused");
  } finally {
    await view.done();
  }
});

test("a value typed in a field is saved when another tab is clicked, and typing goes on while one is on its way", async () => {
  const view = await openPanel();
  try {
    await view.openTab("Properties");
    await view.type("input[aria-label=Estimate]", "3 days");
    await view.openTab("Comments");
    assert.equal(view.tasks.get("a")!.fields.estimate, "3 days");

    await view.openTab("Properties");
    const arrive = view.hold();
    await view.type("input[aria-label=Estimate]", "4 days");
    await view.press("input[aria-label=Estimate]", "Enter");
    await view.type("input[aria-label=Estimate]", "4 days ");
    await arrive();
    assert.equal(view.find<HTMLInputElement>("input[aria-label=Estimate]").value, "4 days ", "what is typed since is not put back, be it a space");

    const second = view.hold();
    for (const text of ["5 days", "5 days "]) {
      await view.type("input[aria-label=Estimate]", text);
      await view.press("input[aria-label=Estimate]", "Enter");
    }
    await second();
    await view.elsewhere({ fields: { estimate: "6 days" } });
    assert.equal(view.find<HTMLInputElement>("input[aria-label=Estimate]").value, "6 days", "a stray space does not hide later changes");
    await view.type("input[aria-label=Estimate]", "5 da");

    const { version } = view.tasks.get("a")!;
    const both = view.hold();
    await view.press("input[aria-label=Estimate]", "Enter");
    await view.press("input[aria-label=Estimate]", "Enter");
    await view.type("input[aria-label=Estimate]", "4 days");
    await view.press("input[aria-label=Estimate]", "Enter");
    await both();
    assert.equal(view.tasks.get("a")!.fields.estimate, "4 days", "put back while another value was on its way");
    assert.equal(view.tasks.get("a")!.version, version + 2, "each sent once");
  } finally {
    await view.done();
  }
});

test("another task clicked does not take a comment being written: its tab comes back; an open form with nothing changed is no reason to stay", async () => {
  const view = await openPanel();
  const shown = (): string | undefined => view.find("[data-testid=task-view]").dataset.taskId;
  try {
    await view.openTab("Comments");
    await view.type("textarea[aria-label=Comment]", "Half a thought");
    await view.openTab("Overview");
    await view.click("[data-testid=tasks-board-card][data-task-id=b]");
    assert.equal(shown(), "a");
    assert.equal(document.activeElement?.getAttribute("aria-label"), "Comment");
    assert.equal(view.find("[role=tab][data-state=active]").textContent, "Comments");

    await view.type("textarea[aria-label=Comment]", "");
    await view.openTab("Overview");
    await view.click("[aria-label='Edit description']");
    await view.type(NOTES, "");
    await view.click("[data-testid=tasks-board-card][data-task-id=b]");
    assert.equal(shown(), "a", "a description taken off is a change too");
    await view.type(NOTES, "Old text");
    await view.click("[data-testid=tasks-board-card][data-task-id=b]");
    assert.equal(shown(), "b");
  } finally {
    await view.done();
  }
});

test("a new task opens over the one open, unless its dialog was closed first or text is not saved: that gets the focus back", async () => {
  const view = await openPanel();
  const shown = (): string | undefined => view.find("[data-testid=task-view]").dataset.taskId;
  const inDialog = (selector: string): HTMLElement => document.querySelector<HTMLElement>(`[data-testid=tasks-new-task] ${selector}`)!;
  const create = async (): Promise<void> => {
    await view.click("[data-testid=tasks-board-new]");
    await settle(() => {
      const title = inDialog("input[aria-label=Title]");
      // The dialog keeps the focus once it has moved between its fields.
      inDialog("textarea").focus();
      title.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Another");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(() => inDialog("[data-testid=tasks-new-task-create]").click());
  };
  try {
    await create();
    await settle(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.equal(document.querySelector("[data-testid=tasks-new-task]"), null);
    await settle(view.creates[0]);
    assert.equal(shown(), "a", "nobody waits for it any more");

    await view.openTab("Comments");
    await view.type("textarea[aria-label=Comment]", "Half a thought");
    await create();
    await settle(view.creates[1]);
    assert.equal(document.querySelector("[data-testid=tasks-new-task]"), null);
    assert.equal(shown(), "a");
    assert.equal(document.activeElement?.getAttribute("aria-label"), "Comment");

    await view.type("textarea[aria-label=Comment]", "");
    await create();
    await settle(view.creates[2]);
    assert.equal(shown(), "b");
  } finally {
    await view.done();
  }
});

test("an answer being written keeps its task open, one sent does not; refused, it says so and can be sent again", async () => {
  const view = await openPanel();
  const shown = (): string | undefined => view.find("[data-testid=task-view]").dataset.taskId;
  const ANSWER = "textarea[aria-label='Your answer']";
  const OTHER = ".custom-answer-option input";
  const SUBMIT = ".task-card-actions button:last-child";
  view.chat.read = {
    id: "chat-1", kind: "chat", metadata: {},
    messages: [{ id: "m", role: "participant", participantId: "p", status: "done", content: "Which?", createdAt: "2026-12-02T09:30:00.000Z", metadata: {
      pendingChoice: { id: "c", status: "pending", question: "Which?", options: [{ id: "one", label: "One" }, { id: "two", label: "Two" }] }
    } }] as unknown as Conversation["messages"]
  };
  try {
    await view.elsewhere({
      column: "blocked", conversationId: "chat-1", assignee: { participantId: "p", handle: "nora" }, labels: { column: "Blocked", columnKind: "blocked" },
      live: { state: "waiting", since: "2026-12-02T09:30:00.000Z" }
    });
    await view.click(OTHER);
    await view.type(ANSWER, "Neither");
    await view.click(".chat-choice-option input");
    await view.click(OTHER);
    await view.click("[data-testid=tasks-board-card][data-task-id=b]");
    assert.equal(shown(), "a");
    assert.equal(document.activeElement?.getAttribute("aria-label"), "Your answer");

    await view.click(SUBMIT);
    await view.click("[data-testid=tasks-board-card][data-task-id=b]");
    assert.equal(shown(), "b");
    await settle(() => view.answers[0]!(new Error("Answered elsewhere")));
    const [said] = toast.getToasts().slice(-1);
    assert.match(String(said && "title" in said ? said.title : ""), /Task a.*Answered elsewhere/);
    await view.click("[data-testid=tasks-board-card][data-task-id=a]");
    await view.click(OTHER);
    await view.type(ANSWER, "Neither");
    await view.click(SUBMIT);
    await settle(() => view.answers[1]!(new Error("Answered elsewhere")));
    assert.equal(view.find<HTMLTextAreaElement>(ANSWER).value, "Neither", "still there to send again");
    await view.click(SUBMIT);
    assert.equal(view.answers.length, 3);
  } finally {
    await view.done();
  }
});

test("a task waiting for an answer that cannot be read here says so, with the way to it in the chat", async () => {
  const view = await openPanel();
  try {
    await view.elsewhere({
      column: "blocked", conversationId: "chat-1", assignee: { participantId: "p", handle: "nora" }, labels: { column: "Blocked", columnKind: "blocked" },
      live: { state: "waiting", since: "2026-12-02T09:30:00.000Z" }
    });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 450); }));
    assert.ok(view.find("[data-testid=task-waiting-in-chat] button"));
  } finally {
    await view.done();
  }
});

test("Start stays pressed while its chat is made, whatever is opened meanwhile, and says why it failed until the next press", async () => {
  const view = await openPanel();
  const START = "[data-testid=tasks-board-start]";
  try {
    await view.click(START);
    await view.click("[data-testid=tasks-board-card][data-task-id=b]");
    assert.equal(view.find<HTMLButtonElement>(START).disabled, false, "another task can start");
    await view.click("[data-testid=tasks-board-card][data-task-id=a]");
    assert.equal(view.find<HTMLButtonElement>(START).disabled, true);
    await settle(() => view.chats[0]!(new Error("No connection")));
    assert.equal(view.find<HTMLButtonElement>(START).disabled, false);
    assert.equal(view.find(".tasks-board-agent [role=alert]").textContent, "No connection");
    await view.click(START);
    assert.equal(view.chats.length, 2);
    assert.throws(() => view.find(".tasks-board-agent [role=alert]"));
  } finally {
    await view.done();
  }
});

test("F opens the filter from a picker in focus and leaves the task's type alone; Esc leaves a comment being written", async () => {
  const view = await openPanel();
  try {
    await view.press("[data-testid=task-type]", "f");
    assert.equal(view.tasks.get("a")!.version, 1, "nothing changed");
    assert.ok(document.querySelector("[role=dialog][aria-label=Filter]"));
    assert.equal(document.activeElement?.textContent, "Priority", "on its properties, never on Reset");
    const inMenu = (role: string, name: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>(`[role=dialog] ${role}`)].find((item) => item.textContent === name)!;
    await settle(() => { inMenu("[role=tab]", "Type").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); });
    await settle(() => inMenu("label", "Bug").querySelector("input")!.click());
    await settle(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await view.press("[data-testid=task-type]", "f");
    assert.match(document.querySelector("[role=dialog] [role=tab]:focus")?.textContent ?? "", /^Type/, "on the filter in force");
    await settle(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await view.click("[data-testid=tasks-board-filters-reset]");

    await view.openTab("Comments");
    await view.type("textarea[aria-label=Comment]", "Half a thought");
    await view.press("[data-testid=task-type]", "Escape");
    assert.equal(view.find<HTMLTextAreaElement>("textarea[aria-label=Comment]").value, "Half a thought");
    await view.type("textarea[aria-label=Comment]", "");
    // A tooltip under the focus closes with the same key.
    await act(async () => view.find("[aria-label='Next task']").focus());
    assert.ok(document.querySelector("[data-slot=tooltip-content]"));
    await view.press("[aria-label='Next task']", "Escape");
    // It slides out first.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 200); }));
    assert.throws(() => view.find("[data-testid=tasks-board-drawer]"), "closed, with nothing to lose");
  } finally {
    await view.done();
  }
});

test("a paper linked in a task's description, checklist or comment opens in its own chat, and one that is gone says so", async () => {
  const view = await openPanel();
  const link = (id: string): string => `See [${id}](#artifact:${id})`;
  try {
    await view.elsewhere({
      notes: link("plan"), checklist: [{ id: "i-1", text: link("list"), done: false }], commentCount: 1,
      comments: [{ id: "c-1", taskId: "a", chain: 0, seq: 1, by: "User", at: "2026-12-02T09:00:00.000Z", body: link("gone"), deliveries: [] }]
    });
    await view.click("[data-testid=task-notes] [data-testid=artifact-link]");
    await view.click("[data-testid=task-checklist] [data-testid=artifact-link]");
    assert.deepEqual(view.opened, [{ conversationId: "chat of plan", artifactId: "plan" }, { conversationId: "chat of list", artifactId: "list" }]);
    assert.deepEqual([view.tasks.get("a")!.checklist![0]!.done, view.updates()], [false, 0], "the item is not ticked");
    const said = toast.getHistory().length;
    await view.click("[data-testid=task-comments] [data-testid=artifact-link]");
    assert.equal(view.opened.length, 2);
    assert.equal(toast.getHistory().length, said + 1);
    // A chat the server knows and this computer does not have: from the chat's name, and from a paper attached.
    await view.elsewhere({ conversationId: "elsewhere", papers: [{ artifactId: "far", conversationId: "elsewhere", name: "Far", version: 1 }] });
    await view.click("[data-testid=tasks-board-open-in-chat]");
    await view.openTab("Papers1");
    await view.click("[data-testid=task-paper] button");
    assert.deepEqual([view.opened.length, ...toast.getHistory().slice(said + 1).map((one) => "title" in one && one.title)],
      [2, "Not found: Its chat is not on this computer.", "Not found: Its chat is not on this computer."]);
  } finally {
    await view.done();
  }
});

test("a chat and a member named in a task's text open from it, each by its name as it is now; what nobody can open stays as written", async () => {
  const view = await openPanel();
  const member = (id: string, handle: string, taskTitle?: string) => ({ id, handle, kind: "claude-code" as const, taskTitle });
  view.listed.push(
    { id: "own", title: "Bug Fix", mainSessionId: "m-main", chatParticipants: [member("m-main", "main"), member("m-1", "claude", "Search in papers")] },
    { id: "mock", title: "Mockups, renamed", chatParticipants: [member("m-3", "main")] }, { id: "classic", title: "Old chat", chatParticipants: [member("m-2", "drew")] }
  );
  const text = "In [Mockups](#chat:mock), not [Gone](#chat:gone): @claude, @main, @nobody, a@claude.dev, @claude/cli.";
  try {
    await view.elsewhere({ conversationId: "own", notes: text, checklist: [{ id: "i-1", text: "Ask @claude", done: false }] });
    const notes = view.find("[data-testid=task-notes] .markdown-text");
    assert.equal(notes.textContent, "In Mockups, renamed, not Gone: Search in papers, Bug Fix, @nobody, a@claude.dev, @claude/cli.");
    await settle(() => notes.querySelectorAll("button").forEach((chip) => chip.click()));
    await view.click("[data-testid=task-checklist] [data-testid=chat-member-chip]");
    assert.deepEqual(view.opened, [
      { conversationId: "mock" }, { conversationId: "own", participantId: "m-1" }, { conversationId: "own", participantId: "m-main" }, { conversationId: "own", participantId: "m-1" }
    ]);
    assert.deepEqual([view.tasks.get("a")!.checklist![0]!.done, view.updates()], [false, 0], "the item is not ticked");
    const comment = (seq: number, chat: { id: string }) => ({ id: `c-${seq}`, taskId: "a", chain: 0, seq, by: "@main", chat, at: "2027-01-01T09:00:00.000Z", body: "@main told @claude", deliveries: [] });
    await view.elsewhere({ commentCount: 2, comments: [comment(1, { id: "own" }), comment(2, { id: "mock" })] });
    assert.deepEqual([...view.find("[data-testid=task-comments]").querySelectorAll(".task-comment-body")].map((body) => body.textContent?.trim()),
      ["Bug Fix told Search in papers", "@main told Search in papers"], "another chat's member may mean its own @main");
    await view.elsewhere({ conversationId: "classic", notes: "Ask @drew" });
    await view.click("[data-testid=task-notes] [data-testid=chat-member-chip]");
    assert.deepEqual(view.opened.at(-1), { conversationId: "classic" }, "a classic chat has no sessions");
  } finally {
    await view.done();
  }
});
