import { type CSSProperties, useEffect, useRef, useState } from "react";
import { ArtifactDetailView } from "./artifact-detail";
import { PaperSearch } from "./paper-search";
import { listedPapers } from "./artifact-panel-view";
import { AccessArtifactForm, CreateArtifactForm } from "./artifact-forms";
import { useArtifactsPanelResize } from "./use-artifacts-panel-resize";
import { ArtifactDraftInbox } from "./draft-inbox";
import { ArtifactsList } from "./artifacts-list";
import type { ArtifactsPanelProps } from "./artifacts-panel-props";
import { ArtifactErrorBanner } from "./artifact-error-banner";
import { ArtifactListTabs, type ArtifactListStatus } from "./artifact-list-tabs";
import { ArtifactsPanelHeader } from "./artifacts-panel-header";
import { ArtifactSubject } from "./artifact-subject";
import { ArtifactsPanelResizer } from "./artifacts-panel-resizer";
import { shownApproval } from "./paper-status";
import { openInWindow, useIsSeenInWindow } from "./papers-in-windows";
import { readingPlaceIn } from "./reading-place";
import { SignableRow } from "./signable-row";
import { useArtifactAccessDismiss } from "./use-artifact-access-dismiss";
import { useOpenPaper } from "./use-open-paper";
import { PaperSendBar } from "../comments/paper-send-bar";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
export function ArtifactsPanel(props: ArtifactsPanelProps): JSX.Element {
  useLocale();
  const { conversationId, selectedId, createRequest } = props;
  const ownResize = useArtifactsPanelResize();
  const panelWidth = props.sharedResize?.width ?? ownResize.panelWidth;
  const resizing = props.sharedResize?.isResizing ?? ownResize.resizing;
  const resizeLimits = props.sharedResize?.limits ?? ownResize.limits;
  const startResize = props.sharedResize?.startResize ?? ownResize.startResize;
  const resizeWithKeyboard = props.sharedResize?.resizeWithKeyboard ?? ownResize.resizeWithKeyboard;
  const resetWidth = props.sharedResize?.resetWidth ?? ownResize.resetWidth;
  const [listStatus, setListStatus] = useState<ArtifactListStatus>("active");
  const accessButtonRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  const summary = props.artifacts.find((artifact) => artifact.id === selectedId);
  const paper = useOpenPaper({
    conversationId, selectedId, summary, focus: props.focus, takeFocus: props.takeFocus, area: ownResize.panelRef,
    onArchived: (archived) => setListStatus(archived ? "archived" : "active")
  });
  const { mode, setMode, detail, publishedDetail, drafts, selectedDraft, isArchived, signVersion, busy, diffBusy, error, clearTransient, setAccessOpen } = paper;
  const isSeenInWindow = useIsSeenInWindow(selectedId);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useArtifactAccessDismiss({ accessOpen: paper.accessOpen, panelRef: ownResize.panelRef, accessButtonRef, setAccessOpen });
  useEffect(() => {
    if (createRequest !== undefined && !selectedId) {
      setAccessOpen(false);
      clearTransient();
      setMode("create");
    }
  }, [createRequest, selectedId, clearTransient]);
  // A form opened over the list or a document goes back to it; one the side
  // panel's + opened goes back to the side panel.
  const formOverView = mode !== "view" && !(mode === "create" && createRequest !== undefined);
  const goBack = (): void => {
    paper.cancelRevise();
    setAccessOpen(false);
    if (!formOverView) props.onBack?.();
  };
  const lists = listedPapers(props.artifacts, listStatus);
  const isShown = selectedId !== undefined && detail?.summary.id === selectedId && mode !== "create";
  return (
    <div ref={ownResize.panelRef} className="artifacts-panel" data-resizing={resizing ? "true" : undefined}
      data-loading={selectedId && detail?.summary.id !== selectedId ? "true" : undefined}
      data-testid="artifacts-panel" style={{ width: `${panelWidth}px` } as CSSProperties}>
      <ArtifactsPanelResizer width={panelWidth} limits={resizeLimits} onStart={startResize} onKeyDown={resizeWithKeyboard} onReset={resetWidth} />
      <ArtifactsPanelHeader
        selectedId={selectedId}
        paper={paper}
        accessButtonRef={accessButtonRef}
        onBack={formOverView || props.onBack ? goBack : undefined}
        onNew={() => { clearTransient(); setAccessOpen(false); setMode("create"); }}
        onOpenWindow={isShown ? () => void openInWindow({ conversationId, artifactId: selectedId, name: detail.summary.name, place: readingPlaceIn(ownResize.panelRef.current) }) : undefined}
        onClose={props.onClose}
      />
      {isShown && (
        <ArtifactSubject
          name={detail.summary.name}
          subject={detail.subject}
          approval={detail.summary.approval}
          participants={props.participants}
          hidesSigners={Boolean(detail.summary.paper)}
          linksInert={mode !== "view"}
          sign={signVersion === undefined ? undefined : { version: signVersion, isBusy: busy || diffBusy, onSign: paper.submitSign }}
        />
      )}
      {isShown && detail.summary.paper && (
        <SignableRow key={`signable ${detail.summary.id}`} signable={detail.summary.paper.signable} hasText={detail.lifecycle !== "collecting_drafts"} approval={shownApproval(detail)} participants={props.participants} onChange={paper.setSignable} busy={busy} onSign={signVersion === undefined ? undefined : paper.submitSign} />
      )}
      {paper.accessOpen && detail ? (
        <AccessArtifactForm
          summary={detail.summary}
          members={props.members}
          drafts={detail.lifecycle === "collecting_drafts" ? detail.drafts : drafts}
          requiredDraftAuthors={detail.lifecycle === "collecting_drafts" ? detail.requiredDraftAuthors : []}
          readOnly={isArchived}
          busy={busy}
          onSubmit={paper.submitAccess}
        />
      ) : null}
      {!selectedId && mode !== "create" && (
        <ArtifactListTabs
          status={listStatus}
          activeCount={lists.active.length}
          archivedCount={lists.archived.length}
          onChange={setListStatus}
        />
      )}
      {error && <ArtifactErrorBanner error={error} staleCurrent={paper.staleCurrent} onRedo={paper.redoOn} />}
      {selectedId && mode !== "create" && <PaperSearch key={`search ${selectedId}`} panel={ownResize.panelRef} />}
      {mode === "create" ? (
        <CreateArtifactForm
          busy={busy}
          onCancel={goBack}
          onSubmit={(values) => {
            const startedConversationId = conversationId;
            void paper.run(() => window.consensus.createArtifact({ conversationId: startedConversationId, ...values }))
              .then((value) => {
                if (value && mountedRef.current && conversationIdRef.current === startedConversationId) {
                  setMode("view");
                  props.onSelect(value.summary.id);
                }
              });
          }}
        />
      ) : !selectedId ? (
        props.loading && props.artifacts.length === 0 ? (
          <div className="artifacts-panel-body artifacts-empty"><Delayed>{t("Loading papers…")}</Delayed></div>
        ) : (
          <div className="artifacts-panel-body">
            <ArtifactsList
              artifacts={lists.shown}
              onSelect={props.onSelect}
              emptyMessage={listStatus === "archived" ? t("No archived papers.") : undefined}
            />
          </div>
        )
      ) : !detail ? (
        <div className="artifacts-panel-body artifacts-empty"><Delayed>{t("Loading paper…")}</Delayed></div>
      ) : !publishedDetail ? (
        <ArtifactDraftInbox detail={detail as Exclude<typeof detail, { lifecycle: "published" }>} selectedDraftId={selectedDraft?.id} />
      ) : (
        // What a newer text asks is asked in the window of papers alone, while it is on her screen there.
        <ArtifactDetailView key={detail.summary.id} detail={publishedDetail} {...paper.text} isAskedElsewhere={isSeenInWindow} />
      )}
      {selectedId && mode !== "create" && <PaperSendBar key={`send ${selectedId}`} artifactId={selectedId} summary={summary} />}
    </div>
  );
}
