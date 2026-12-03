import type { TaskRecord } from "../../../../shared/tasks";
import type { ChatParticipant } from "../../../../shared/types";
import { tasksRequest } from "../use-tasks";

/** The first message of a chat started from the board: the task as the
 *  User wrote it, and its id, so the main session works on this task (and
 *  gives it on with app_chat_delegate_task's taskId). */
export function taskStartMessage(task: Pick<TaskRecord, "id" | "title" | "notes" | "links" | "labels" | "checklist">): string {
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
  lines.push("", `This is task ${task.id} on the board.`);
  return lines.join("\n");
}

/**
 * Start (the User's concept, decided 2026-12-01): a new chat in the task's
 * project with her default main session, as New chat makes one; the task
 * gets that chat, its main session as assignee and the first open column;
 * the task is the chat's first message; the main window shows the chat.
 * Resolves with why it failed, if it did.
 */
export async function startTask(task: TaskRecord): Promise<string | undefined> {
  const runId = crypto.randomUUID();
  let conversationId: string | undefined;
  try {
    const created = await window.consensus.createChatConversation({
      runId, title: task.title, repoPath: task.project || undefined, skipDefaultParticipants: true, participants: []
    });
    conversationId = created.conversation.id;
    const mainId = created.conversation.metadata.mainSessionParticipantId;
    const participants = Array.isArray(created.conversation.metadata.participants) ? created.conversation.metadata.participants as ChatParticipant[] : [];
    const main = participants.find((member) => member.id === mainId);
    const linked = await tasksRequest({
      action: "update", requestId: crypto.randomUUID(), taskId: task.id, chat: conversationId, startOpen: true,
      ...(main ? { assignee: { participantId: main.id, handle: main.handle } } : {})
    });
    if (!linked.ok) {
      // Nothing was said in it yet: the chat goes to the archive, as a New
      // chat whose first message failed does.
      await window.consensus.setChatArchived({ conversationId, archived: true, onlyIfEmpty: true }).catch(() => undefined);
      return linked.error.message;
    }
    await window.consensus.sendChatMessage({ conversationId, runId, content: taskStartMessage(task) });
    await window.consensus.openTaskChat({ conversationId });
    return undefined;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    // The chat was made but its message never went: it leaves with nothing in it.
    if (conversationId) await window.consensus.setChatArchived({ conversationId, archived: true, onlyIfEmpty: true }).catch(() => undefined);
    return message;
  }
}
