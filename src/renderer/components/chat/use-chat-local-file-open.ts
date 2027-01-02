import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { FILE_EDITOR_LABELS } from "../../../shared/fileEditors";
import { fileBasename, filePreviewKindForPath } from "../../../shared/filePreview";
import type {
  LocalFileOpenAction,
  OpenLocalFileResult,
  RepoFileOpenAction
} from "../../../shared/types";
import { t } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import type { FileLinkRef } from "../content/local-file-link";
import type { ChatAttachmentOpenItem, ViewerPicture } from "../files/file-panel-context";
import type { PictureViewerState } from "../files/use-picture-viewer";

export function useChatLocalFileOpen(props: {
  conversationId: string;
  repoFileOpenAction: RepoFileOpenAction | null | undefined;
  /** Shows a local file in the chat's side panel; none in a window that has no such panel: there she is asked where it opens. */
  openInPanel?: (ref: FileLinkRef) => void;
  /** Opens a verified attachment in the chat's side panel (file or image). */
  beginFileAttachmentOpen?: () => number;
  openFileAttachmentInPanel?: (target: {
    path: string;
    displayTitle?: string;
    returnThreadRootId?: string;
    conversationId?: string;
    requestToken?: number;
  }) => void;
  /** Shows a picture over the window: an attached one, or a file of this computer. */
  pictures: Pick<PictureViewerState, "openAttachment" | "openFile">;
}): {
  chooserFileRef: FileLinkRef | null;
  chooserOpen: boolean;
  chooseLocalFileOpenAction: (action: RepoFileOpenAction) => Promise<void>;
  handleLocalFileChooserOpenChange: (open: boolean) => void;
  localFileLinkContext: {
    conversationId: string;
    requestOpenFile: (ref: FileLinkRef) => void;
  };
  requestOpenAttachment: (item: ChatAttachmentOpenItem, explicitAction?: RepoFileOpenAction) => Promise<void>;
  openFileOutside: (ref: FileLinkRef, action: LocalFileOpenAction) => Promise<OpenLocalFileResult | undefined>;
  /** The viewer's Open in… menu, which offers no side panel. */
  openPictureIn: (picture: ViewerPicture, action: RepoFileOpenAction) => void;
  resetLocalFileChooser: () => void;
} {
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chooserFileRef, setChooserFileRef] = useState<FileLinkRef | null>(null);
  const mountedRef = useRef(true);
  const conversationIdRef = useRef(props.conversationId);
  conversationIdRef.current = props.conversationId;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const openLocalFileReference = useCallback(async (
    ref: FileLinkRef,
    action: LocalFileOpenAction
  ): Promise<OpenLocalFileResult | undefined> => {
    try {
      const result = await window.consensus.openLocalFile({
        conversationId: props.conversationId,
        path: ref.path,
        line: ref.line,
        column: ref.column,
        action
      });
      if (result.fallbackMessage) {
        toast.info(result.fallbackMessage);
      }
      if (ref.line && !result.lineNavigationSupported && action !== "reveal") {
        const app = action === "open" ? t("The default app") : FILE_EDITOR_LABELS[action];
        toast.info(t("Opened {path}. {app} cannot jump to line {line}.", { path: result.absolutePath, app, line: ref.line }));
      }
      return result;
    } catch (error) {
      toast.error((error instanceof Error && cleanIpcError(error)) || "Could not open the file.");
      return undefined;
    }
  }, [props.conversationId]);

  /** An explicit open from the panel's Open in… menu. */
  const openFileOutside = useCallback(
    (ref: FileLinkRef, action: LocalFileOpenAction) => openLocalFileReference(ref, action),
    [openLocalFileReference]
  );

  const requestOpenFile = useCallback((ref: FileLinkRef) => {
    const startedConversationId = props.conversationId;
    void window.consensus.inspectLocalFile({
      conversationId: startedConversationId,
      path: ref.path,
      line: ref.line,
      column: ref.column
    }).then((inspection) => {
      if (!mountedRef.current || conversationIdRef.current !== startedConversationId) {
        return;
      }
      const nextRef: FileLinkRef = {
        ...ref,
        absolutePath: inspection.absolutePath,
        insideWorkspace: inspection.insideWorkspace
      };
      const preference = props.repoFileOpenAction;
      const previewKind = filePreviewKindForPath(inspection.absolutePath);
      if (previewKind === "image" && (!preference || preference === "panel")) {
        props.pictures.openFile(inspection.absolutePath, fileBasename(inspection.absolutePath));
        return;
      }
      const panelCannotShow = previewKind === "unsupported";
      const { openInPanel } = props;
      if (preference === "panel") {
        // Opening a file in the panel changes nothing on disk (edits are the
        // User's own, typed there), so a supported file anywhere opens there
        // without asking (the User, 2026-12-04; editable anywhere since 2026-12-08).
        if (!panelCannotShow && openInPanel) {
          openInPanel(nextRef);
          return;
        }
        // Unsupported kinds (spreadsheets, archives, installers) always ask
        // once rather than launching an OS app silently.
        setChooserFileRef({ ...nextRef, panelCannotShow, hasNoPanel: !openInPanel });
        setChooserOpen(true);
        return;
      }
      if (inspection.insideWorkspace && preference) {
        void openLocalFileReference(nextRef, preference);
        return;
      }
      setChooserFileRef({ ...nextRef, panelCannotShow, hasNoPanel: !openInPanel });
      setChooserOpen(true);
    }).catch((error) => {
      if (!mountedRef.current || conversationIdRef.current !== startedConversationId) {
        return;
      }
      toast.error((error instanceof Error && cleanIpcError(error)) || "Could not inspect the file.");
    });
  }, [openLocalFileReference, props.conversationId, props.openInPanel, props.pictures.openFile, props.repoFileOpenAction]);

  const requestOpenAttachment = useCallback(async (
    item: ChatAttachmentOpenItem,
    explicitAction?: RepoFileOpenAction
  ): Promise<void> => {
    const startedConversationId = props.conversationId;
    const action = explicitAction ?? props.repoFileOpenAction ?? null;
    // An option of a question is picked in the viewer, wherever her pictures open.
    if (item.kind === "image" && (!action || action === "panel" || (item.choice && !explicitAction))) {
      props.pictures.openAttachment(item);
      return;
    }
    const panelCannotShow = item.kind === "file" && filePreviewKindForPath(item.filename) === "unsupported";
    const hasNoPanel = item.kind === "file" && !props.openFileAttachmentInPanel;

    if (!action || (action === "panel" && (panelCannotShow || hasNoPanel))) {
      setChooserFileRef({
        path: item.filename,
        insideWorkspace: true,
        returnThreadRootId: item.returnThreadRootId,
        panelCannotShow,
        hasNoPanel,
        attachment: item
      });
      setChooserOpen(true);
      return;
    }

    if (action === "panel") {
      const requestToken = props.beginFileAttachmentOpen?.();
      try {
        const resolved = await window.consensus.resolveChatAttachmentPath({
          conversationId: startedConversationId,
          attachmentId: item.attachmentId
        });
        if (!mountedRef.current || conversationIdRef.current !== startedConversationId) return;
        props.openFileAttachmentInPanel?.({
          path: resolved.localPath,
          displayTitle: item.filename,
          returnThreadRootId: item.returnThreadRootId,
          conversationId: startedConversationId,
          requestToken
        });
      } catch (error) {
        if (!mountedRef.current || conversationIdRef.current !== startedConversationId) return;
        toast.error((error instanceof Error && cleanIpcError(error)) || "Could not open the file.");
      }
      return;
    }

    try {
      const resolved = await window.consensus.resolveChatAttachmentPath({
        conversationId: startedConversationId,
        attachmentId: item.attachmentId
      });
      if (!mountedRef.current || conversationIdRef.current !== startedConversationId) return;
      await openLocalFileReference({ path: resolved.localPath }, action);
    } catch (error) {
      if (!mountedRef.current || conversationIdRef.current !== startedConversationId) return;
      toast.error((error instanceof Error && cleanIpcError(error)) || "Could not open the file.");
    }
  }, [
    openLocalFileReference,
    props.beginFileAttachmentOpen,
    props.conversationId,
    props.openFileAttachmentInPanel,
    props.pictures.openAttachment,
    props.repoFileOpenAction
  ]);

  const openPictureIn = useCallback((picture: ViewerPicture, action: RepoFileOpenAction): void => {
    if (!picture.path) void requestOpenAttachment({ attachmentId: picture.id, kind: "image", filename: picture.filename }, action);
    else if (action !== "panel") void openLocalFileReference({ path: picture.path }, action);
  }, [openLocalFileReference, requestOpenAttachment]);

  const chooseLocalFileOpenAction = useCallback(async (action: RepoFileOpenAction): Promise<void> => {
    const ref = chooserFileRef;
    setChooserOpen(false);
    if (!ref) {
      return;
    }
    if (ref.attachment) {
      await requestOpenAttachment(ref.attachment, action);
      return;
    }
    if (action === "panel") {
      props.openInPanel?.(ref);
      return;
    }
    await openLocalFileReference(ref, action);
  }, [chooserFileRef, openLocalFileReference, props.openInPanel, requestOpenAttachment]);

  const handleLocalFileChooserOpenChange = useCallback((open: boolean): void => {
    setChooserOpen(open);
  }, []);

  const resetLocalFileChooser = useCallback(() => {
    setChooserOpen(false);
    setChooserFileRef(null);
  }, []);

  const localFileLinkContext = useMemo(() => ({
    conversationId: props.conversationId,
    requestOpenFile
  }), [props.conversationId, requestOpenFile]);

  return {
    chooserFileRef,
    chooserOpen,
    chooseLocalFileOpenAction,
    handleLocalFileChooserOpenChange,
    localFileLinkContext,
    requestOpenAttachment,
    openFileOutside,
    openPictureIn,
    resetLocalFileChooser
  };
}
