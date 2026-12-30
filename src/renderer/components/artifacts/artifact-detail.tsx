import { useRef, useState } from "react";
import { ArrowDownIcon, CheckIcon, EyeIcon, ClockCounterClockwiseIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import type { ArtifactDraftContent, ArtifactDraftView, ArtifactError, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberLabel, decisionsNeeded } from "../../../shared/artifacts";
import { useArtifactChanges, useTextStops, type ArtifactChanges, type OpenedArtifact } from "./artifact-changes";
import { ArtifactContentSurface } from "./artifact-content-surface";
import type { ArtifactLocking } from "./artifact-locks";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactText } from "./artifact-text";
import { PaperText } from "./decision-card";
import { TextHint } from "./text-actions";
import { IconButton } from "../primitives";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { useTabSlide } from "@/components/ui/use-tab-slide";

export interface ArtifactCompareState {
  fromVersion: number;
  toVersion: number;
  diff?: string;
}

const NO_CHANGES: ArtifactChanges["list"] = [];

export function formatArtifactRelativeTimestamp(value: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    return value;
  }
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  const units: Array<[number, string]> = [
    [60 * 60 * 24 * 30, "mo"],
    [60 * 60 * 24 * 7, "w"],
    [60 * 60 * 24, "d"],
    [60 * 60, "h"],
    [60, "m"]
  ];
  for (const [unitSeconds, label] of units) {
    if (seconds >= unitSeconds) {
      return `${Math.floor(seconds / unitSeconds)}${label} ago`;
    }
  }
  return "just now";
}

/** What the text under it asks of the User and what is new in it, and the way through both. */
const TextStrip = ({ decisions, changes, onNext }: { decisions: number; changes?: ArtifactChanges; onNext: () => void }): JSX.Element => (
  <div className="artifact-text-strip">
    <span role="status">
      {decisions > 0 && <strong>{decisionsNeeded(decisions)}</strong>}
      {changes?.label}
    </span>
    {changes && <Button type="button" variant="ghost" size="xs" onClick={changes.hide}>Hide changes</Button>}
    <Button type="button" variant="ghost" size="xs" onClick={onNext}><ArrowDownIcon size={14} aria-hidden /> Next</Button>
  </div>
);

export function ArtifactDetailView(props: {
  detail: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">;
  drafts: ArtifactDraftView[];
  selectedDraftId?: string;
  draftError?: ArtifactError;
  mode: "view" | "revise";
  busy: boolean;
  canEdit: boolean;
  canSign: boolean;
  alreadySigned: boolean;
  reviseBase: number;
  compare?: ArtifactCompareState;
  showDiff: boolean;
  locking?: ArtifactLocking;
  onStartRevise: () => void;
  onSubmitRevise: (content: string, note: string | undefined) => void;
  onCancelForm: () => void;
  onSign: () => void;
  onShowVersion: (version: number) => void;
  onShowDiffChange: (showDiff: boolean) => void;
  onRetryDrafts: () => void;
}): JSX.Element {
  const { detail } = props;
  // The version or draft on screen is picked in the panel header.
  const selectedDraft = props.selectedDraftId ? props.drafts.find((draft) => draft.id === props.selectedDraftId) : undefined;
  const selectedDraftContent = selectedDraft?.hasContent ? selectedDraft as ArtifactDraftContent : undefined;
  const headVersion = detail.summary.headVersion;
  const viewingOlder = !selectedDraft && props.mode !== "revise" && detail.version.version !== headVersion;
  const needsSignature = !selectedDraft && props.mode !== "revise" && props.canSign && !props.alreadySigned;
  // A background publish can move the version on screen while a diff for the previous
  // pair is still in `compare`. Caption, aria-label and body all read from `diffPair`, so
  // they can never describe one pair while showing another; a mismatch reads as loading
  // until the panel's recompute lands.
  const staleDiff = props.compare !== undefined && props.compare.toVersion !== detail.version.version;
  const diffPair = staleDiff ? undefined : props.compare;
  // The current version is on screen as it is read.
  const reading = !selectedDraft && !viewingOlder && props.mode !== "revise" && !props.showDiff;
  const changes = useArtifactChanges(detail);
  const decisions = useArtifactDecisions(detail);
  const body = useRef<HTMLDivElement>(null);
  const stops = useTextStops(body);

  return (
    <>
    {reading && (changes || decisions.open > 0) && <TextStrip decisions={decisions.open} changes={changes} onNext={stops.next} />}
    <div ref={body} className="artifacts-panel-body artifact-detail" tabIndex={0} aria-label="Artifact details">
      {selectedDraft || viewingOlder ? (
        <div className="artifact-view-notice" role="status" data-testid="artifact-view-notice">
          <ClockCounterClockwiseIcon size={14} aria-hidden />
          <span>
            {selectedDraft
              ? <>Viewing a draft by <strong>{artifactMemberLabel(selectedDraft.author)}</strong></>
              : <>Viewing <strong>v{detail.version.version}</strong> · not the current version</>}
          </span>
          <button type="button" className="artifact-link-button" onClick={() => props.onShowVersion(headVersion)}>
            Back to v{headVersion}
          </button>
        </div>
      ) : null}
      {props.draftError ? (
        <div className="artifact-draft-error" role="alert">
          <span>Drafts could not be loaded: {props.draftError.message}</span>
          <button type="button" className="artifact-secondary-action" onClick={props.onRetryDrafts}>Retry</button>
        </div>
      ) : null}
      {selectedDraft ? (
        <>
          {selectedDraftContent ? (
            <ArtifactContentSurface
              content={selectedDraftContent.content}
              testId="artifact-draft-content"
            />
          ) : (
            <div className="artifact-draft-unavailable">Draft content is unavailable.</div>
          )}
        </>
      ) : props.mode === "revise" ? (
        <ArtifactRevisionSurface
          key={`revise-${detail.summary.id}`}
          baseVersion={props.reviseBase}
          initialContent={detail.version.version === detail.summary.headVersion ? detail.version.content : ""}
          busy={props.busy}
          onCancel={props.onCancelForm}
          onSubmit={props.onSubmitRevise}
        />
      ) : (
        <>
          {props.showDiff ? (
            <>
              <div className="artifact-diff-caption">
                {diffPair ? <>Changes from v{diffPair.fromVersion} to v{diffPair.toVersion}</> : <>Changes</>} ·{" "}
                <button
                  type="button"
                  className="artifact-link-button"
                  data-testid="artifact-show-content"
                  onClick={() => props.onShowDiffChange(false)}
                >
                  Show content
                </button>
              </div>
              {diffPair?.diff !== undefined ? (
                <pre
                  className="artifact-diff-pre"
                  data-testid="artifact-version-diff"
                  aria-label={`Changes from v${diffPair.fromVersion} to v${diffPair.toVersion}`}
                >
                  {diffPair.diff.split("\n").map((line, index) => (
                    <span key={index} className={diffLineClass(line)}>{line || " "}{"\n"}</span>
                  ))}
                </pre>
              ) : (
                <div className="artifact-diff-loading" role="status">
                  {props.busy || staleDiff ? <Delayed>Loading diff…</Delayed> : "Diff unavailable."}
                </div>
              )}
            </>
          ) : (
            <ArtifactContentSurface
              content={detail.version.content}
              testId="artifact-version-content"
              note={detail.version.note}
              rationale={viewingOlder ? undefined : detail.rationale}
              asksSignatures={detail.summary.approval.requiredSigners.length > 0}
              onRevise={props.canEdit ? props.onStartRevise : undefined}
              reviseDisabled={props.busy}
              signLabel={`Sign v${detail.version.version}`}
              onSign={needsSignature ? props.onSign : undefined}
            >
              <ArtifactDecisionsContext.Provider value={decisions}>
                <ArtifactText
                  detail={detail}
                  changes={changes?.list ?? NO_CHANGES}
                  currentChange={stops.current}
                  locking={viewingOlder ? undefined : props.locking}
                />
              </ArtifactDecisionsContext.Provider>
            </ArtifactContentSurface>
          )}
        </>
      )}
    </div>
    {reading && props.locking?.lock && <TextHint />}
    </>
  );
}

function ArtifactRevisionSurface(props: {
  baseVersion: number;
  initialContent: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (content: string, note: string | undefined) => void;
}): JSX.Element {
  // A newer version may come meanwhile; the edit is of this one.
  const [initial] = useState(props.initialContent);
  const [content, setContent] = useState(initial);
  const [note, setNote] = useState("");
  // Preview renders the unsaved edit; it never leaves revise mode or drops the edit.
  const [preview, setPreview] = useState(false);
  const modeTabs = useTabSlide<HTMLDivElement>(preview ? "preview" : "edit");
  return (
    <div className="artifact-content-surface artifact-edit-surface" data-testid="artifact-revision-content">
      <div className="artifact-content-fabs artifact-edit-fabs">
        <div ref={modeTabs} className="artifact-fab-segment" role="tablist" aria-label="Artifact edit mode">
          <button
            type="button"
            className={preview ? "is-selected" : undefined}
            role="tab"
            aria-selected={preview}
            data-testid="artifact-revise-preview-toggle"
            onClick={() => setPreview(true)}
          >
            <EyeIcon size={14} aria-hidden /> Preview
          </button>
          <button
            type="button"
            className={!preview ? "is-selected" : undefined}
            role="tab"
            aria-selected={!preview}
            data-testid="artifact-revise-edit-toggle"
            onClick={() => setPreview(false)}
          >
            <PencilSimpleIcon size={14} aria-hidden /> Edit
          </button>
        </div>
        <IconButton floating label="Cancel editing" icon={XIcon} onClick={props.onCancel} />
        <IconButton
          floating
          label={`Save as v${props.baseVersion + 1}`}
          icon={CheckIcon}
          disabled={props.busy || !content}
          onClick={() => props.onSubmit(content, note.trim() ? note : undefined)}
        />
      </div>
      {preview && (
        <div className="artifact-content-markdown" data-testid="artifact-revise-preview">
          {content.trim()
            ? <PaperText content={content} />
            : <span className="artifact-revise-preview-empty">Nothing to preview yet.</span>}
        </div>
      )}
      {/* Hidden rather than unmounted so undo history, caret and scroll survive Preview. */}
      <textarea
        id="artifact-revise-content"
        className="artifact-content-edit-textarea"
        aria-label={`Artifact content for v${props.baseVersion + 1}`}
        hidden={preview}
        data-unsaved={content !== initial || undefined}
        value={content}
        onChange={(event) => setContent(event.target.value)}
      />
      <label className="artifact-revision-note">
        <span>Revision note</span>
        <input
          value={note}
          aria-label="Revision note"
          placeholder="Optional"
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
    </div>
  );
}

function diffLineClass(line: string): string {
  if (line.startsWith("+")) {
    return "artifact-diff-add";
  }
  if (line.startsWith("-")) {
    return "artifact-diff-del";
  }
  if (line.startsWith("@@")) {
    return "artifact-diff-hunk";
  }
  return "artifact-diff-context";
}
