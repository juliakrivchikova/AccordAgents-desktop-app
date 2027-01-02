import { useState } from "react";
import { toast } from "sonner";

import { TASK_FILES_CHAT, type TaskRecord } from "../../../../shared/tasks";
import type { AttachedInputs, ChatAttachment, ChatParticipant } from "../../../../shared/types";
import { tasksRequest } from "../use-tasks";

/** The first message of a chat started from the board: the task as the
 *  User wrote it, and its id, so the main session works on this task (and
 *  gives it on with app_chat_delegate_task's taskId). */
export function taskStartMessage(task: Pick<TaskRecord, "id" | "title" | "notes" | "links" | "papers" | "labels" | "checklist">): string {
  const lines = [task.title];
  const kind = [task.labels.type ? `Type: ${task.labels.type}.` : "", task.labels.priority ? `Priority: ${task.labels.priority}.` : ""].filter(Boolean).join(" ");
  if (kind) lines.push("", kind);
  if (task.notes.trim()) lines.push("", task.notes.trim());
  // What she put on its checklist before it started: the task goes to Done
  // only once every item is ticked (shared/taskChecklist.ts).
  if (task.checklist?.length) {
    lines.push("", "Checklist (tick each item with app_tasks_update as you do it; the task cannot go to Done while one is open):",
      ...task.checklist.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`));
  }
  if (task.links.length) lines.push("", "Links:", ...task.links.map((link) => `- [${link.label}](${link.url})`));
  if (task.papers?.length) lines.push("", "Papers:", ...task.papers.map((paper) => `- [${paper.name}](#artifact:${paper.artifactId})`));
  lines.push("", `This is task ${task.id} on the board.`);
  return lines.join("\n");
}

/** What is attached to its description, as the first message takes it: that chat's own files from then on. `read`: what was read of them. */
async function taskInputs({ attached }: Pick<TaskRecord, "attached">, read: Map<string, string>): Promise<AttachedInputs> {
  const input = async <F extends ChatAttachment>({ id, filename, mimeType }: F): Promise<Pick<F, "filename" | "mimeType"> & { dataBase64: string }> => {
    const dataBase64 = read.get(id) ?? (await window.consensus.readChatAttachment({ conversationId: TASK_FILES_CHAT, attachmentId: id })).dataBase64;
    read.set(id, dataBase64);
    return { filename, mimeType, dataBase64 };
  };
  const [imageAttachments, fileAttachments] = await Promise.all([Promise.all((attached?.imageAttachments ?? []).map(input)), Promise.all((attached?.fileAttachments ?? []).map(input))]);
  return { ...(imageAttachments.length ? { imageAttachments } : {}), ...(fileAttachments.length ? { fileAttachments } : {}) };
}

interface StartFailure {
  why: string;
  /** The task's chat by then. */
  chat: string | undefined;
}

/**
 * Start (the User's concept, decided 2026-12-01): a new chat in the task's
 * project with her default main session, as New chat makes one; the task
 * gets that chat, its main session as assignee and the first open column;
 * the task is the chat's first message; the main window shows the chat.
 */
async function startTask(task: TaskRecord): Promise<StartFailure | undefined> {
  const runId = crypto.randomUUID();
  let conversationId: string | undefined;
  let chat = task.conversationId;
  const read = new Map<string, string>();
  try {
    // A file that cannot be read stops it while the task is as it was.
    await taskInputs(task, read);
    const created = await window.consensus.createChatConversation({
      runId, title: task.title, repoPath: task.project || undefined, skipDefaultParticipants: true, participants: []
    });
    conversationId = created.conversation.id;
    const mainId = created.conversation.metadata.mainSessionParticipantId;
    const participants = Array.isArray(created.conversation.metadata.participants) ? created.conversation.metadata.participants as ChatParticipant[] : [];
    const main = participants.find((member) => member.id === mainId);
    const linked = await tasksRequest<TaskRecord>({
      action: "update", requestId: crypto.randomUUID(), taskId: task.id, chat: conversationId, startOpen: true,
      ...(main ? { assignee: { participantId: main.id, handle: main.handle } } : {})
    });
    if (!linked.ok) {
      // Nothing was said in it yet: the chat goes to the archive, as a New
      // chat whose first message failed does.
      await window.consensus.setChatArchived({ conversationId, archived: true, onlyIfEmpty: true }).catch(() => undefined);
      return { why: linked.error.message, chat };
    }
    chat = conversationId;
    // As the server has it now: what was written just before Start is in it.
    await window.consensus.sendChatMessage({ conversationId, runId, content: taskStartMessage(linked.value), ...await taskInputs(linked.value, read) });
    await window.consensus.openTaskChat({ conversationId });
    return undefined;
  } catch (caught) {
    // The chat was made but its message never went: it leaves with nothing in it.
    if (conversationId) await window.consensus.setChatArchived({ conversationId, archived: true, onlyIfEmpty: true }).catch(() => undefined);
    return { why: caught instanceof Error ? caught.message : String(caught), chat };
  }
}

/** Start as pressed on a task, until its chat changes. */
interface PressedStart {
  /** The task's chat when it was pressed; once it failed, the one the task was left with. */
  chat: string | undefined;
  failed?: string;
}

export interface TaskStart {
  running: boolean;
  /** Why the last press failed. */
  failed?: string;
}

/** Start pressed on the board's tasks. The board holds it, not the task's
 *  panel: a task closed and opened again must not offer a second chat while
 *  its first is being made, nor before the task shows it. A failure of a
 *  task no longer open is said aside. */
export function useTaskStarts(isOpen: (taskId: string) => boolean, reload: () => void) {
  const [pressed, setPressed] = useState<ReadonlyMap<string, PressedStart>>(new Map());
  const start = async (task: TaskRecord): Promise<void> => {
    const now = (state: PressedStart): void => setPressed((current) => new Map(current).set(task.id, state));
    now({ chat: task.conversationId });
    const failure = await startTask(task);
    if (failure) {
      now({ chat: failure.chat, failed: failure.why });
      if (!isOpen(task.id)) toast.error(`Could not start "${task.title}": ${failure.why}`);
    }
    reload();
  };
  const startOf = (task: TaskRecord): TaskStart => {
    const last = pressed.get(task.id);
    if (!last || last.chat !== task.conversationId) return { running: false };
    return last.failed === undefined ? { running: true } : { running: false, failed: last.failed };
  };
  return { startOf, start };
}
