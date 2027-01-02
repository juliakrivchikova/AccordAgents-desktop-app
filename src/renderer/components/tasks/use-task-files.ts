import { TASK_FILES_CHAT, type TaskRecord } from "../../../shared/tasks";
import { useAttachedFiles, type AttachedFiles } from "../chat/use-attached-files";
import type { TaskFilesChange } from "./use-tasks";

/** The files of a task's description in the form that changes it: those it has, among those added. */
export function useTaskFiles({ attached: had }: Pick<TaskRecord, "attached">): Pick<AttachedFiles, "files" | "isReady"> & { change?: TaskFilesChange } {
  const { files, attached, detached, isReady } = useAttachedFiles({ conversationId: TASK_FILES_CHAT, attached: had });
  const change = { ...(attached ? { inputs: attached } : {}), ...(detached.length ? { detached } : {}) };
  return { files, isReady, ...(attached || detached.length ? { change } : {}) };
}
