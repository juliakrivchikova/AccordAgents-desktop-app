import { attachedFiles } from "../../../../shared/attached";
import { TASK_FILES_CHAT, type HubTasksRequest, type TaskDeleted, type TaskResult } from "../../../../shared/tasks";
import type { AttachedInputs, ChatAttachment, Given } from "../../../../shared/types";
import type { ChatModules } from "../modules";
import type { ChatAppMcpActor } from "../types";
import { takeAttached } from "./attached";

/** The files the User attaches to tasks and to the comments under them, on this device. A task may have no
 *  chat, so all of them are kept in one folder beside the chats' (TASK_FILES_CHAT); which file is whose the server knows. */
export class TaskFiles {
  /** What a file is never changes: each is asked of the server once. */
  private readonly known = new Map<string, ChatAttachment>();

  constructor(private readonly chat: Pick<ChatModules, "attachments" | "tasks">) {}

  /** Sends the User's request about tasks with what she attached to it taken in. */
  async sent<T>({ inputs, ...asked }: Given<HubTasksRequest>, send: (request: HubTasksRequest) => Promise<TaskResult<T>>): Promise<TaskResult<T>> {
    const request = asked as HubTasksRequest;
    if (!hasAny(inputs) || (request.action !== "comment" && request.action !== "create" && request.action !== "update")) {
      const result = await send(request);
      if (result.ok && request.action === "delete") await this.forget((result.value as TaskDeleted).files ?? []);
      return result;
    }
    let taken: Awaited<ReturnType<typeof takeAttached>>;
    try {
      taken = await takeAttached(this.chat, TASK_FILES_CHAT, inputs);
    } catch (error) {
      return { ok: false, error: { code: "invalid_request", message: error instanceof Error ? error.message : String(error) } };
    }
    const result = await send({ ...request, attached: taken.attached } as HubTasksRequest);
    // Not confirmed is not refused: the server may have them all the same. Had it them from an earlier try, these are not them.
    const isKept = result.ok ? names(result.value, attachedFiles(taken.attached)) : result.error.code === "server_unavailable";
    if (!isKept) await taken.drop("TaskNotChanged", result.ok ? "taken in already" : result.error.message);
    return result;
  }

  async stored(fileId: string, member?: Pick<ChatAppMcpActor, "conversationId" | "participantId">): Promise<ChatAttachment | undefined> {
    const known = member ? undefined : this.known.get(fileId);
    if (known) return known;
    const found = await this.chat.tasks.request<ChatAttachment>({ action: "file", fileId, ...(member ? { conversationId: member.conversationId, participantId: member.participantId } : {}) });
    if (!found?.ok) {
      if (found?.error.code === "server_unavailable") throw new Error(found.error.message);
      return undefined;
    }
    this.known.set(fileId, found.value);
    return found.value;
  }

  private async forget(files: readonly ChatAttachment[]): Promise<void> {
    for (const file of files) {
      this.known.delete(file.id);
      await this.chat.attachments.dropPicture(TASK_FILES_CHAT, file);
    }
  }
}

const hasAny = (inputs: AttachedInputs | undefined): inputs is AttachedInputs => Boolean(inputs?.imageAttachments?.length || inputs?.fileAttachments?.length);

/** Whether the task or the comment as the server keeps it has one of these. */
const names = (kept: unknown, files: readonly ChatAttachment[]): boolean => {
  const ids = new Set(attachedFiles((kept as { attached?: Parameters<typeof attachedFiles>[0] } | undefined)?.attached).map(({ id }) => id));
  return files.some(({ id }) => ids.has(id));
};
