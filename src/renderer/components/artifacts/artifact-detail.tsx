import { useMemo, useRef } from "react";
import { ArrowDownIcon, ClockCounterClockwiseIcon } from "@phosphor-icons/react";

import type { ArtifactDraftContent, ArtifactDraftView, ArtifactError, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberLabel, decisionsNeeded } from "../../../shared/artifacts";
import { useArtifactChanges, useTextStops, type ArtifactChanges, type OpenedArtifact } from "./artifact-changes";
import { ArtifactContentSurface } from "./artifact-content-surface";
import type { ArtifactLocking } from "./artifact-locks";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactRevisionSurface } from "./artifact-revision";
import { ArtifactText } from "./artifact-text";
import { PaperFilesList } from "./paper-files-list";
import { PaperFilesContext } from "./paper-picture";
import { TextHint } from "./text-actions";
import type { PaperFiles } from "./use-paper-files";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { appSentence, t, tc, tOwn, useLocale } from "@/renderer/lib/i18n";

export interface ArtifactCompareState {
  fromVersion: number;
  toVersion: number;
  diff?: string;
}

const NO_CHANGES: ArtifactChanges["list"] = [];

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

/** What the text under it asks of the User and what is new in it, and the way through both. */
const TextStrip = ({ decisions, changes, onNext }: { decisions: number; changes?: ArtifactChanges; onNext: () => void }): JSX.Element => (
  <div className="artifact-text-strip">
    <span role="status">
      {decisions > 0 && <strong>{t(decisionsNeeded(decisions))}</strong>}
      {changes?.label}
    </span>
    {changes && <Button type="button" variant="ghost" size="xs" onClick={changes.hide}>{t("Hide changes")}</Button>}
    <Button type="button" variant="ghost" size="xs" onClick={onNext}><ArrowDownIcon size={14} aria-hidden /> {tc("text", "Next")}</Button>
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
  files: PaperFiles;
  onStartRevise: () => void;
  onSubmitRevise: (content: string, note: string | undefined) => Promise<boolean>;
  onCancelForm: () => void;
  onSign: () => void;
  onShowVersion: (version: number) => void;
  onShowDiffChange: (showDiff: boolean) => void;
  onRetryDrafts: () => void;
}): JSX.Element {
  useLocale();
  const { detail, files: { files, adding, add } } = props;
  const { conversationId } = detail.summary;
  const paper = useMemo(() => ({ conversationId, files }), [conversationId, files]);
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
    <PaperFilesContext.Provider value={paper}>
    {reading && (changes || decisions.open > 0) && <TextStrip decisions={decisions.open} changes={changes} onNext={stops.next} />}
    <div ref={body} className="artifacts-panel-body artifact-detail" tabIndex={0} aria-label={t("Paper details")}>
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
          files={props.files}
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
            >
              <ArtifactDecisionsContext.Provider value={decisions}>
                <ArtifactText
                  detail={detail}
                  changes={changes?.list ?? NO_CHANGES}
                  currentChange={stops.current}
                  locking={viewingOlder ? undefined : props.locking}
                />
              </ArtifactDecisionsContext.Provider>
              <PaperFilesList content={detail.version.content} files={files} adding={adding} onAdd={props.canEdit && !viewingOlder ? add : undefined} />
            </ArtifactContentSurface>
          )}
        </>
      )}
    </div>
    {reading && props.locking?.lock && <TextHint />}
    </PaperFilesContext.Provider>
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
