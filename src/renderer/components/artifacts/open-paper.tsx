import { useCallback, useContext, useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";

import type { TaskPaper } from "../../../shared/taskPapers";
import { leaveByLink } from "../chat/chat-reading-place";
import { artifactErrorText } from "./artifact-error-banner";
import { ArtifactsContext, PaperLinkContext, type ArtifactFocus, type ArtifactsContextValue } from "./artifacts-context";

/** A link or a card names only the paper, not its chat. */
type PaperPlace = Pick<TaskPaper, "artifactId"> & { conversationId?: string };

/** Opens a paper beside the chat that is shown, or, from the board or of another chat, in its own chat; one whose chat
 *  cannot be found says why. A `focus` is a place in a paper of this chat. `wanted`: still, once its chat is found. */
export async function openPaper(artifacts: ArtifactsContextValue | undefined, { artifactId, conversationId }: PaperPlace, focus?: ArtifactFocus, wanted = () => true): Promise<void> {
  if (artifacts && (focus || artifacts.byId.has(artifactId))) return artifacts.openArtifact(artifactId, focus);
  const chat = conversationId ? { ok: true as const, value: conversationId } : await window.consensus.artifactChat(artifactId);
  if (!wanted()) return;
  if (!chat.ok) return void toast.error(artifactErrorText(chat.error));
  leaveByLink(chat.value);
  await window.consensus.openTaskChat({ conversationId: chat.value, artifactId });
}

/** The last press on any paper of this window. */
let lastPress = 0;

export function useOpenPaper(): (paper: PaperPlace, focus?: ArtifactFocus) => void {
  const shown = useContext(ArtifactsContext);
  const artifacts = useRef(shown);
  artifacts.current = shown;
  // The server may be slow to say: by then another paper was pressed, or what this one was pressed on is gone.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);
  return useCallback((paper, focus) => {
    const press = ++lastPress;
    void openPaper(artifacts.current, paper, focus, () => press === lastPress && !gone.current);
  }, []);
}

/** Around what links to papers: a chat, the paper or the task beside it, a task on the board. */
export const PaperLinks = ({ children }: { children: ReactNode }): JSX.Element => {
  const open = useOpenPaper();
  const openLinked = useCallback((artifactId: string) => open({ artifactId }), [open]);
  return <PaperLinkContext.Provider value={openLinked}>{children}</PaperLinkContext.Provider>;
};
