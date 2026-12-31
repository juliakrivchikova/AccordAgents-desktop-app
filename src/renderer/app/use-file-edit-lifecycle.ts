import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { fileBasename as basename } from "../../shared/filePreview";
import type { ArtifactsState } from "../components/artifacts/use-artifacts";
import { fileEditBuffers, type FileEditBuffer } from "../components/files/file-edit-buffers";
import { t } from "../lib/i18n";
import { flushComposerDrafts } from "./composer-draft-store";
import { sealComposerDrafts, unsealComposerDrafts } from "./composer-draft-seal";

/**
 * The file panel's edits across the app's life:
 * - the main process asks the window to save every open file before it closes,
 *   quits or restarts for an update;
 * - edits left unsaved by a crash or a refused save come back at start;
 * - a save that finds the file changed after its panel was closed says so.
 */
export function useFileEditLifecycle(props: {
  conversationId: string | undefined;
  artifacts: ArtifactsState;
  openChat: (conversationId: string) => void;
}): void {
  const pendingOpen = useRef<{ conversationId: string; realPath: string } | undefined>();
  const latest = useRef(props);
  latest.current = props;

  // Before the window closes, the app quits or an update restarts it: open
  // files and unsent composer drafts are written.
  useEffect(() => window.consensus.onFlushFileEdits((requestId) => {
    sealComposerDrafts(requestId);
    void Promise.all([fileEditBuffers.flushAll(), flushComposerDrafts()]).finally(() => window.consensus.fileEditsFlushed(requestId));
  }), []);
  useEffect(() => window.consensus.onFileEditsFlushCancelled(unsealComposerDrafts), []);

  useEffect(() => {
    const open = (buffer: Pick<FileEditBuffer, "conversationId" | "realPath">): void => {
      const current = latest.current;
      if (current.conversationId === buffer.conversationId) {
        current.artifacts.openFile({ path: buffer.realPath });
        return;
      }
      pendingOpen.current = { conversationId: buffer.conversationId, realPath: buffer.realPath };
      current.openChat(buffer.conversationId);
    };

    fileEditBuffers.onBackgroundConflict((buffer) => {
      toast.warning(t("Your edits to {file} are not saved: the file changed on disk.", { file: basename(buffer.realPath) }), {
        duration: Infinity,
        action: { label: t("Open"), onClick: () => open(buffer) }
      });
    });

    let cancelled = false;
    void window.consensus.listUnsavedFileEdits().then((edits) => {
      if (cancelled) return;
      for (const edit of edits) {
        fileEditBuffers.restore(edit);
        toast.info(t("Unsaved edits in {file} from your last session.", { file: basename(edit.realPath) }), {
          duration: Infinity,
          action: { label: t("Open"), onClick: () => open(edit) },
          cancel: { label: t("Discard"), onClick: () => { void fileEditBuffers.discard(edit.realPath); } }
        });
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      fileEditBuffers.onBackgroundConflict(undefined);
    };
  }, []);

  // A file asked for in another chat opens once that chat is shown.
  useEffect(() => {
    const pending = pendingOpen.current;
    if (!pending || pending.conversationId !== props.conversationId) return;
    pendingOpen.current = undefined;
    props.artifacts.openFile({ path: pending.realPath });
  }, [props.conversationId, props.artifacts.openFile]);
}
