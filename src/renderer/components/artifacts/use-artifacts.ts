import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ArtifactSummary } from "../../../shared/types";
import {
  closeChatSlotPanelIf,
  getChatSlotPanel,
  getLastSelectedArtifactId,
  isArtifactsSlotKind,
  setChatSlotPanel,
  setLastSelectedArtifactId,
  subscribeChatSlotPanels,
  touchChatSlotPanel,
  type PersistedChatSlotPanel
} from "../chat/chat-right-panel-store";
import type { ArtifactFocus, ArtifactsContextValue } from "./artifacts-context";

/** A local file the panel shows (a link from a local member's message). */
export interface PanelFileTarget {
  kind: "file";
  path: string;
  /** Original attachment filename when showing a chat attachment stored under an internal ID. */
  displayTitle?: string;
  line?: number;
  column?: number;
  /** Opened from this thread: the panel offers to go back to it. */
  returnThreadRootId?: string;
  /** Opened from the changes of this reply: the panel shows them (Changes)
   *  and steps through the reply's other files. */
  changesOf?: string;
}

/** The files a member's reply changed, one under another (its card's Review). */
export interface PanelChangesTarget {
  kind: "changes";
  messageId: string;
  returnThreadRootId?: string;
}

/** An image attached to a message. */
export interface PanelAttachmentTarget {
  kind: "attachment";
  attachmentId: string;
  filename: string;
  dataUrl: string;
  description?: string;
  returnThreadRootId?: string;
}

/** An open of a document, new for every click (`seq`): the place it asks
 *  for, if any. An open without one leaves the document as it is and stops
 *  an earlier open's wait for a draft. */
export interface ArtifactFocusRequest {
  artifactId: string;
  seq: number;
  place?: ArtifactFocus;
}

/** The chat's project folder as a tree, or a file opened from it in its place. */
export interface PanelProjectTarget {
  kind: "project";
  path?: string;
  line?: number;
  column?: number;
  returnThreadRootId?: undefined;
}

/** The chat's browser. */
export interface PanelBrowserTarget {
  kind: "browser";
  returnThreadRootId?: undefined;
}

/** What the side panel shows instead of artifacts. One thing at a time. */
export type PanelFileLikeTarget = PanelFileTarget | PanelAttachmentTarget | PanelChangesTarget | PanelProjectTarget | PanelBrowserTarget;

export interface ArtifactsState {
  artifacts: ArtifactSummary[];
  /** True while the current chat's artifact list has not finished its first fetch. */
  loading?: boolean;
  context: ArtifactsContextValue;
  panelOpen: boolean;
  selectedId?: string;
  /** The last open of the selected document. */
  focus?: ArtifactFocusRequest;
  /** Transient sequence incremented when the user clicks + to create a new artifact. */
  createRequest?: number;
  /** True the first time the panel takes an open, so a panel drawn again
   *  later (back from Settings) does not land there again. */
  takeFocus: (seq: number) => boolean;
  /** Set while the panel shows a file or an attachment instead of artifacts. */
  fileTarget?: PanelFileLikeTarget;
  openPanel: () => void;
  openCreateArtifact: () => void;
  closePanel: () => void;
  openArtifact: (artifactId: string, focus?: ArtifactFocus) => void;
  beginFileOpen: () => number;
  openFile: (target: Omit<PanelFileTarget, "kind"> & { conversationId?: string; requestToken?: number }) => void;
  openAttachment: (target: Omit<PanelAttachmentTarget, "kind"> & { conversationId?: string; requestToken?: number }) => void;
  openChanges: (target: Omit<PanelChangesTarget, "kind">) => void;
  /** The project tree (no path), or a file of it shown in its place. */
  openProjectFiles: (target?: Omit<PanelProjectTarget, "kind" | "returnThreadRootId">) => void;
  openBrowser: () => void;
  selectArtifact: (artifactId: string | undefined) => void;
  refresh: () => Promise<void>;
}

const EMPTY_ARTIFACTS: ArtifactSummary[] = [];

export function useArtifacts(conversationId: string | undefined): ArtifactsState {
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const [artifactsState, setArtifactsState] = useState<{
    conversationId: string | undefined;
    items: ArtifactSummary[];
    loaded: boolean;
  }>({
    conversationId,
    items: EMPTY_ARTIFACTS,
    loaded: !conversationId
  });
  const artifacts = artifactsState.conversationId === conversationId ? artifactsState.items : EMPTY_ARTIFACTS;
  const loading = Boolean(conversationId) && !(artifactsState.conversationId === conversationId && artifactsState.loaded);
  const slot = useSyncExternalStore(
    subscribeChatSlotPanels,
    () => getChatSlotPanel(conversationId)
  );
  useEffect(() => {
    touchChatSlotPanel(conversationId);
  }, [conversationId]);
  const panelOpen = Boolean(slot && isArtifactsSlotKind(slot));
  const selectedId = slot?.kind === "artifacts" ? slot.selectedId : undefined;
  const fileTarget = useMemo<PanelFileLikeTarget | undefined>(() => {
    if (slot?.kind === "file") {
      return {
        kind: "file",
        path: slot.path,
        ...(slot.displayTitle ? { displayTitle: slot.displayTitle } : {}),
        ...(slot.line !== undefined ? { line: slot.line } : {}),
        ...(slot.column !== undefined ? { column: slot.column } : {}),
        ...(slot.returnThreadRootId ? { returnThreadRootId: slot.returnThreadRootId } : {}),
        ...(slot.changesOf ? { changesOf: slot.changesOf } : {})
      };
    }
    if (slot?.kind === "changes" || slot?.kind === "project" || slot?.kind === "browser") return slot;
    if (slot?.kind === "attachment") {
      return slot.target;
    }
    return undefined;
  }, [slot]);

  // Only the open that asked for it carries a place: any other way to the
  // panel (Open, the Artifacts button, the list) shows the document as it is.
  const [focusState, setFocusState] = useState<{ conversationId: string | undefined; request?: ArtifactFocusRequest }>({
    conversationId
  });
  const [createState, setCreateState] = useState<{ conversationId: string | undefined; seq?: number }>({
    conversationId
  });
  const focus = focusState.conversationId === conversationId ? focusState.request : undefined;
  const createRequest = createState.conversationId === conversationId ? createState.seq : undefined;
  const focusSeq = useRef(0);
  const createSeq = useRef(0);
  const focusTaken = useRef(0);
  const openFileSeq = useRef(0);
  const refreshGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const targetConversationId = conversationId;
    const generation = ++refreshGeneration.current;
    if (!targetConversationId) {
      setArtifactsState({ conversationId: undefined, items: EMPTY_ARTIFACTS, loaded: true });
      return;
    }
    try {
      const result = await window.consensus.listArtifacts({ conversationId: targetConversationId });
      if (generation === refreshGeneration.current && conversationIdRef.current === targetConversationId) {
        setArtifactsState((current) => ({
          conversationId: targetConversationId,
          items: result.ok ? result.value : current.conversationId === targetConversationId ? current.items : EMPTY_ARTIFACTS,
          loaded: true
        }));
      }
    } catch (error) {
      console.error("Failed to list artifacts.", error);
      if (generation === refreshGeneration.current && conversationIdRef.current === targetConversationId) {
        setArtifactsState((current) => ({
          conversationId: targetConversationId,
          items: current.conversationId === targetConversationId ? current.items : EMPTY_ARTIFACTS,
          loaded: true
        }));
      }
    }
  }, [conversationId]);

  useEffect(() => {
    void refresh();
  }, [conversationId, refresh]);

  useEffect(() => {
    return window.consensus.onArtifactsUpdated((event) => {
      if (event.conversationId === conversationId) {
        void refresh();
      }
    });
  }, [conversationId, refresh]);

  const beginFileOpen = useCallback(() => ++openFileSeq.current, []);

  const openArtifact = useCallback((artifactId: string, target?: ArtifactFocus) => {
    const id = conversationIdRef.current;
    if (!id) return;
    openFileSeq.current += 1;
    setLastSelectedArtifactId(id, artifactId);
    setCreateState({ conversationId: id });
    setFocusState({
      conversationId: id,
      request: { artifactId, seq: ++focusSeq.current, ...(target ? { place: target } : {}) }
    });
    setChatSlotPanel(id, { kind: "artifacts", selectedId: artifactId });
  }, []);

  const openCreateArtifact = useCallback(() => {
    const id = conversationIdRef.current;
    if (!id) return;
    openFileSeq.current += 1;
    setFocusState({ conversationId: id });
    setCreateState({ conversationId: id, seq: ++createSeq.current });
    setChatSlotPanel(id, { kind: "artifacts" });
  }, []);

  const rememberCurrentArtifact = useCallback((id: string | undefined) => {
    const current = getChatSlotPanel(id);
    if (current?.kind === "artifacts" && current.selectedId) {
      setLastSelectedArtifactId(id, current.selectedId);
    }
  }, []);

  const openFile = useCallback((target: Omit<PanelFileTarget, "kind"> & { conversationId?: string; requestToken?: number }) => {
    const id = conversationIdRef.current;
    if (!id) return;
    if (target.conversationId && target.conversationId !== id) return;
    if (target.requestToken !== undefined) {
      if (target.requestToken !== openFileSeq.current) return;
    } else {
      openFileSeq.current += 1;
    }
    rememberCurrentArtifact(id);
    setCreateState({ conversationId: id });
    setFocusState({ conversationId: id });
    setChatSlotPanel(id, {
      kind: "file",
      path: target.path,
      ...(target.displayTitle ? { displayTitle: target.displayTitle } : {}),
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.column !== undefined ? { column: target.column } : {}),
      ...(target.returnThreadRootId ? { returnThreadRootId: target.returnThreadRootId } : {}),
      ...(target.changesOf ? { changesOf: target.changesOf } : {})
    });
  }, [rememberCurrentArtifact]);

  const showInstead = useCallback((panel: PersistedChatSlotPanel) => {
    const id = conversationIdRef.current;
    if (!id) return;
    openFileSeq.current += 1;
    rememberCurrentArtifact(id);
    setCreateState({ conversationId: id });
    setFocusState({ conversationId: id });
    setChatSlotPanel(id, panel);
  }, [rememberCurrentArtifact]);

  const openChanges = useCallback((target: Omit<PanelChangesTarget, "kind">) => showInstead({
    kind: "changes",
    messageId: target.messageId,
    ...(target.returnThreadRootId ? { returnThreadRootId: target.returnThreadRootId } : {})
  }), [showInstead]);

  const openProjectFiles = useCallback((target?: Omit<PanelProjectTarget, "kind" | "returnThreadRootId">) => showInstead({
    kind: "project",
    ...(target?.path ? { path: target.path } : {}),
    ...(target?.path && target.line !== undefined ? { line: target.line } : {}),
    ...(target?.path && target.column !== undefined ? { column: target.column } : {})
  }), [showInstead]);

  const openBrowser = useCallback(() => showInstead({ kind: "browser" }), [showInstead]);

  const openAttachment = useCallback((target: Omit<PanelAttachmentTarget, "kind"> & { conversationId?: string; requestToken?: number }) => {
    const id = conversationIdRef.current;
    if (!id) return;
    if (target.conversationId && target.conversationId !== id) return;
    if (target.requestToken !== undefined) {
      if (target.requestToken !== openFileSeq.current) return;
    } else {
      openFileSeq.current += 1;
    }
    rememberCurrentArtifact(id);
    setCreateState({ conversationId: id });
    setFocusState({ conversationId: id });
    setChatSlotPanel(id, {
      kind: "attachment",
      target: {
        kind: "attachment",
        attachmentId: target.attachmentId,
        filename: target.filename,
        dataUrl: target.dataUrl,
        ...(target.description !== undefined ? { description: target.description } : {}),
        ...(target.returnThreadRootId ? { returnThreadRootId: target.returnThreadRootId } : {})
      }
    });
  }, [rememberCurrentArtifact]);

  const openPanel = useCallback(() => {
    const id = conversationIdRef.current;
    if (!id) return;
    openFileSeq.current += 1;
    // The top bar's Artifacts button shows artifacts, returning to the last
    // document viewed in this chat during this session if one is still selected.
    const lastSelected = getLastSelectedArtifactId(id);
    setCreateState({ conversationId: id });
    setFocusState({ conversationId: id });
    setChatSlotPanel(id, lastSelected ? { kind: "artifacts", selectedId: lastSelected } : { kind: "artifacts" });
  }, []);

  const closePanel = useCallback(() => {
    const id = conversationIdRef.current;
    openFileSeq.current += 1;
    rememberCurrentArtifact(id);
    setCreateState({ conversationId: id });
    setFocusState({ conversationId: id });
    closeChatSlotPanelIf(id, isArtifactsSlotKind);
  }, [rememberCurrentArtifact]);

  const selectArtifact = useCallback((artifactId: string | undefined) => {
    const id = conversationIdRef.current;
    if (!id) return;
    setLastSelectedArtifactId(id, artifactId);
    setCreateState({ conversationId: id });
    setFocusState({ conversationId: id });
    const current = getChatSlotPanel(id);
    if (current?.kind === "artifacts") {
      setChatSlotPanel(id, artifactId ? { kind: "artifacts", selectedId: artifactId } : { kind: "artifacts" });
    }
  }, []);

  const byId = useMemo(() => new Map(artifacts.map((artifact) => [artifact.id, artifact])), [artifacts]);
  const context = useMemo<ArtifactsContextValue>(() => ({ byId, openArtifact }), [byId, openArtifact]);

  return {
    artifacts,
    loading,
    context,
    panelOpen,
    selectedId,
    focus,
    createRequest,
    takeFocus: useCallback((seq: number) => {
      if (seq <= focusTaken.current) return false;
      focusTaken.current = seq;
      return true;
    }, []),
    fileTarget,
    openPanel,
    openCreateArtifact,
    closePanel,
    openArtifact,
    beginFileOpen,
    openFile,
    openAttachment,
    openChanges,
    openProjectFiles,
    openBrowser,
    selectArtifact,
    refresh
  };
}
