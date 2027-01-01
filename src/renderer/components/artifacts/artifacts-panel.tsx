import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import type {
  ArtifactError,
  ArtifactDraftView,
  ArtifactVersionContent
} from "../../../shared/types";
import { isDraft } from "../../../shared/paperStatus";
import type { OpenedArtifact } from "./artifact-changes";
import { ArtifactDetailView, type ArtifactCompareState } from "./artifact-detail";
import { PaperSearch } from "./paper-search";
import { usePaperUndo } from "./use-paper-undo";
import { deriveArtifactPanelView } from "./artifact-panel-view";
import { useArtifactFocus } from "./use-artifact-focus";
import { AccessArtifactForm, CreateArtifactForm } from "./artifact-forms";
import { useArtifactsPanelResize } from "./use-artifacts-panel-resize";
import { loadArtifactDetail } from "./artifact-detail-loader";
import { ArtifactDraftInbox } from "./draft-inbox";
import { ArtifactsList } from "./artifacts-list";
import type { ArtifactsPanelProps } from "./artifacts-panel-props";
import { useArtifactDraftSelectionGuard } from "./use-artifact-draft-selection-guard";
import { ArtifactErrorBanner } from "./artifact-error-banner";
import { ArtifactListTabs, type ArtifactListStatus } from "./artifact-list-tabs";
import { ArtifactsPanelHeader } from "./artifacts-panel-header";
import { ArtifactSubject } from "./artifact-subject";
import { ArtifactsPanelResizer } from "./artifacts-panel-resizer";
import { shownApproval } from "./paper-status";
import { SignableRow } from "./signable-row";
import { useArtifactAccessDismiss } from "./use-artifact-access-dismiss";
import { useArtifactMutations, type PanelMode } from "./use-artifact-mutations";
import { usePaperActs } from "./use-paper-acts";
import { usePaperFiles } from "./use-paper-files";
import { usePaperView } from "./use-paper-view";
import { useArtifactViewActions } from "./use-artifact-view-actions";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
export function ArtifactsPanel(props: ArtifactsPanelProps): JSX.Element {
  useLocale();
  const selectedSummary = props.artifacts.find((artifact) => artifact.id === props.selectedId);
  const ownResize = useArtifactsPanelResize();
  const panelWidth = props.sharedResize?.width ?? ownResize.panelWidth;
  const resizing = props.sharedResize?.isResizing ?? ownResize.resizing;
  const resizeLimits = props.sharedResize?.limits ?? ownResize.limits;
  const startResize = props.sharedResize?.startResize ?? ownResize.startResize;
  const resizeWithKeyboard = props.sharedResize?.resizeWithKeyboard ?? ownResize.resizeWithKeyboard;
  const resetWidth = props.sharedResize?.resetWidth ?? ownResize.resetWidth;
  const [mode, setMode] = useState<PanelMode>("view");
  const [detail, setDetail] = useState<OpenedArtifact | undefined>(undefined);
  const [drafts, setDrafts] = useState<ArtifactDraftView[]>([]);
  const [draftError, setDraftError] = useState<ArtifactError | undefined>(undefined);
  const [viewVersion, setViewVersion] = useState<number | undefined>(undefined);
  const [selectedDraftId, setSelectedDraftId] = useState<string | undefined>(undefined);
  // Which artifact the loaded `drafts` list belongs to. The published-lifecycle list
  // arrives one IPC round trip after `detail`, so an id alone cannot say "loaded".
  const [draftsFor, setDraftsFor] = useState<string | undefined>(undefined);
  const [reviseBase, setReviseBase] = useState(1);
  const [reviseIdentity, setReviseIdentity] = useState<{ versionEventId: string; contentHash: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ArtifactError | undefined>(undefined);
  const [staleCurrent, setStaleCurrent] = useState<ArtifactVersionContent | undefined>(undefined);
  const [compare, setCompare] = useState<ArtifactCompareState | undefined>(undefined);
  const [showDiff, setShowDiff] = useState(false);
  const [diffBusy, setDiffBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [accessOpen, setAccessOpen] = useState(false);
  const [listStatus, setListStatus] = useState<ArtifactListStatus>("active");
  const accessButtonRef = useRef<HTMLButtonElement>(null);
  const loadGeneration = useRef(0);
  const compareGeneration = useRef(0);
  const mountedRef = useRef(true);
  const conversationIdRef = useRef(props.conversationId);
  conversationIdRef.current = props.conversationId;
  const clearTransient = useCallback(() => {
    setError(undefined);
    setStaleCurrent(undefined);
  }, []);
  const loadDetail = useCallback(async (artifactId: string, version?: number): Promise<OpenedArtifact | undefined> => {
    const generation = ++loadGeneration.current;
    return loadArtifactDetail({
      bridge: window.consensus,
      conversationId: props.conversationId,
      artifactId,
      version,
      isCurrent: () => generation === loadGeneration.current,
      callbacks: {
        onReadError: (nextError) => {
          setDetail(undefined);
          setDrafts([]);
          setDraftsFor(undefined);
          setDraftError(undefined);
          setError(nextError);
        },
        onDetail: setDetail,
        onDrafts: (nextDrafts, nextError) => {
          // A failed list arrives as an empty array. Keeping the drafts already on hand
          // means the reader does not lose the draft they are reading to a transient IPC
          // failure; the error banner reports it and Retry reloads the list.
          setDrafts((current) => nextError ? current : nextDrafts);
          setDraftsFor(artifactId);
          setDraftError(nextError);
        }
      }
    });
  }, [props.conversationId]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGeneration.current += 1;
    };
  }, []);
  useArtifactAccessDismiss({ accessOpen, panelRef: ownResize.panelRef, accessButtonRef, setAccessOpen });
  useEffect(() => {
    setAccessOpen(false);
  }, [props.selectedId]);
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
    setDrafts([]);
    setDraftsFor(undefined);
    setDraftError(undefined);
    clearTransient();
    if (props.selectedId) {
      void loadDetail(props.selectedId);
    } else {
      loadGeneration.current += 1;
      setDetail(undefined);
    }
  }, [props.selectedId, clearTransient, loadDetail]);
  useEffect(() => {
    if (props.createRequest !== undefined && !props.selectedId) {
      setAccessOpen(false);
      clearTransient();
      setMode("create");
    }
  }, [props.createRequest, props.selectedId, clearTransient]);
  // Keep the open detail in sync when the list refreshes after a change.
  useEffect(() => {
    if (props.selectedId && selectedSummary) {
      // A late signature or draft can change the detail without changing its
      // timestamp. Each event-driven list refresh invalidates the open detail.
      void loadDetail(props.selectedId, viewVersion);
    }
  }, [selectedSummary, props.selectedId, viewVersion, loadDetail]);
  useArtifactDraftSelectionGuard({ detail, drafts, draftsFor, draftError, selectedDraftId, setSelectedDraftId });
  useEffect(() => {
    if (!detail?.summary.archivedAt) {
      return;
    }
    setMode("view");
    setRenaming(false);
    setAccessOpen(false);
  }, [detail?.summary.archivedAt]);
  const viewActions = useArtifactViewActions({
    conversationId: props.conversationId,
    detail,
    compareGeneration,
    cancelFocusWait: () => focusWait.cancel(),
    loadDetail,
    setSelectedDraftId,
    setViewVersion,
    setShowDiff,
    setCompare,
    setDiffBusy,
    setError
  });
  const { pinVersion, showVersion, showDraft, changeShowDiff } = viewActions;
  const focusWait = useArtifactFocus({
    focus: props.focus,
    takeFocus: props.takeFocus ?? (() => true),
    selectedId: props.selectedId,
    editing: mode !== "view",
    headVersion: selectedSummary?.headVersion,
    detail,
    drafts,
    draftsFor,
    draftError,
    showVersion: pinVersion,
    showDraft,
    reload: (version) => {
      if (props.selectedId) void loadDetail(props.selectedId, version);
    }
  });
  const { run, attempt, startRevise, submitRevise, locking, undoLock, submitRename, submitSign, submitAccess, submitArchived } = useArtifactMutations({
    conversationId: props.conversationId,
    detail,
    viewVersion,
    reviseBase,
    reviseIdentity,
    renameValue,
    compareGeneration,
    loadDetail,
    clearTransient,
    setBusy,
    setError,
    setStaleCurrent,
    setViewVersion,
    setReviseBase,
    setReviseIdentity,
    setAccessOpen,
    setMode,
    setSelectedDraftId,
    setShowDiff,
    setCompare,
    setDetail,
    setRenaming,
    setListStatus
  });
  const files = usePaperFiles({ conversationId: props.conversationId, detail, clearTransient, setDetail, setError });
  // A background refresh can bring a new head while Changes is open; recompute the diff for it.
  const shownVersion = detail?.lifecycle === "published" ? detail.version.version : undefined;
  useEffect(() => {
    if (showDiff && compare && shownVersion !== undefined && compare.toVersion !== shownVersion) {
      changeShowDiff(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDiff, compare?.toVersion, shownVersion]);
  const {
    isArchived, canManageArtifact, canEdit, detailTitle, activeArtifacts, archivedArtifacts, visibleArtifacts,
    isListMode, publishedDetail, selectedDraft, signVersion, isDraftRead, subtitle, titleTag, menuMeta
  } = deriveArtifactPanelView({
    detail,
    selectedSummary,
    artifacts: props.artifacts,
    selectedId: props.selectedId,
    listStatus,
    mode,
    drafts,
    selectedDraftId,
    showDiff
  });
  const { publish, setSignable } = usePaperActs({
    conversationId: props.conversationId, detail, isDraftRead, run, attempt, reload: async () => detail && loadDetail(detail.summary.id, viewVersion)
  });
  const isDraftShown = publishedDetail && isDraft(publishedDetail.summary) && !selectedDraftId && publishedDetail.version.version === publishedDetail.summary.headVersion;
  usePaperView(props.conversationId, detail?.summary.paper && !isArchived ? props.selectedId : undefined, mode === "revise" ? "editing" : isDraftShown ? "reading" : undefined);
  const isCurrent = !selectedDraftId && !showDiff && publishedDetail?.version.version === publishedDetail?.summary.headVersion;
  usePaperUndo({ panel: ownResize.panelRef, detail: mode === "view" && props.selectedId ? publishedDetail : undefined, isCurrent, undoLock, onError: setError });
  // A form opened over the list or a document goes back to it; one the side
  // panel's + opened goes back to the side panel.
  const formOverView = mode !== "view" && !(mode === "create" && props.createRequest !== undefined);
  const goBack = (): void => {
    setMode("view");
    setAccessOpen(false);
    clearTransient();
    if (!formOverView) props.onBack?.();
  };
  return (
    <div ref={ownResize.panelRef} className="artifacts-panel" data-resizing={resizing ? "true" : undefined}
      data-loading={props.selectedId && detail?.summary.id !== props.selectedId ? "true" : undefined}
      data-testid="artifacts-panel" style={{ width: `${panelWidth}px` } as CSSProperties}>
      <ArtifactsPanelResizer width={panelWidth} limits={resizeLimits} onStart={startResize} onKeyDown={resizeWithKeyboard} onReset={resetWidth} />
      <ArtifactsPanelHeader
        selectedId={props.selectedId}
        mode={mode}
        isListMode={isListMode}
        detail={detail}
        detailTitle={detailTitle}
        subtitle={subtitle}
        titleTag={titleTag}
        menuMeta={menuMeta}
        publishedDetail={publishedDetail}
        drafts={drafts}
        selectedDraft={selectedDraft}
        showDiff={showDiff}
        signVersion={signVersion}
        publish={publish}
        isArchived={isArchived}
        canEdit={Boolean(canEdit)}
        canManageArtifact={canManageArtifact}
        busy={busy}
        renaming={renaming}
        renameValue={renameValue}
        accessButtonRef={accessButtonRef}
        onRenameValueChange={setRenameValue}
        onBack={formOverView || props.onBack ? goBack : undefined}
        onNew={() => { clearTransient(); setAccessOpen(false); setMode("create"); }}
        onClose={props.onClose}
        onSubmitRename={() => void submitRename()}
        onCancelRename={() => setRenaming(false)}
        onShowVersion={showVersion}
        onShowDraft={showDraft}
        onShowDiffChange={changeShowDiff}
        onSign={() => void submitSign()}
        onStartRename={() => { setRenameValue(detail?.summary.name ?? ""); setRenaming(true); }}
        onOpenAccess={() => { clearTransient(); setAccessOpen((open) => !open); }}
        onArchivedChange={(archived) => void submitArchived(archived)}
      />
      {props.selectedId && detail && detail.summary.id === props.selectedId && mode !== "create" && (
        <ArtifactSubject
          name={detail.summary.name}
          subject={detail.subject}
          approval={detail.summary.approval}
          participants={props.participants}
          hidesSigners={Boolean(detail.summary.paper)}
          linksInert={mode !== "view"}
        />
      )}
      {props.selectedId && detail?.summary.paper && detail.summary.id === props.selectedId && mode !== "create" && (
        <SignableRow key={`signable ${detail.summary.id}`} signable={detail.summary.paper.signable} approval={shownApproval(detail)} participants={props.participants} onChange={setSignable} busy={busy} onSign={signVersion === undefined ? undefined : () => void submitSign()} />
      )}
      {accessOpen && detail ? (
        <AccessArtifactForm
          summary={detail.summary}
          members={props.members}
          drafts={detail.lifecycle === "collecting_drafts" ? detail.drafts : drafts}
          requiredDraftAuthors={detail.lifecycle === "collecting_drafts" ? detail.requiredDraftAuthors : []}
          readOnly={isArchived}
          busy={busy}
          onSubmit={submitAccess}
        />
      ) : null}
      {!props.selectedId && mode !== "create" && (
        <ArtifactListTabs
          status={listStatus}
          activeCount={activeArtifacts.length}
          archivedCount={archivedArtifacts.length}
          onChange={setListStatus}
        />
      )}
      {error && (
        <ArtifactErrorBanner
          error={error}
          staleCurrent={staleCurrent}
          onRedo={(current) => {
            setReviseBase(current.version);
            setReviseIdentity(current);
            setError(undefined);
          }}
        />
      )}
      {props.selectedId && mode !== "create" && <PaperSearch key={`search ${props.selectedId}`} panel={ownResize.panelRef} />}
      {mode === "create" ? (
        <CreateArtifactForm
          busy={busy}
          onCancel={goBack}
          onSubmit={(values) => {
            const startedConversationId = props.conversationId;
            void run(() => window.consensus.createArtifact({ conversationId: startedConversationId, ...values }))
              .then((value) => {
                if (value && mountedRef.current && conversationIdRef.current === startedConversationId) {
                  setMode("view");
                  props.onSelect(value.summary.id);
                }
              });
          }}
        />
      ) : !props.selectedId ? (
        props.loading && props.artifacts.length === 0 ? (
          <div className="artifacts-panel-body artifacts-empty"><Delayed>{t("Loading papers…")}</Delayed></div>
        ) : (
          <div className="artifacts-panel-body">
            <ArtifactsList
              artifacts={visibleArtifacts}
              onSelect={props.onSelect}
              emptyMessage={listStatus === "archived" ? t("No archived papers.") : undefined}
            />
          </div>
        )
      ) : !detail ? (
        <div className="artifacts-panel-body artifacts-empty"><Delayed>{t("Loading paper…")}</Delayed></div>
      ) : detail.lifecycle === "collecting_drafts" ? (
        <ArtifactDraftInbox detail={detail} selectedDraftId={selectedDraft?.id} />
      ) : (
        <ArtifactDetailView
          key={detail.summary.id}
          detail={detail}
          drafts={drafts}
          selectedDraftId={selectedDraftId}
          draftError={draftError}
          mode={isArchived ? "view" : mode}
          busy={busy || diffBusy}
          canEdit={canEdit}
          signVersion={signVersion}
          reviseBase={reviseBase}
          compare={compare}
          showDiff={showDiff}
          locking={locking}
          files={files}
          publish={publish}
          onStartRevise={() => void startRevise()}
          onSubmitRevise={submitRevise}
          onCancelForm={() => { setMode("view"); clearTransient(); }}
          onSign={() => void submitSign()}
          onShowVersion={showVersion}
          onShowDiffChange={changeShowDiff}
          onReload={() => void loadDetail(detail.summary.id, viewVersion)}
        />
      )}
    </div>
  );
}
