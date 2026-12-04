import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { filePreviewKindForPath } from "../../../shared/filePreview";
import type {
  LocalFileOpenAction,
  OpenLocalFileResult,
  RepoFileExternalOpenAction,
  RepoFileOpenAction
} from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import type { FileLinkRef } from "../content/local-file-link";

export function useChatLocalFileOpen(props: {
  conversationId: string;
  repoFileOpenAction: RepoFileOpenAction | null | undefined;
  repoFileExternalOpenAction: RepoFileExternalOpenAction | null | undefined;
  setRepoFileOpenPreference: (action: RepoFileOpenAction | null) => Promise<void>;
  setRepoFileExternalOpenPreference: (action: RepoFileExternalOpenAction | null) => Promise<void>;
  /** Shows the file in the chat's side panel. */
  openInPanel: (ref: FileLinkRef) => void;
}): {
  chooserFileRef: FileLinkRef | null;
  chooserOpen: boolean;
  chooseLocalFileOpenAction: (action: RepoFileOpenAction) => Promise<void>;
  handleLocalFileChooserOpenChange: (open: boolean) => void;
  localFileLinkContext: {
    conversationId: string;
    requestOpenFile: (ref: FileLinkRef) => void;
  };
  openFileOutside: (ref: FileLinkRef, action: LocalFileOpenAction) => Promise<OpenLocalFileResult | undefined>;
  resetLocalFileChooser: () => void;
} {
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chooserFileRef, setChooserFileRef] = useState<FileLinkRef | null>(null);
  const externalAction = props.repoFileExternalOpenAction ?? undefined;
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
      if (ref.line && !result.lineNavigationSupported) {
        toast.info(`Opened ${result.absolutePath}. The default app cannot jump to line ${ref.line}.`);
      }
      return result;
    } catch (error) {
      toast.error((error instanceof Error && cleanIpcError(error)) || "Could not open the file.");
      return undefined;
    }
  }, [props.conversationId]);

  /** An explicit open from the panel's own buttons. */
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
        // The panel only shows a file (outside the workspace read-only), so a
        // file anywhere opens there without asking (the User, 2026-12-04).
        if (!panelCannotShow) {
          props.openInPanel(nextRef);
          return;
        }
        // A kind the panel does not show (Excel, an archive, an installer) opens
        // the way the User chose for outside opens, and asks until they chose;
        // outside the workspace an app launch always asks.
        if (inspection.insideWorkspace && externalAction) {
          void openLocalFileReference(nextRef, externalAction);
          return;
        }
      }
      if (inspection.insideWorkspace && preference && preference !== "panel") {
        void openLocalFileReference(nextRef, preference);
        return;
      }
      setChooserFileRef({
        ...nextRef,
        panelCannotShow,
        panelChoiceKept: inspection.insideWorkspace || !preference
      });
      setChooserOpen(true);
    }).catch((error) => {
      if (!mountedRef.current || conversationIdRef.current !== startedConversationId) {
        return;
      }
      toast.error((error instanceof Error && cleanIpcError(error)) || "Could not inspect the file.");
    });
  }, [externalAction, openLocalFileReference, props.conversationId, props.openInPanel, props.repoFileOpenAction]);

  const chooseLocalFileOpenAction = useCallback(async (action: RepoFileOpenAction): Promise<void> => {
    const ref = chooserFileRef;
    setChooserOpen(false);
    if (!ref) {
      return;
    }
    if (action === "panel") {
      props.openInPanel(ref);
      // Read the default now: it may have been set while the chooser was open.
      if (ref.insideWorkspace || !props.repoFileOpenAction) {
        await props.setRepoFileOpenPreference("panel");
      }
      return;
    }
    const result = await openLocalFileReference(ref, action);
    if (!ref.insideWorkspace || result?.action !== action) {
      return;
    }
    if (ref.panelCannotShow && props.repoFileOpenAction === "panel") {
      // Links keep opening in the panel; this choice is for the kinds it cannot show.
      if (action === "open" || action === "intellij-idea") await props.setRepoFileExternalOpenPreference(action);
      return;
    }
    await props.setRepoFileOpenPreference(action);
  }, [chooserFileRef, openLocalFileReference, props.openInPanel, props.repoFileOpenAction, props.setRepoFileExternalOpenPreference, props.setRepoFileOpenPreference]);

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
    openFileOutside,
    resetLocalFileChooser
  };
}
