import { useContext, useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";

import type { TaskPaper } from "../../../shared/taskPapers";
import { artifactErrorText } from "../artifacts/artifact-error-banner";
import { ArtifactsContext, PaperLinkContext, type ArtifactFocus, type ArtifactsContextValue } from "../artifacts/artifacts-context";

/** A link or a card names only the paper, not its chat. */
type PaperPlace = Pick<TaskPaper, "artifactId"> & { conversationId?: string };

/** Opens a paper beside the chat that is shown, or, from the board or of another chat, in its own chat; one whose chat
 *  cannot be found says why. A `focus` is a place in a paper of this chat. `wanted`: still, once its chat is found. */
export async function openPaper(artifacts: ArtifactsContextValue | undefined, { artifactId, conversationId }: PaperPlace, focus?: ArtifactFocus, wanted = () => true): Promise<void> {
  if (artifacts && (focus || artifacts.byId.has(artifactId))) return artifacts.openArtifact(artifactId, focus);
  const chat = conversationId ? { ok: true as const, value: conversationId } : await window.consensus.artifactChat(artifactId);
  if (!wanted()) return;
  if (chat.ok) await window.consensus.openTaskChat({ conversationId: chat.value, artifactId });
  else toast.error(artifactErrorText(chat.error));
}

export function useOpenPaper(): (paper: PaperPlace, focus?: ArtifactFocus) => void {
  const artifacts = useContext(ArtifactsContext);
  // The server may be slow to say: by then another paper was pressed, or what this one was pressed on is gone.
  const press = useRef(0);
  useEffect(() => () => { press.current += 1; }, []);
  return (paper, focus) => {
    const own = ++press.current;
    void openPaper(artifacts, paper, focus, () => own === press.current);
  };
}

/** Around what is written on a task: a paper it links to opens as an attached one does. */
export const TaskPaperLinks = ({ children }: { children: ReactNode }): JSX.Element => {
  const open = useOpenPaper();
  return <PaperLinkContext.Provider value={(artifactId) => open({ artifactId })}>{children}</PaperLinkContext.Provider>;
};
