import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { FILE_EDITOR_LABELS } from "../../../shared/fileEditors";
import { filePreviewKindForPath } from "../../../shared/filePreview";
import type {
  LocalFileOpenAction,
  OpenLocalFileResult,
  RepoFileOpenAction
} from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import type { FileLinkRef } from "../content/local-file-link";
import type { ChatAttachmentOpenItem } from "../files/file-panel-context";

export function useChatLocalFileOpen(props: {
  conversationId: string;
  repoFileOpenAction: RepoFileOpenAction | null | undefined;
  /** Shows a local file in the chat's side panel. */
  openInPanel: (ref: FileLinkRef) => void;
  /** Opens a verified attachment in the chat's side panel (file or image). */
  beginFileAttachmentOpen?: () => number;
  openFileAttachmentInPanel?: (target: {
    path: string;
    displayTitle?: string;
    returnThreadRootId?: string;
    conversationId?: string;
    requestToken?: number;
  }) => void;
  openImageAttachmentInPanel?: (target: {
    attachmentId: string;
    filename: string;
    dataUrl: string;
    description?: string;
    returnThreadRootId?: string;
    conversationId?: string;
    requestToken?: number;
  }) => void;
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
        const targetName = action === "open" ? "The default app" : FILE_EDITOR_LABELS[action];
        toast.info(`Opened ${result.absolutePath}. ${targetName} cannot jump to line ${ref.line}.`);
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
      const panelCannotShow = filePreviewKindForPath(inspection.absolutePath) === "unsupported";
      if (preference === "panel") {
        // Opening a file in the panel changes nothing on disk (edits are the
        // User's own, typed there), so a supported file anywhere opens there
        // without asking (the User, 2026-12-04; editable anywhere since 2026-12-08).
        if (!panelCannotShow) {
          props.openInPanel(nextRef);
          return;
        }
        // Unsupported kinds (spreadsheets, archives, installers) always ask
        // once rather than launching an OS app silently.
        setChooserFileRef({ ...nextRef, panelCannotShow: true });
        setChooserOpen(true);
        return;
      }
      if (inspection.insideWorkspace && preference) {
        void openLocalFileReference(nextRef, preference);
        return;
      }
      setChooserFileRef({ ...nextRef, panelCannotShow });
      setChooserOpen(true);
    }).catch((error) => {
      if (!mountedRef.current || conversationIdRef.current !== startedConversationId) {
        return;
      }
      toast.error((error instanceof Error && cleanIpcError(error)) || "Could not inspect the file.");
    });
  }, [openLocalFileReference, props.conversationId, props.openInPanel, props.repoFileOpenAction]);

  const requestOpenAttachment = useCallback(async (
    item: ChatAttachmentOpenItem,
    explicitAction?: RepoFileOpenAction
  ): Promise<void> => {
    const startedConversationId = props.conversationId;
    const action = explicitAction ?? props.repoFileOpenAction ?? null;
    const panelCannotShow = item.kind === "file" && filePreviewKindForPath(item.filename) === "unsupported";

    if (!action || (action === "panel" && panelCannotShow)) {
      setChooserFileRef({
        path: item.filename,
        insideWorkspace: true,
        returnThreadRootId: item.returnThreadRootId,
        panelCannotShow,
        attachment: item
      });
      setChooserOpen(true);
      return;
    }

    if (action === "panel") {
      const requestToken = props.beginFileAttachmentOpen?.();
      try {
        if (item.kind === "image" && props.openImageAttachmentInPanel) {
          let dataUrl = item.dataUrl;
          if (!dataUrl) {
            const result = await window.consensus.readChatAttachment({
              conversationId: startedConversationId,
              attachmentId: item.attachmentId
            });
            if (!mountedRef.current || conversationIdRef.current !== startedConversationId) return;
            dataUrl = `data:${result.attachment.mimeType};base64,${result.dataBase64}`;
          }
          props.openImageAttachmentInPanel({
            attachmentId: item.attachmentId,
            filename: item.filename,
            dataUrl,
            description: item.description,
            returnThreadRootId: item.returnThreadRootId,
            conversationId: startedConversationId,
            requestToken
          });
          return;
        }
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
    props.openImageAttachmentInPanel,
    props.repoFileOpenAction
  ]);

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
      props.openInPanel(ref);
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
    resetLocalFileChooser
  };
}
