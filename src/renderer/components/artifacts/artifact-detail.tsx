import { useId, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { CaretDownIcon, CaretUpIcon, ClockCounterClockwiseIcon } from "@phosphor-icons/react";

import type { ArtifactDraftContent, ArtifactDraftView, ArtifactError, ArtifactVersionMeta, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberLabel, decisionsNeeded, textApproved, versionSigners } from "../../../shared/artifacts";
import { approvedPercent } from "../../../shared/lockedPieces";
import { useArtifactChanges, useArtifactShown, useTextStops, type ArtifactChanges, type OpenedArtifact } from "./artifact-changes";
import { ArtifactContentSurface, PaperActions } from "./artifact-content-surface";
import type { ArtifactLocking } from "./artifact-locks";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactRevisionSurface } from "./artifact-revision";
import { ArtifactText } from "./artifact-text";
import { artifactVersionMeta, signedByUserMark } from "./artifact-version-selector";
import { PaperFilesList } from "./paper-files-list";
import { PaperFilesContext } from "./paper-picture";
import { TextHint } from "./text-actions";
import type { PaperFiles } from "./use-paper-files";
import type { PaperEditing } from "./use-words-edit";
import { AppSelect } from "../primitives/app-select";
import { IconButton } from "../primitives/icon-button";
import { Delayed } from "@/components/ui/delayed";
import { ProgressRing } from "@/components/ui/progress-ring";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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

/** "21 changes since v1": the version is picked in the line itself (the User, 2026-12-31). */
const ChangesSince = ({ changes: { list, since, compareWith }, earlier }: { changes: ArtifactChanges; earlier: readonly ArtifactVersionMeta[] }): JSX.Element => {
  const count = list.length;
  const line = count === 0 ? t("No changes since {version}") : t(count === 1 ? "{count} change since {version}" : "{count} changes since {version}", { count });
  const [before = "", after = ""] = line.split("{version}");
  return (
    <span className="artifact-text-strip-since">
      <span role="status">{before.trim()}</span>
      <AppSelect
        variant="ghost"
        value={String(since)}
        options={earlier.map((version) => ({ value: String(version.version), label: `v${version.version}`, description: artifactVersionMeta(version), mark: signedByUserMark(version) }))}
        placeholder={t("Compare with")}
        testId="artifact-changes-since"
        onValueChange={(value) => compareWith(Number(value))}
      />
      {after.trim() && <span>{after.trim()}</span>}
    </span>
  );
};

/** How much of the text she approved: the words are in its hint (the User, 2027-01-01). */
const Approved = ({ percent }: { percent: number }): JSX.Element => (
  <Tooltip>
    <TooltipTrigger asChild>
      <span role="status"><ProgressRing value={percent} tone="success" /><span aria-hidden>{percent}%</span><span className="sr-only">{t(textApproved(percent))}</span></span>
    </TooltipTrigger>
    <TooltipContent side="bottom">{t("Approved & locked")}</TooltipContent>
  </Tooltip>
);

/** What the text under it asks of the User, how much of it she approved and what is new in it, the way through both, and what she does with it. */
const TextStrip = ({ decisions, hasLocks, approved, changes, earlier, foldSlot, actions, onStep }: {
  decisions: number;
  hasLocks: boolean;
  /** In percent, once she approved any of it. */
  approved?: number;
  changes?: ArtifactChanges;
  /** The versions the current one can be compared with, newest first. */
  earlier: readonly ArtifactVersionMeta[];
  /** Where the text puts the button that folds all she approved (FoldAll). */
  foldSlot: Ref<HTMLSpanElement>;
  actions: ReactNode;
  onStep: (isBack: boolean) => void;
}): JSX.Element => {
  const switchId = useId();
  const hasChanges = Boolean(changes?.list.length);
  const hasStops = decisions > 0 || (hasChanges && !changes!.isHidden);
  return (
    <div className="artifact-text-strip">
      {(decisions > 0 || changes) && (
        <>
          <IconButton size="xs" icon={CaretUpIcon} label={tc("text", "Previous")} tooltip={tc("text", "Previous")} disabled={!hasStops} onClick={() => onStep(true)} />
          <IconButton size="xs" icon={CaretDownIcon} label={tc("text", "Next")} tooltip={tc("text", "Next")} disabled={!hasStops} onClick={() => onStep(false)} />
        </>
      )}
      <div className="artifact-text-strip-words">
        {decisions > 0 && <strong role="status">{t(decisionsNeeded(decisions))}</strong>}
        {hasLocks && <span className="artifact-text-strip-approved">{approved !== undefined && <Approved percent={approved} />}<span ref={foldSlot} className="contents" /></span>}
        {actions && <div className="artifact-text-strip-actions">{actions}</div>}
        {changes && (
          <div className="artifact-text-strip-changes">
            <ChangesSince changes={changes} earlier={earlier} />
            {/* Beside "3 decisions needed" or "41%" the words give way in a narrow panel: the switch says them itself. */}
            <label htmlFor={switchId}>{t("Show changes")}</label>
            <Switch id={switchId} aria-label={t("Show changes")} title={decisions > 0 || hasLocks ? t("Show changes") : undefined} checked={!changes.isHidden} disabled={!hasChanges} onChange={changes.toggle} />
          </div>
        )}
      </div>
    </div>
  );
};

export function ArtifactDetailView(props: {
  detail: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">;
  drafts: ArtifactDraftView[];
  selectedDraftId?: string;
  draftError?: ArtifactError;
  mode: "view" | "revise";
  busy: boolean;
  canEdit: boolean;
  /** The version on screen, when the User can sign it: here where nobody else signs, else in the row of signers (ArtifactSubject). */
  signVersion?: number;
  reviseBase: number;
  compare?: ArtifactCompareState;
  showDiff: boolean;
  locking?: ArtifactLocking;
  editing?: PaperEditing;
  /** What of the text stands selected as its editor opens. */
  reviseAt?: { from: number; to: number };
  files: PaperFiles;
  onStartRevise: () => void;
  onSubmitRevise: (content: string, note: string | undefined) => Promise<boolean>;
  onCancelForm: () => void;
  onSign: () => void;
  onShowVersion: (version: number) => void;
  onShowDiffChange: (showDiff: boolean) => void;
  onReload: () => void;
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
  // A background publish can move the version on screen while a diff for the previous
  // pair is still in `compare`. Caption, aria-label and body all read from `diffPair`, so
  // they can never describe one pair while showing another; a mismatch reads as loading
  // until the panel's recompute lands.
  const staleDiff = props.compare !== undefined && props.compare.toVersion !== detail.version.version;
  const diffPair = staleDiff ? undefined : props.compare;
  // The current version is on screen as it is read.
  const reading = !selectedDraft && !viewingOlder && props.mode !== "revise" && !props.showDiff;
  const changes = useArtifactChanges(detail, props.onReload);
  useArtifactShown(detail.summary.id, reading ? headVersion : undefined);
  const earlier = useMemo(() => (detail.history ?? []).filter(({ version }) => version < headVersion).sort((left, right) => right.version - left.version), [detail.history, headVersion]);
  const decisions = useArtifactDecisions(detail);
  const approved = useMemo(() => approvedPercent(detail.version.content, detail.locks), [detail.version.content, detail.locks]);
  const body = useRef<HTMLDivElement>(null);
  const stops = useTextStops(body);
  const [foldSlot, setFoldSlot] = useState<HTMLSpanElement | null>(null);
  const hasSigners = versionSigners(detail.summary.approval).length > 0;
  const hasLocks = Boolean(detail.locks?.length);
  const hasActionsInStrip = reading && (decisions.open > 0 || hasLocks);
  const actions = (
    <PaperActions content={detail.version.content} floating={!hasActionsInStrip} disabled={props.busy} signVersion={hasSigners ? undefined : props.signVersion} onSign={props.onSign}
      onRevise={props.canEdit ? props.onStartRevise : undefined} />
  );

  return (
    <PaperFilesContext.Provider value={paper}>
    {reading && (changes || hasActionsInStrip) && (
      <TextStrip decisions={decisions.open} hasLocks={hasLocks} approved={approved} changes={changes} earlier={earlier} foldSlot={setFoldSlot} actions={hasActionsInStrip && actions} onStep={stops.step} />
    )}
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
          <button type="button" className="artifact-secondary-action" onClick={props.onReload}>{t("Retry")}</button>
        </div>
      ) : null}
      {selectedDraft ? (
        <>
          {selectedDraftContent ? (
            <ArtifactContentSurface
              content={selectedDraftContent.content}
              testId="artifact-draft-content"
              actions={<PaperActions floating content={selectedDraftContent.content} />}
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
          selected={props.reviseAt}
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
              asksSignatures={hasSigners}
              actions={!hasActionsInStrip && actions}
            >
              <ArtifactDecisionsContext.Provider value={decisions}>
                <ArtifactText
                  detail={detail}
                  changes={changes && !changes.isHidden ? changes.list : NO_CHANGES}
                  currentChange={stops.current}
                  locking={viewingOlder ? undefined : props.locking}
                  editing={viewingOlder ? undefined : props.editing}
                  foldSlot={foldSlot}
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
