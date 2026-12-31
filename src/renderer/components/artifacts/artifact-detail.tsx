import { useState } from "react";
import { CheckIcon, EyeIcon, ClockCounterClockwiseIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import type { ArtifactDraftContent, ArtifactDraftView, ArtifactError, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberLabel } from "../../../shared/artifacts";
import { ArtifactContentSurface } from "./artifact-content-surface";
import { IconButton } from "../primitives";
import { MarkdownText } from "../content/markdown-text";
import { Delayed } from "@/components/ui/delayed";
import { useTabSlide } from "@/components/ui/use-tab-slide";
import { t, useLocale, appSentence, tOwn } from "@/renderer/lib/i18n";

export interface ArtifactCompareState {
  fromVersion: number;
  toVersion: number;
  diff?: string;
}

/** A document's member as its screens name it: "User" or a handle. */
export const artifactMemberText = (member: string): string => tOwn(artifactMemberLabel(member), "User");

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
      return t(appSentence(`${Math.floor(seconds / unitSeconds)}${label} ago`));
    }
  }
  return t("just now");
}

function withStrong(template: string, token: string, strongText: string): JSX.Element {
  const [before, after = ""] = template.split(token);
  return <>{before}<strong>{strongText}</strong>{after}</>;
}

export function ArtifactDetailView(props: {
  detail: PublishedArtifactReadResult;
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
  onStartRevise: () => void;
  onSubmitRevise: (content: string, note: string | undefined) => void;
  onCancelForm: () => void;
  onSign: () => void;
  onShowVersion: (version: number) => void;
  onShowDiffChange: (showDiff: boolean) => void;
  onRetryDrafts: () => void;
}): JSX.Element {
  useLocale();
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

  return (
    <div className="artifacts-panel-body artifact-detail" tabIndex={0} aria-label={t("Artifact details")}>
      {selectedDraft || viewingOlder ? (
        <div className="artifact-view-notice" role="status" data-testid="artifact-view-notice">
          <ClockCounterClockwiseIcon size={14} aria-hidden />
          <span>
            {selectedDraft
              ? withStrong(t("Viewing a draft by {author}"), "{author}", artifactMemberText(selectedDraft.author))
              : withStrong(t("Viewing {version} · not the current version"), "{version}", `v${detail.version.version}`)}
          </span>
          <button type="button" className="artifact-link-button" onClick={() => props.onShowVersion(headVersion)}>
            {t("Back to v{version}", { version: headVersion })}
          </button>
        </div>
      ) : null}
      {props.draftError ? (
        <div className="artifact-draft-error" role="alert">
          <span>{t("Drafts could not be loaded: {message}", { message: props.draftError.message })}</span>
          <button type="button" className="artifact-secondary-action" onClick={props.onRetryDrafts}>{t("Retry")}</button>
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
            <div className="artifact-draft-unavailable">{t("Draft content is unavailable.")}</div>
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
                {diffPair ? t("Changes from v{from} to v{to}", { from: diffPair.fromVersion, to: diffPair.toVersion }) : t("Changes")} ·{" "}
                <button
                  type="button"
                  className="artifact-link-button"
                  data-testid="artifact-show-content"
                  onClick={() => props.onShowDiffChange(false)}
                >
                  {t("Show content")}
                </button>
              </div>
              {diffPair?.diff !== undefined ? (
                <pre
                  className="artifact-diff-pre"
                  data-testid="artifact-version-diff"
                  aria-label={t("Changes from v{from} to v{to}", { from: diffPair.fromVersion, to: diffPair.toVersion })}
                >
                  {diffPair.diff.split("\n").map((line, index) => (
                    <span key={index} className={diffLineClass(line)}>{line || " "}{"\n"}</span>
                  ))}
                </pre>
              ) : (
                <div className="artifact-diff-loading" role="status">
                  {props.busy || staleDiff ? <Delayed>{t("Loading diff…")}</Delayed> : t("Diff unavailable.")}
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
              signLabel={t("Sign v{version}", { version: detail.version.version })}
              onSign={needsSignature ? props.onSign : undefined}
            />
          )}
        </>
      )}
    </div>
  );
}

function ArtifactRevisionSurface(props: {
  baseVersion: number;
  initialContent: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (content: string, note: string | undefined) => void;
}): JSX.Element {
  useLocale();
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
        <div ref={modeTabs} className="artifact-fab-segment" role="tablist" aria-label={t("Artifact edit mode")}>
          <button
            type="button"
            className={preview ? "is-selected" : undefined}
            role="tab"
            aria-selected={preview}
            data-testid="artifact-revise-preview-toggle"
            onClick={() => setPreview(true)}
          >
            <EyeIcon size={14} aria-hidden /> {t("Preview")}
          </button>
          <button
            type="button"
            className={!preview ? "is-selected" : undefined}
            role="tab"
            aria-selected={!preview}
            data-testid="artifact-revise-edit-toggle"
            onClick={() => setPreview(false)}
          >
            <PencilSimpleIcon size={14} aria-hidden /> {t("Edit")}
          </button>
        </div>
        <IconButton floating label={t("Cancel editing")} icon={XIcon} onClick={props.onCancel} />
        <IconButton
          floating
          label={t("Save as v{version}", { version: props.baseVersion + 1 })}
          icon={CheckIcon}
          disabled={props.busy || !content}
          onClick={() => props.onSubmit(content, note.trim() ? note : undefined)}
        />
      </div>
      {preview && (
        <div className="artifact-content-markdown" data-testid="artifact-revise-preview">
          {content.trim()
            ? <MarkdownText content={content} />
            : <span className="artifact-revise-preview-empty">{t("Nothing to preview yet.")}</span>}
        </div>
      )}
      {/* Hidden rather than unmounted so undo history, caret and scroll survive Preview. */}
      <textarea
        id="artifact-revise-content"
        className="artifact-content-edit-textarea"
        aria-label={t("Artifact content for v{version}", { version: props.baseVersion + 1 })}
        hidden={preview}
        data-unsaved={content !== initial || undefined}
        value={content}
        onChange={(event) => setContent(event.target.value)}
      />
      <label className="artifact-revision-note">
        <span>{t("Revision note")}</span>
        <input
          value={note}
          aria-label={t("Revision note")}
          placeholder={t("Optional")}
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
