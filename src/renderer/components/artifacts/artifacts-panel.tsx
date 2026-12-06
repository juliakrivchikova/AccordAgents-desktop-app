import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, FilePlusIcon, XIcon } from "@phosphor-icons/react";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { artifactMemberLabel, artifactSummaryStatusLabel } from "../../../shared/artifacts";
import type {
  ArtifactError,
  ArtifactDraftView,
  ArtifactReadResult,
  ArtifactSummary,
  ArtifactVersionContent
} from "../../../shared/types";
import { IconButton, type SharedSidePanelResize } from "../primitives";
import { ArtifactDetailView, formatArtifactRelativeTimestamp, type ArtifactCompareState } from "./artifact-detail";
import { ArtifactActionsMenu } from "./artifact-actions-menu";
import { ArtifactVersionSubmenu, artifactSubtitleParts } from "./artifact-version-selector";
import { useArtifactFocus } from "./use-artifact-focus";
import type { ArtifactFocusRequest } from "./use-artifacts";
import { AccessArtifactForm, CreateArtifactForm } from "./artifact-forms";
import type { ArtifactAccessValues } from "./artifact-forms";
import { useArtifactsPanelResize } from "./use-artifacts-panel-resize";
import { MarkdownText } from "../content/markdown-text";
import { loadArtifactDetail } from "./artifact-detail-loader";
import { loadArtifactDiff } from "./artifact-diff-loader";
import { ArtifactDraftInbox } from "./draft-inbox";
import { ArtifactsList } from "./artifacts-list";
import { Delayed } from "@/components/ui/delayed";
type PanelMode = "view" | "create" | "revise";
type ArtifactListStatus = "active" | "archived";
export function ArtifactsPanel(props: {
  conversationId: string;
  members: string[];
  artifacts: ArtifactSummary[];
  loading?: boolean;
  selectedId?: string;
  /** The last open of the selected document, and taking it once. */
  focus?: ArtifactFocusRequest;
  /** Nonce incremented when opened from the side panel's + New artifact button. */
  createRequest?: number;
  takeFocus?: (seq: number) => boolean;
  onSelect: (artifactId: string | undefined) => void;
  /** Returns to the unified side panel (sessions view) instead of the legacy artifact list. */
  onBack?: () => void;
  /** Shared side panel width controller in sessions view so drill-down never jumps width. */
  sharedResize?: SharedSidePanelResize;
  onClose: () => void;
}): JSX.Element {
  const selectedSummary = props.artifacts.find((artifact) => artifact.id === props.selectedId);
  const ownResize = useArtifactsPanelResize();
  const panelWidth = props.sharedResize?.width ?? ownResize.panelWidth;
  const resizing = props.sharedResize?.isResizing ?? ownResize.resizing;
  const resizeLimits = props.sharedResize?.limits ?? ownResize.limits;
  const startResize = props.sharedResize?.startResize ?? ownResize.startResize;
  const resizeWithKeyboard = props.sharedResize?.resizeWithKeyboard ?? ownResize.resizeWithKeyboard;
  const resetWidth = props.sharedResize?.resetWidth ?? ownResize.resetWidth;
  const [mode, setMode] = useState<PanelMode>("view");
  const [detail, setDetail] = useState<ArtifactReadResult | undefined>(undefined);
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
  const loadDetail = useCallback(async (artifactId: string, version?: number): Promise<ArtifactReadResult | undefined> => {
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
  useEffect(() => {
    if (!accessOpen) {
      return undefined;
    }
    const closeAccess = (): void => setAccessOpen(false);
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const popover = ownResize.panelRef.current?.querySelector(".artifact-access-popover");
      if (popover?.contains(target) || accessButtonRef.current?.contains(target)) {
        return;
      }
      closeAccess();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        closeAccess();
      }
    };
    // Only a scroll that moves its button leaves the form misplaced; the owner
    // list scrolling inside itself does not.
    const onScroll = (event: Event): void => {
      const button = accessButtonRef.current;
      if (!button || (event.target instanceof Node && event.target.contains(button))) {
        closeAccess();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", closeAccess);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", closeAccess);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [accessOpen, ownResize.panelRef]);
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
  // A picked draft whose id is gone from a trusted list falls back to the version view.
  // Withdrawing or superseding a draft does NOT remove it: the server keeps the row
  // (state becomes "withdrawn"/"superseded") and listDrafts returns every state, so the
  // picker still offers them and this guard must not treat them as gone. It must also
  // not fire on a list we cannot trust — a failed listArtifactDrafts reports an empty
  // array alongside draftError, and the published list lands after `detail` does.
  useEffect(() => {
    if (!selectedDraftId || !detail || draftError) {
      return;
    }
    const collecting = detail.lifecycle === "collecting_drafts";
    if (!collecting && draftsFor !== detail.summary.id) {
      return;
    }
    const available = collecting ? detail.drafts : drafts;
    if (!available.some((draft) => draft.id === selectedDraftId)) {
      setSelectedDraftId(undefined);
    }
  }, [detail, drafts, draftsFor, draftError, selectedDraftId]);
  useEffect(() => {
    if (!detail?.summary.archivedAt) {
      return;
    }
    setMode("view");
    setRenaming(false);
    setAccessOpen(false);
  }, [detail?.summary.archivedAt]);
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
  async function run<T>(action: () => Promise<{ ok: true; value: T } | { ok: false; error: ArtifactError }>): Promise<T | undefined> {
    setBusy(true);
    clearTransient();
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "stale_version") {
          setStaleCurrent(result.error.current);
        }
        return undefined;
      }
      return result.value;
    } catch (caught) {
      setError({ code: "invalid_request", message: caught instanceof Error ? caught.message : String(caught) });
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  async function startRevise(): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    // Revisions build on the head; if an older version is on screen, load head first.
    if (detail.version.version !== detail.summary.headVersion) {
      const head = await loadDetail(detail.summary.id);
      if (!head || head.lifecycle !== "published" || head.summary.id !== detail.summary.id) {
        return;
      }
      setViewVersion(undefined);
      setReviseBase(head.summary.headVersion);
      setReviseIdentity(head.version);
      clearTransient();
      setAccessOpen(false);
      setMode("revise");
      return;
    }
    setReviseBase(detail.summary.headVersion);
    setReviseIdentity(detail.version);
    clearTransient();
    setAccessOpen(false);
    setMode("revise");
  }
  async function submitRevise(content: string, note: string | undefined): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.reviseArtifact({
      conversationId: props.conversationId,
      artifactId: detail.summary.id,
      baseVersion: reviseBase,
      baseVersionEventId: reviseIdentity?.versionEventId,
      baseContentHash: reviseIdentity?.contentHash,
      content,
      note
    }));
    if (value) {
      setMode("view");
      setViewVersion(undefined);
      setSelectedDraftId(undefined);
      setShowDiff(false);
      setCompare(undefined);
      compareGeneration.current += 1;
      setDetail(value);
      void loadDetail(value.summary.id);
    }
  }
  async function submitRename(): Promise<void> {
    if (!detail || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.renameArtifact({
      conversationId: props.conversationId,
      artifactId: detail.summary.id,
      newName: renameValue
    }));
    if (value) {
      setRenaming(false);
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  async function submitSign(): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.signArtifact({
      conversationId: props.conversationId,
      artifactId: detail.summary.id,
      version: detail.version.version,
      versionEventId: detail.version.versionEventId,
      contentHash: detail.version.contentHash
    }));
    if (value) {
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  async function submitAccess(values: ArtifactAccessValues): Promise<boolean> {
    if (!detail || detail.summary.archivedAt) {
      return false;
    }
    const value = await run(() => window.consensus.updateArtifactAccess({
      conversationId: props.conversationId,
      artifactId: detail.summary.id,
      ...values
    }));
    if (value) {
      setDetail((current) => current && current.summary.id === value.id ? { ...current, summary: value } : current);
      void loadDetail(detail.summary.id, viewVersion);
      return true;
    }
    void loadDetail(detail.summary.id, viewVersion);
    return false;
  }
  async function submitArchived(archived: boolean): Promise<void> {
    if (!detail) {
      return;
    }
    const value = await run(() => window.consensus.setArtifactArchived({
      conversationId: props.conversationId,
      artifactId: detail.summary.id,
      archived
    }));
    if (value) {
      setListStatus(archived ? "archived" : "active");
      setMode("view");
      setRenaming(false);
      setAccessOpen(false);
      clearTransient();
      setDetail((current) => current && current.summary.id === value.id ? { ...current, summary: value } : current);
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  // One version on screen (none: the head), with no draft or comparison over it.
  function pinVersion(target: number | undefined): void {
    setSelectedDraftId(undefined);
    setViewVersion(target);
    setShowDiff(false);
    setCompare(undefined);
    compareGeneration.current += 1;
    setDiffBusy(false);
  }
  function showVersion(version: number): void {
    if (!detail) {
      return;
    }
    const target = version === detail.summary.headVersion ? undefined : version;
    focusWait.cancel();
    pinVersion(target);
    void loadDetail(detail.summary.id, target);
  }
  function showDraft(draftId: string): void {
    focusWait.cancel();
    setSelectedDraftId(draftId);
    // Drop any older-version pin, so the refresh effect stops re-reading that version
    // underneath the draft and dismissing the draft returns the reader to the head.
    setViewVersion(undefined);
    setShowDiff(false);
    setCompare(undefined);
    compareGeneration.current += 1;
    setDiffBusy(false);
  }
  function changeShowDiff(nextShowDiff: boolean): void {
    if (!detail || detail.lifecycle !== "published") {
      return;
    }
    focusWait.cancel();
    const generation = ++compareGeneration.current;
    setShowDiff(nextShowDiff);
    setCompare(undefined);
    if (!nextShowDiff || detail.version.version <= 1) {
      setDiffBusy(false);
      return;
    }
    const fromVersion = detail.version.version - 1;
    const toVersion = detail.version.version;
    setDiffBusy(true);
    void loadArtifactDiff({
      bridge: window.consensus,
      conversationId: props.conversationId,
      artifactId: detail.summary.id,
      fromVersion,
      toVersion,
      isCurrent: () => generation === compareGeneration.current
    }).then((result) => {
      if (generation !== compareGeneration.current || !result) {
        return;
      }
      setDiffBusy(false);
      if (!result.ok) {
        setError(result.error);
        setCompare({ fromVersion, toVersion });
        return;
      }
      setCompare({ fromVersion, toVersion, diff: result.value.diff });
    });
  }
  // A background refresh can bring a new head while Changes is open; recompute the diff for it.
  const shownVersion = detail?.lifecycle === "published" ? detail.version.version : undefined;
  useEffect(() => {
    if (showDiff && compare && shownVersion !== undefined && compare.toVersion !== shownVersion) {
      changeShowDiff(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDiff, compare?.toVersion, shownVersion]);
  const me = ARTIFACT_USER_MEMBER;
  const isArchived = Boolean(detail?.summary.archivedAt);
  const canManageArtifact = detail ? me === ARTIFACT_USER_MEMBER || detail.summary.owner === me : false;
  const canEdit = detail && !isArchived ? me === ARTIFACT_USER_MEMBER || detail.summary.owner === me || detail.summary.contributors.includes(me) : false;
  const detailTitle = detail?.summary.name ?? selectedSummary?.name ?? "Artifact";
  const activeArtifacts = props.artifacts.filter((artifact) => !artifact.archivedAt);
  const archivedArtifacts = props.artifacts.filter((artifact) => artifact.archivedAt);
  const visibleArtifacts = listStatus === "archived" ? archivedArtifacts : activeArtifacts;
  const isListMode = !props.selectedId && mode !== "create";
  const publishedDetail = detail?.lifecycle === "published" ? detail : undefined;
  const selectedDraft = !detail
    ? undefined
    : detail.lifecycle === "collecting_drafts"
      ? detail.drafts.find((draft) => draft.id === selectedDraftId) ?? detail.drafts[0]
      : drafts.find((draft) => draft.id === selectedDraftId);
  const signedViewed = publishedDetail ? publishedDetail.version.signatures.some((signature) => signature.signer === me) : false;
  // `!showDiff` keeps the menu item and the content-surface shortcut on the same gate:
  // the shortcut only renders in the content view, and diffBusy can only be true while
  // the Changes view is open, so this also removes the busy-state mismatch between them.
  const menuSignVersion = publishedDetail && !isArchived && mode !== "revise" && !selectedDraft && !showDiff
    && !signedViewed && publishedDetail.summary.approval.requiredSigners.includes(me)
    ? publishedDetail.version.version : undefined;
  const subtitle = detail ? artifactSubtitleParts({
    lifecycle: detail.lifecycle,
    archived: isArchived,
    version: publishedDetail ? { version: publishedDetail.version.version, author: publishedDetail.version.author } : undefined,
    draft: selectedDraft,
    submittedDraftCount: detail.summary.submittedDraftCount,
    requiredDraftCount: detail.summary.requiredDraftCount,
    updatedLabel: `Updated ${formatArtifactRelativeTimestamp(detail.summary.updatedAt)}`
  }) : undefined;
  // Shown after the title only when the screen is not simply the current
  // version. A draft keeps its state ("Withdrawn") and draft collection its
  // progress, so neither can read as the live version; an older version is
  // just its number, the body announces the rest.
  const draftOnScreen = Boolean(detail && (selectedDraft || detail.lifecycle === "collecting_drafts"));
  const olderVersionOnScreen = Boolean(publishedDetail && publishedDetail.version.version !== publishedDetail.summary.headVersion);
  const titleTag = !subtitle ? undefined
    : draftOnScreen ? `${subtitle.prefix}${subtitle.strong}${subtitle.suffix}`
    : olderVersionOnScreen ? `${isArchived ? "Archived · " : ""}${subtitle.strong}`
    : isArchived ? "Archived" : undefined;
  const menuMeta = detail ? [
    detail.summary.name,
    `Owned by ${artifactMemberLabel(detail.summary.owner)}`,
    `${artifactSummaryStatusLabel(detail.summary)} · Updated ${formatArtifactRelativeTimestamp(detail.summary.updatedAt)}`
  ] : [];
  return (
    <div ref={ownResize.panelRef} className="artifacts-panel" data-resizing={resizing ? "true" : undefined}
      data-testid="artifacts-panel" style={{ width: `${panelWidth}px` } as CSSProperties}>
      <div
        className="artifacts-panel-resizer"
        role="separator"
        tabIndex={0}
        aria-label="Resize artifacts panel"
        aria-orientation="vertical"
        aria-valuemin={resizeLimits.min}
        aria-valuemax={resizeLimits.max}
        aria-valuenow={panelWidth}
        title="Resize artifacts panel"
        onPointerDown={startResize}
        onKeyDown={resizeWithKeyboard}
        onDoubleClick={resetWidth}
      />
      <div data-titlebar className={`artifacts-panel-header${props.selectedId ? " is-detail" : ""}${isListMode ? " is-list" : ""}`}>
        {props.selectedId || mode === "create" || props.onBack ? (
          <IconButton
            label={props.onBack ? "Back to side panel" : "Back to artifact list"}
            tooltip={props.onBack ? "Back to side panel" : undefined}
            icon={ArrowLeftIcon}
            onClick={() => {
              setMode("view");
              setAccessOpen(false);
              clearTransient();
              if (props.onBack) {
                props.onBack();
                return;
              }
              props.onSelect(undefined);
            }}
          />
        ) : null}
        <div className="artifacts-panel-title-block">
          {renaming && detail ? (
            <div className="artifact-rename-row">
              <input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} aria-label="New artifact name" />
              <button type="button" className="artifact-primary-action" disabled={busy || !renameValue.trim()} onClick={() => void submitRename()}>Save</button>
              <button type="button" className="artifact-secondary-action" onClick={() => setRenaming(false)}>Cancel</button>
            </div>
          ) : props.selectedId && mode !== "create" && detail && subtitle ? (
            <>
              <h3 className="artifacts-panel-title">
                <ArtifactActionsMenu
                  title={detail.summary.name}
                  tag={titleTag}
                  approved={detail.summary.approval.state === "approved"}
                  meta={menuMeta}
                  versionMenu={(
                    <ArtifactVersionSubmenu
                      key={detail.summary.id}
                      label={`${subtitle.prefix}${subtitle.strong}${subtitle.suffix}`}
                      selectedVersion={selectedDraft ? undefined : publishedDetail?.version.version}
                      headVersion={publishedDetail?.summary.headVersion}
                      history={publishedDetail?.history ?? []}
                      drafts={detail.lifecycle === "collecting_drafts" ? detail.drafts : drafts}
                      selectedDraftId={selectedDraft?.id}
                      requiredSigners={detail.summary.approval.requiredSigners}
                      disabled={mode === "revise"}
                      onShowVersion={showVersion}
                      onShowDraft={showDraft}
                    />
                  )}
                  view={publishedDetail && mode !== "revise" && !selectedDraft && publishedDetail.version.version > 1
                    ? { showDiff, fromVersion: publishedDetail.version.version - 1, onChange: changeShowDiff }
                    : undefined}
                  signVersion={menuSignVersion}
                  archived={isArchived}
                  canRename={Boolean(canEdit)}
                  canManage={canManageArtifact}
                  busy={busy}
                  triggerRef={accessButtonRef}
                  onSign={() => void submitSign()}
                  onRename={() => { setRenameValue(detail.summary.name); setRenaming(true); }}
                  onOpenAccess={() => { clearTransient(); setAccessOpen((open) => !open); }}
                  onArchivedChange={(archived) => void submitArchived(archived)}
                />
              </h3>
            </>
          ) : (
            <h3 className="artifacts-panel-title">
              <span>{mode === "create" ? "New artifact" : props.selectedId ? detailTitle : "Artifacts"}</span>
            </h3>
          )}
        </div>
        {!props.selectedId && mode !== "create" && (
          <IconButton
            label="New artifact"
            icon={FilePlusIcon}
            tooltip="New artifact"
            onClick={() => { clearTransient(); setAccessOpen(false); setMode("create"); }}
          />
        )}
        <IconButton label="Close artifacts" icon={XIcon} onClick={props.onClose} />
      </div>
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
        <div className="artifact-list-tabs" role="tablist" aria-label="Artifact status">
          <button
            type="button"
            className={`artifact-list-tab${listStatus === "active" ? " is-active" : ""}`}
            role="tab"
            aria-selected={listStatus === "active"}
            onClick={() => setListStatus("active")}
          >
            Active <span>{activeArtifacts.length}</span>
          </button>
          <button
            type="button"
            className={`artifact-list-tab${listStatus === "archived" ? " is-active" : ""}`}
            role="tab"
            aria-selected={listStatus === "archived"}
            onClick={() => setListStatus("archived")}
          >
            Archived <span>{archivedArtifacts.length}</span>
          </button>
        </div>
      )}
      {error && (
        <div className="artifact-error" role="alert">
          <strong>{errorTitle(error)}:</strong> {error.message}
          {error.code === "stale_version" && staleCurrent && (
            <div className="artifact-stale-actions">
              <button
                type="button"
                className="artifact-secondary-action"
                onClick={() => {
                  setReviseBase(staleCurrent.version);
                  setReviseIdentity(staleCurrent);
                  setError(undefined);
                }}
              >
                Redo on top of v{staleCurrent.version}
              </button>
              <details>
                <summary>Show current v{staleCurrent.version}</summary>
                <div className="artifact-content-markdown">
                  <MarkdownText content={staleCurrent.content} />
                </div>
              </details>
            </div>
          )}
        </div>
      )}

      {mode === "create" ? (
        <CreateArtifactForm
          busy={busy}
          onCancel={() => {
            setMode("view");
            clearTransient();
            if (props.onBack && !props.selectedId) {
              props.onBack();
            }
          }}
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
          <div className="artifacts-panel-body artifacts-empty"><Delayed>Loading artifacts…</Delayed></div>
        ) : (
          <div className="artifacts-panel-body">
            <ArtifactsList
              artifacts={visibleArtifacts}
              onSelect={props.onSelect}
              emptyMessage={listStatus === "archived" ? "No archived artifacts." : undefined}
            />
          </div>
        )
      ) : !detail ? (
        <div className="artifacts-panel-body artifacts-empty"><Delayed>Loading artifact…</Delayed></div>
      ) : detail.lifecycle === "collecting_drafts" ? (
        <ArtifactDraftInbox detail={detail} selectedDraftId={selectedDraft?.id} />
      ) : (
        <ArtifactDetailView
          detail={detail}
          drafts={drafts}
          selectedDraftId={selectedDraftId}
          draftError={draftError}
          mode={isArchived ? "view" : mode}
          busy={busy || diffBusy}
          canEdit={canEdit}
          canSign={!isArchived && detail.summary.approval.requiredSigners.includes(me)}
          alreadySigned={detail.version.signatures.some((signature) => signature.signer === me)}
          reviseBase={reviseBase}
          compare={compare}
          showDiff={showDiff}
          onStartRevise={() => void startRevise()}
          onSubmitRevise={(content, note) => void submitRevise(content, note)}
          onCancelForm={() => { setMode("view"); clearTransient(); }}
          onSign={() => void submitSign()}
          onShowVersion={showVersion}
          onShowDiffChange={changeShowDiff}
          onRetryDrafts={() => void loadDetail(detail.summary.id, viewVersion)}
        />
      )}
    </div>
  );
}

function errorTitle(error: ArtifactError): string {
  switch (error.code) {
    case "stale_version": return "Out-of-date edit";
    case "access_denied": return "Not allowed";
    case "name_taken": return "Name taken";
    case "not_found": return "Not found";
    case "server_unavailable": return "Server not reachable";
    default: return "Invalid request";
  }
}
