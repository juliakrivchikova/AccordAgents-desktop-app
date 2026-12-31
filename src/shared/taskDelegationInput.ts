import { SESSIONS_TASK_GIVEN_TITLE_MAX_CHARS, shortenAtWord } from "./mainSessionView";
import { askedChecklist } from "./taskChecklist";
import { askedPapers } from "./taskPapers";
import type { ChatAgentMode, ChatProviderKind, ChatReasoningEffort } from "./types";

/** The input of app_chat_delegate_task, read and checked before a member is
 *  added or asked (its contract: appMcpToolContracts/delegationTools.ts). */

/** A chat member's handle: letters, numbers, _ and -, at most 32. */
export const MEMBER_HANDLE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/** What the main session asks for when it gives a new member a task
 *  (app_chat_delegate_task). */
export interface ChatTaskDelegationInput {
  /** Left out only for a new member User asked to add without a task: it
   *  joins the chat and waits (the User, 2026-12-18). */
  task?: string;
  /** Its short title (sessionsTaskTitle), as given. */
  title?: string;
  start?: "clean" | "fork";
  handle?: string;
  /** Where it runs: "computer" or one of the User's machines (name or id). */
  place?: string;
  kind?: ChatProviderKind;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  agentMode?: ChatAgentMode;
  /** The rights asked for, as given: what is left out is the main
   *  session's own. */
  permissions?: Record<string, unknown>;
  reason?: string;
  /** Who does it: "new" (a new member, the default), a member of the chat
   *  by handle, or "self" (the main session itself). */
  assignee?: string;
  /** The task's type and priority on the board, by name. */
  type?: string;
  priority?: string;
  /** Rework: the task on the board given again. */
  taskId?: string;
  /** false: no task on the board (a question, a lookup, a one-off check);
   *  the member is asked as app_chat_request_participants asks it. */
  onBoard?: boolean;
  /** A new task's description on the board: what and why in 2 to 3 lines,
   *  written by the main session (the brief stays in the member's chat). */
  description?: string;
  /** Its checklist's items (shared/taskChecklist.ts): a new task's, or, on
   *  a rework, those to add (one already on it is not added twice). */
  checklist?: string[];
  /** Papers attached to it (shared/taskPapers.ts), by artifactId. */
  papers?: string[];
}

/** A delegation that carries a task: every one but a new member added
 *  without a task. */
export type GivenTaskInput = ChatTaskDelegationInput & { task: string };

export function hasTask(input: ChatTaskDelegationInput): input is GivenTaskInput {
  return Boolean(input.task);
}

export function normalizeTaskDelegation(raw: unknown, promptMaxChars: number): ChatTaskDelegationInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("The delegation must be an object.");
  }
  const record = raw as Record<string, unknown>;
  const member = newMemberFields(record);
  const task = typeof record.task === "string" ? record.task.trim() : "";
  if (!task) {
    return memberWithoutTask(record, member);
  }
  if (task.length > promptMaxChars) {
    throw new Error(`The task exceeds ${promptMaxChars} characters; it is rejected, not truncated.`);
  }
  const assignee = typeof record.assignee === "string" ? record.assignee.trim().replace(/^@/, "") : "";
  if (assignee && assignee !== "new" && assignee !== "self" && !MEMBER_HANDLE_PATTERN.test(assignee)) {
    throw new Error("assignee is \"new\", \"self\" or a member's handle.");
  }
  const taskId = trimmedText(record.taskId);
  if (taskId && !/^[A-Za-z0-9-]{8,64}$/.test(taskId)) {
    throw new Error("taskId is a task's id from app_tasks_list.");
  }
  if (record.onBoard !== undefined && typeof record.onBoard !== "boolean") {
    throw new Error("onBoard is true or false.");
  }
  const onBoard = record.onBoard !== false;
  if (!onBoard && taskId) {
    throw new Error("A task given again (taskId) is on the board: leave onBoard out.");
  }
  if (!onBoard && assignee === "self") {
    throw new Error("Nothing to give yourself off the board: just do the work.");
  }
  const description = trimmedText(record.description);
  if (description && description.length > DELEGATION_DESCRIPTION_MAX_CHARS) {
    throw new Error(`description is what and why in 2 to 3 lines, at most ${DELEGATION_DESCRIPTION_MAX_CHARS} characters; the full brief goes in task.`);
  }
  // Checked before a member is added or asked, in the server's own words.
  const checklist = record.checklist === undefined || record.checklist === null ? [] : askedChecklist(record.checklist);
  if (typeof checklist === "string") throw new Error(checklist);
  if (!onBoard && checklist.length) {
    throw new Error("A checklist is a task's: off the board (onBoard false) there is none. Leave onBoard out, or the checklist.");
  }
  const papers = record.papers === undefined || record.papers === null ? [] : askedPapers(record.papers);
  if (typeof papers === "string") throw new Error(papers);
  if (!onBoard && papers.length) {
    throw new Error("A paper is attached to a task: off the board (onBoard false) there is none. Leave onBoard out, or name the paper in the task's text.");
  }
  return {
    task,
    ...member,
    ...(assignee && assignee !== "new" ? { assignee } : {}),
    ...(trimmedText(record.type) ? { type: trimmedText(record.type)!.slice(0, 60) } : {}),
    ...(trimmedText(record.priority) ? { priority: trimmedText(record.priority)!.slice(0, 60) } : {}),
    ...(taskId ? { taskId } : {}),
    ...(onBoard ? {} : { onBoard: false }),
    ...(onBoard && description ? { description } : {}),
    ...(checklist.length ? { checklist } : {}),
    ...(papers.length ? { papers } : {})
  };
}

type NewMemberFields = Omit<ChatTaskDelegationInput, "task" | "assignee" | "type" | "priority" | "taskId" | "onBoard" | "description" | "checklist" | "papers">;

const TASK_ONLY_FIELDS = ["taskId", "type", "priority", "description", "checklist", "papers"] as const;

function trimmedText(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

/** Who the new member is and how it runs, as asked: the same with a task or
 *  without one. */
function newMemberFields(record: Record<string, unknown>): NewMemberFields {
  if (record.start !== undefined && record.start !== "clean" && record.start !== "fork") {
    throw new Error("start is \"clean\" or \"fork\".");
  }
  const handle = typeof record.handle === "string" ? record.handle.trim().replace(/^@/, "") : "";
  if (handle && !MEMBER_HANDLE_PATTERN.test(handle)) {
    throw new Error("Member names may use letters, numbers, underscores, and hyphens only (at most 32).");
  }
  const kind = record.kind;
  if (kind !== undefined && kind !== "claude-code" && kind !== "codex-cli" && kind !== "gemini-cli" && kind !== "grok-cli") {
    throw new Error("kind is claude-code, codex-cli, gemini-cli or grok-cli.");
  }
  if (record.permissions !== undefined && record.permissions !== null && (typeof record.permissions !== "object" || Array.isArray(record.permissions))) {
    throw new Error("permissions must be an object.");
  }
  const permissions = record.permissions ? record.permissions as Record<string, unknown> : undefined;
  const title = typeof record.title === "string" ? record.title.replace(/\s+/g, " ").trim() : "";
  const model = trimmedText(record.model);
  const reasoningEffort = trimmedText(record.reasoningEffort);
  const reason = trimmedText(record.reason);
  const place = trimmedText(record.place);
  return {
    ...(title ? { title: shortenAtWord(title, SESSIONS_TASK_GIVEN_TITLE_MAX_CHARS) } : {}),
    ...(record.start === "fork" || record.start === "clean" ? { start: record.start } : {}),
    ...(handle ? { handle } : {}),
    ...(place ? { place: place.slice(0, 200) } : {}),
    ...(kind ? { kind: kind as ChatProviderKind } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort: reasoningEffort as ChatReasoningEffort } : {}),
    ...(record.agentMode === "plan" || record.agentMode === "default" || record.agentMode === "auto" ? { agentMode: record.agentMode } : {}),
    ...(permissions ? { permissions } : {}),
    ...(reason ? { reason: reason.slice(0, 500) } : {})
  };
}

/** A new member User asked to add without a task (the User, 2026-12-18,
 *  replacing "a new member comes in with a task" of 2026-12-06): it joins
 *  the chat and waits for her or the main session. Anything that belongs to
 *  a task means the task itself was left out by mistake. A fork copies this
 *  conversation as it is now, which only a task given now makes use of. */
function memberWithoutTask(record: Record<string, unknown>, member: NewMemberFields): ChatTaskDelegationInput {
  const assignee = typeof record.assignee === "string" ? record.assignee.trim().replace(/^@/, "") : "";
  const taskFields = TASK_ONLY_FIELDS.filter((field) => record[field] !== undefined && record[field] !== null && record[field] !== "");
  if ((assignee && assignee !== "new") || taskFields.length > 0) {
    const named = [...(assignee && assignee !== "new" ? ["assignee"] : []), ...taskFields].join(", ");
    throw new Error(`The delegation needs a task: ${named} belong${taskFields.length + (assignee && assignee !== "new" ? 1 : 0) === 1 ? "s" : ""} to one. Only a new member User asked to add without a task goes without it.`);
  }
  if (member.start === "fork") {
    throw new Error("A fork copies this conversation for a task given now: give it its task, or leave start out to add a member without one.");
  }
  return member;
}

/** A delegated task's description, at most: a few lines, not a brief. */
export const DELEGATION_DESCRIPTION_MAX_CHARS = 1_000;
