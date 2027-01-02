import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { isDraft } from "../../../shared/paperStatus";
import type { ArtifactError, ArtifactSummary, ArtifactVersionContent, PublishedArtifactReadResult } from "../../../shared/types";
import type { OlderCompared } from "./artifact-changes";
import type { ArtifactCompareState, ArtifactDetailViewProps } from "./artifact-detail";
import { derivePaperView } from "./artifact-panel-view";
import { usePaperMarksHidden, type PaperTextId } from "./paper-memory";
import { useArtifactDraftSelectionGuard } from "./use-artifact-draft-selection-guard";
import { useArtifactFocus } from "./use-artifact-focus";
import { useArtifactMutations, type PanelMode } from "./use-artifact-mutations";
import { useArtifactViewActions } from "./use-artifact-view-actions";
import type { ArtifactFocusRequest } from "./use-artifacts";
import { useOpenedPaper } from "./use-opened-paper";
import { usePaperActs } from "./use-paper-acts";
import { usePaperFiles } from "./use-paper-files";
import { usePaperUndo } from "./use-paper-undo";
import { usePaperView } from "./use-paper-view";
import { useTextEdit, type EditBase } from "./use-text-edit";

interface OpenPaperArgs {
  conversationId: string;
  selectedId: string | undefined;
  /** As its chat's list has it. */
  summary: ArtifactSummary | undefined;
  focus?: ArtifactFocusRequest;
  takeFocus?: (seq: number) => boolean;
  /** What it is drawn in. */
  area: RefObject<HTMLElement>;
  /** It is not on screen: a tab behind another one. */
  isHidden?: boolean;
  /** In the window of papers any two versions are compared, also where nothing is new to her. */
  comparesAll?: boolean;
  onArchived?: (archived: boolean) => void;
}

/** One paper that is open, in the panel or in a tab of a window: what is read of it, what of it is on screen, and what the User does with it. */
export function useOpenPaper({ conversationId, selectedId, summary, focus, takeFocus, area, isHidden = false, comparesAll = false, onArchived }: OpenPaperArgs) {
  const [mode, setMode] = useState<PanelMode>("view");
  const [viewVersion, setViewVersion] = useState<number | undefined>(undefined);
  const [selectedDraftId, setSelectedDraftId] = useState<string | undefined>(undefined);
  const [editBase, setEditBase] = useState<EditBase>({ version: 1 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ArtifactError | undefined>(undefined);
  const [staleCurrent, setStaleCurrent] = useState<ArtifactVersionContent | undefined>(undefined);
  const [compare, setCompare] = useState<ArtifactCompareState | undefined>(undefined);
  const [showDiff, setShowDiff] = useState(false);
  const [diffBusy, setDiffBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [accessOpen, setAccessOpen] = useState(false);
  const compareGeneration = useRef(0);
  const clearTransient = useCallback(() => {
    setError(undefined);
    setStaleCurrent(undefined);
  }, []);

  /** What she compares an older version with: as it was with the one before, while that is the older of the two. */
  const older = useRef<PaperTextId>();
  const offered = useCallback(({ version: { version } }: PublishedArtifactReadResult): PaperTextId | undefined => {
    const [kind, number] = older.current?.split(":") ?? [];
    return older.current && (kind !== "version" || Number(number) < version) ? older.current : version > 1 ? `version:${version - 1}` : undefined;
  }, []);
  const [isOlderHidden, setOlderHidden] = useState(false);

  const show = useRef<(version: number) => void>(() => undefined);
  const { detail, setDetail, drafts, draftsFor, draftError, loadDetail, dropReads, forgetDrafts, newerText } = useOpenedPaper({
    conversationId, selectedId, isRead: mode === "view" && !selectedDraftId, offered: comparesAll ? offered : undefined,
    showVersion: (version) => show.current(version), setViewVersion, setError
  });
  const { edit, change: changeEdit } = useTextEdit(detail, editBase);
  const base = edit?.base ?? editBase;

  useEffect(() => {
    setMode("view");
    setViewVersion(undefined);
    setSelectedDraftId(undefined);
    setShowDiff(false);
    setCompare(undefined);
    compareGeneration.current += 1;
    setDiffBusy(false);
    setRenaming(false);
    setAccessOpen(false);
    forgetDrafts();
    clearTransient();
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      dropReads();
      setDetail(undefined);
    }
  }, [selectedId, clearTransient, loadDetail]);
  // Keep the open detail in sync when the list refreshes after a change.
  useEffect(() => {
    if (selectedId && summary) {
      // A late signature or draft can change the detail without changing its
      // timestamp. Each event-driven list refresh invalidates the open detail.
      void loadDetail(selectedId, viewVersion);
    }
  }, [summary, selectedId, viewVersion, loadDetail]);
  useArtifactDraftSelectionGuard({ detail, drafts, draftsFor, draftError, selectedDraftId, setSelectedDraftId });
  const isArchived = Boolean(detail?.summary.archivedAt);
  useEffect(() => {
    if (!isArchived) return;
    setMode("view");
    setRenaming(false);
    setAccessOpen(false);
  }, [isArchived]);
  // Opened again, her edit of its text is where she left it; saved or given up in another window, it is over here too.
  const resumed = useRef<string>();
  const hadEdit = useRef(false);
  useLayoutEffect(() => {
    if (detail?.summary.id === selectedId && detail?.lifecycle === "published" && resumed.current !== selectedId) {
      resumed.current = selectedId;
      if (edit && !isArchived) setMode("revise");
    } else if (hadEdit.current && !edit) setMode((now) => (now === "revise" ? "view" : now));
    hadEdit.current = edit !== undefined;
  }, [detail, selectedId, edit, isArchived]);

  const { pinVersion, showVersion, showDraft, changeShowDiff } = useArtifactViewActions({
    conversationId,
    detail,
    compareGeneration,
    cancelFocusWait: () => focusWait.cancel(),
    loadDetail,
    setSelectedDraftId,
    setViewVersion: (version) => {
      // Without one held there is nothing to read: the newest she knows of is on screen.
      if (version === undefined && viewVersion !== undefined) newerText.release();
      setViewVersion(version);
    },
    setShowDiff,
    setCompare,
    setDiffBusy,
    setError
  });
  show.current = showVersion;
  const focusWait = useArtifactFocus({
    focus,
    takeFocus: takeFocus ?? (() => true),
    selectedId,
    editing: mode !== "view",
    headVersion: summary?.headVersion,
    detail,
    drafts,
    draftsFor,
    draftError,
    showVersion: pinVersion,
    showDraft,
    reload: (version) => {
      if (version === undefined) newerText.release();
      if (selectedId) void loadDetail(selectedId, version);
    }
  });
  const { run, attempt, startRevise, submitRevise, reviseAt, isRewording, locking, editing, undoLock, submitRename, submitSign, submitAccess, submitArchived } = useArtifactMutations({
    conversationId, detail, viewVersion, editBase: base, renameValue, compareGeneration, loadDetail, clearTransient,
    setBusy, setError, setStaleCurrent, setViewVersion, setEditBase, setAccessOpen, setMode, setSelectedDraftId, setShowDiff, setCompare, setDetail, setRenaming, onArchived
  });
  const files = usePaperFiles({ conversationId, detail, editBase: base, clearTransient, setDetail, setError });
  // A background refresh can bring a new text while Changes is open; recompute the diff for it.
  const shownRevision = detail?.lifecycle === "published" ? detail.version.versionEventId : undefined;
  useEffect(() => {
    if (showDiff && compare && shownRevision !== undefined && compare.toRevision !== shownRevision) {
      changeShowDiff(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDiff, compare?.toRevision, shownRevision]);

  const view = derivePaperView({ detail, selectedSummary: summary, mode, drafts, selectedDraftId, showDiff });
  const { publishedDetail } = view;
  const reload = useCallback(async () => { if (detail) await loadDetail(detail.summary.id, viewVersion); }, [detail, loadDetail, viewVersion]);
  const acts = usePaperActs({ conversationId, detail, isDraftRead: view.isDraftRead, run, attempt, reload });
  const isHead = !selectedDraftId && publishedDetail?.version.version === publishedDetail?.summary.headVersion;
  const isDraftShown = publishedDetail && isHead && isDraft(publishedDetail.summary);
  usePaperView(conversationId, detail?.summary.paper && !isArchived ? selectedId : undefined, isHidden ? undefined : mode === "revise" || isRewording ? "editing" : isDraftShown ? "reading" : undefined);
  usePaperUndo({ panel: area, detail: mode === "view" && selectedId && !isHidden ? publishedDetail : undefined, isCurrent: isHead && !showDiff, undoLock, onError: setError });

  const read = detail && "read" in detail ? detail.read : undefined;
  const areNewHidden = usePaperMarksHidden(detail?.summary.id ?? "", shownRevision ?? "");
  const cancelRevise = (): void => {
    setMode("view");
    clearTransient();
  };
  const sign = (): void => void submitSign();
  const olderCompared: OlderCompared = { isHidden: isOlderHidden, hide: setOlderHidden, compareWith: (text) => { older.current = text; } };
  /** As the text on screen was: compared with the same one, with the marks or without them. */
  const showVersionAs = (version: number, hidden = isHead ? Boolean(read?.isOffered) || areNewHidden : isOlderHidden): void => {
    if (isHead) older.current = read?.id;
    setOlderHidden(hidden);
    showVersion(version);
  };
  /** What its text is drawn with. */
  const text: Omit<ArtifactDetailViewProps, "detail"> = {
    drafts, selectedDraftId, draftError, mode: isArchived || mode === "create" ? "view" : mode, busy: busy || diffBusy, canEdit: view.canEdit, signVersion: view.signVersion, base, edited: edit?.content, compare, showDiff,
    locking, editing, reviseAt, files, publish: acts.publish, newerText, older: comparesAll ? olderCompared : undefined, onStartRevise: () => void startRevise(), onSubmitRevise: submitRevise, onCancelForm: cancelRevise,
    onSign: sign, onShowVersion: comparesAll ? showVersionAs : showVersion, onShowDiffChange: changeShowDiff, onReload: () => void reload()
  };
  return {
    ...view, ...acts, mode, setMode, detail, drafts, text, edit, busy, diffBusy, showDiff, error, staleCurrent, clearTransient, renaming, renameValue, setRenameValue, setRenaming, accessOpen, setAccessOpen, run,
    showVersion: comparesAll ? showVersionAs : showVersion, showDraft, changeShowDiff, cancelRevise,
    redoOn: (current: ArtifactVersionContent) => {
      const next = { version: current.version, versionEventId: current.versionEventId, contentHash: current.contentHash };
      setEditBase(next);
      if (edit) changeEdit(() => ({ base: next }));
      setError(undefined);
    },
    submitRename: () => void submitRename(), submitSign: sign, submitAccess, submitArchived: (archived: boolean) => void submitArchived(archived),
    startRename: () => { setRenameValue(detail?.summary.name ?? ""); setRenaming(true); },
    toggleAccess: () => { clearTransient(); setAccessOpen((open) => !open); }
  };
}

export type OpenPaper = ReturnType<typeof useOpenPaper>;
