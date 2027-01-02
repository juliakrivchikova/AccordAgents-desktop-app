import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskListValue, type TaskRecord, type TasksUpdatedEvent } from "../../../../shared/tasks";
import type { Conversation, ConversationSummary } from "../../../../shared/types";
import { TasksBoardApp } from "./tasks-board-app";

globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback): number => setTimeout(() => callback(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame ??= (handle: number): void => clearTimeout(handle);

export const board = { ...defaultTaskBoard("/work/app"), fields: [{ id: "estimate", name: "Estimate", kind: "text" as const, onCards: false }] };

function record(id: string): TaskRecord {
  return {
    id, project: "/work/app", title: `Task ${id}`, column: "backlog", fields: {}, links: [], version: 1, notes: "Old text", history: [],
    createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", createdBy: "User", updatedBy: "User",
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "User", labels: { column: "Backlog", columnKind: "backlog" }
  };
}

export const settle = (run: () => void = () => undefined): Promise<void> => act(async () => {
  run();
  await new Promise((resolve) => setTimeout(resolve, 30));
});

/** The board with task "a" open, over a server that compares versions as the real one does (hubTasks.ts). */
export async function openPanel(shown = <TasksBoardApp />) {
  const tasks = new Map(["a", "b"].map((id) => [id, record(id)]));
  const listeners: Array<(event: TasksUpdatedEvent) => void> = [];
  const change = (id: string, patch: Partial<TaskRecord>): TaskRecord => {
    const next = { ...tasks.get(id)!, ...patch, version: tasks.get(id)!.version + 1 };
    tasks.set(id, next);
    return next;
  };
  const chats: Array<(error: Error) => void> = [];
  const answers: Array<(error: Error) => void> = [];
  const chat: { read?: Partial<Conversation> } = {};
  const creates: Array<() => void> = [];
  const opened: unknown[] = [];
  const listed: Array<Partial<ConversationSummary>> = [];
  let updates = 0;
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      if (request.action === "projects") return { ok: true, value: { projects: [{ project: "/work/app", open: 2, waiting: 0 }] } };
      if (request.action === "list") return { ok: true, value: { board, tasks: [...tasks.values()], doneTotals: {} } satisfies TaskListValue };
      if (request.action === "read") return { ok: true, value: tasks.get(request.taskId) };
      if (request.action === "create") await new Promise<void>((resolve) => { creates.push(resolve); });
      if (request.action === "create") return { ok: true, value: change("b", { title: request.title }) };
      if (request.action !== "update") return { ok: true, value: {} };
      updates += 1;
      await held;
      const { action: _action, requestId: _request, taskId, baseVersion, ...patch } = request;
      const current = tasks.get(taskId)!;
      if (baseVersion !== undefined && baseVersion !== current.version) return { ok: false, error: { code: "conflict", message: "The task changed.", current } };
      return { ok: true, value: change(taskId, patch as Partial<TaskRecord>) };
    },
    createChatConversation: () => new Promise((_resolve, reject) => { chats.push(reject); }),
    watchTasks: async () => undefined,
    onTasksUpdated: (listener: (event: TasksUpdatedEvent) => void) => { listeners.push(listener); return () => undefined; },
    onTasksBoardTarget: () => () => undefined,
    openConversation: async () => {
      if (!chat.read) throw new Error("No connection");
      return { conversation: { ...chat.read } };
    },
    getSettings: async () => ({ chatParticipantConfigs: [], chatRoleConfigs: [], cliProviderHosts: [] }),
    respondToChatChoice: () => new Promise((_resolve, reject) => { answers.push(reject); }),
    listConversations: async () => [...listed],
    listArtifacts: async () => ({ ok: true, value: [] }),
    artifactChat: async (id: string) => id === "gone" ? { ok: false, error: { code: "not_found", message: "No paper with id gone." } } : { ok: true, value: `chat of ${id}` },
    openTaskChat: async (target: { conversationId: string }) => target.conversationId !== "elsewhere" && opened.push(target) > 0
  };
  /** Changes wait for it on the way to the server. */
  let held: Promise<void> | undefined;
  window.history.replaceState(null, "", "#tasks?project=%2Fwork%2Fapp&task=a");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await settle(() => root.render(<TooltipProvider>{shown}</TooltipProvider>));
  const find = <T extends HTMLElement>(selector: string): T => {
    const found = host.querySelector<T>(selector);
    assert.ok(found, selector);
    return found;
  };
  return {
    tasks, chats, creates, answers, chat, opened, listed, find,
    updates: () => updates,
    /** Changes sent from now on arrive when the function given back is called. */
    hold: (): (() => Promise<void>) => {
      let release = (): void => undefined;
      held = new Promise((resolve) => { release = resolve; });
      return () => settle(release);
    },
    /** Someone else changes the task, and the board hears of it. */
    elsewhere: (patch: Partial<TaskRecord>) => settle(() => { change("a", patch); listeners.forEach((listener) => listener({})); }),
    press: (selector: string, key: string) => settle(() => {
      find(selector).focus();
      find(selector).dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true }));
    }),
    click: (selector: string) => settle(() => find(selector).click()),
    type: (selector: string, text: string) => settle(() => {
      const input = find<HTMLInputElement | HTMLTextAreaElement>(selector);
      input.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }),
    /** As a mouse does it: the tab opens on the press, the focus moves after it. */
    openTab: async (name: string) => {
      const tab = [...host.querySelectorAll<HTMLElement>("[role=tab]")].find((item) => item.textContent === name)!;
      await settle(() => { tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); });
      await settle(() => tab.focus());
    },
    done: async () => { await act(async () => root.unmount()); host.remove(); }
  };
}
