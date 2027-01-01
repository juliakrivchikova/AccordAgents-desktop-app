import { useContext } from "react";

import type { TaskPaper } from "../../../shared/taskPapers";
import type { TaskRecord } from "../../../shared/tasks";
import { ArtifactsContext, type ArtifactFocus, type ArtifactsContextValue } from "../artifacts/artifacts-context";
import { tasksRequest } from "./use-tasks";

/** `taskId`: a task it is attached to, which knows its chat. A card names only that. */
type PaperPlace = Pick<TaskPaper, "artifactId"> & { conversationId?: string; taskId?: string };

/** Opens a paper beside the chat that is shown, there at `focus`, or, from the board or of another chat, in its own chat. */
export async function openPaper(artifacts: ArtifactsContextValue | undefined, { artifactId, conversationId, taskId }: PaperPlace, focus?: ArtifactFocus): Promise<void> {
  if (artifacts?.byId.has(artifactId)) return artifacts.openArtifact(artifactId, focus);
  const task = taskId && !conversationId ? await tasksRequest<TaskRecord>({ action: "read", taskId }) : undefined;
  const chatId = conversationId ?? (task?.ok ? task.value.papers?.find((paper) => paper.artifactId === artifactId)?.conversationId : undefined);
  if (chatId) await window.consensus.openTaskChat({ conversationId: chatId, artifactId });
  else artifacts?.openArtifact(artifactId, focus);
}

export function useOpenPaper(): (paper: PaperPlace, focus?: ArtifactFocus) => void {
  const artifacts = useContext(ArtifactsContext);
  return (paper, focus) => void openPaper(artifacts, paper, focus);
}
