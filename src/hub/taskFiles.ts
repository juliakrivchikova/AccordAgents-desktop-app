import { attachedFiles, attachedOf, attachedTogether, storedAttached, tooMuchAttached } from "../shared/attached";
import type { TaskError, TaskFieldsChange, TaskResult } from "../shared/tasks";
import type { Attached, ChatAttachment } from "../shared/types";
import type { TaskCommentActor } from "./hubTaskComments";
import { quote } from "./memoryRows";
import { rowFiles, type TaskRow } from "./taskRows";

/** What the User attached to tasks and to the comments under them. */

const FILE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The same file, taken in again by a second try, is known by its name and its body. */
const sameFile = ({ filename, hubBlob }: ChatAttachment): string => JSON.stringify([filename, hubBlob?.blobHash ?? null]);

/** What a request attaches, as its retry asks it again. */
export const filesAsked = (attached: unknown): string[] => attachedFiles(storedAttached(attached)).map(sameFile);

export const filesJson = (attached: Attached | undefined): string | null => (attached ? JSON.stringify(attached) : null);

/** The files that come with a comment of the User's; a member's has none. */
export function commentFiles(actor: TaskCommentActor, asked: unknown): { attached?: Attached } | { refused: string } {
  const attached = actor.kind === "owner" ? storedAttached(asked) : undefined;
  const refused = tooMuchAttached(attachedFiles(attached));
  return refused ? { refused } : { ...(attached ? { attached } : {}) };
}

/** The files of a task's description as changed, on the row. */
export function filesChanged(row: TaskRow, change: TaskFieldsChange, actor: TaskCommentActor, note: (text: string) => void): TaskError | undefined {
  if (change.attached === undefined && change.detached === undefined) return undefined;
  if (actor.kind !== "owner") return { code: "access_denied", message: "Only User attaches files to a task." };
  const off = new Set(Array.isArray(change.detached) ? change.detached : []);
  const keeps = (file: ChatAttachment): boolean => !off.has(file.id);
  const { imageAttachments = [], fileAttachments = [] } = rowFiles(row) ?? {};
  const kept = attachedOf(imageAttachments.filter(keeps), fileAttachments.filter(keeps));
  const has = new Set(attachedFiles(kept).map(sameFile));
  const isNew = (file: ChatAttachment): boolean => !has.has(sameFile(file));
  const added = storedAttached(change.attached);
  const next = attachedTogether([kept, attachedOf((added?.imageAttachments ?? []).filter(isNew), (added?.fileAttachments ?? []).filter(isNew))]);
  const refused = tooMuchAttached(attachedFiles(next));
  if (refused) return { code: "invalid_request", message: refused };
  const json = filesJson(next);
  if (json === filesJson(rowFiles(row))) return undefined;
  if (row.version) note("Files changed");
  row.filesJson = json;
  return undefined;
}

interface TaskFilesStore {
  query<T>(sql: string): Promise<T[]>;
}

/** One file by its id: any for the User, one of its project's tasks for a member. */
export async function taskFile({ query }: TaskFilesStore, actor: TaskCommentActor, fileId: unknown): Promise<TaskResult<ChatAttachment>> {
  if (typeof fileId !== "string" || !FILE_ID.test(fileId)) return { ok: false, error: { code: "invalid_request", message: "Name the file by its id." } };
  const held = (table: string): string => `select files_json as filesJson from ${table} where instr(files_json, ${quote(`"id":"${fileId}"`)}) > 0
    ${actor.kind === "member" ? `and project = ${quote(actor.project)}` : ""}`;
  const rows = await query<{ filesJson: string }>(`${held("hub_tasks")} union ${held("hub_task_comments")} limit 5;`);
  const file = rows.flatMap((row) => attachedFiles(rowFiles(row))).find(({ id }) => id === fileId);
  return file ? { ok: true, value: file } : { ok: false, error: { code: "not_found", message: "No task of this project has such a file." } };
}

/** The bodies the files of every task and comment are. */
export async function taskFileHashes({ query }: TaskFilesStore): Promise<string[]> {
  const of = (table: string): string => `select distinct a.value as blobHash from ${table} f, json_tree(f.files_json) a where instr(f.files_json, '"hubBlob"') > 0 and a.key = 'blobHash'`;
  return (await query<{ blobHash: string }>(`${of("hub_tasks")} union ${of("hub_task_comments")};`)).map(({ blobHash }) => blobHash);
}

/** The files of a task and of all its comments, before they go with it. */
export async function filesOfTaskDeleted({ query }: TaskFilesStore, taskId: string): Promise<ChatAttachment[]> {
  const rows = await query<{ filesJson: string }>(`select files_json as filesJson from hub_tasks where id = ${quote(taskId)} and files_json is not null
    union all select files_json as filesJson from hub_task_comments where task_id = ${quote(taskId)} and files_json is not null;`);
  return rows.flatMap((row) => attachedFiles(rowFiles(row)));
}
