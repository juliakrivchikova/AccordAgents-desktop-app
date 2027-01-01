import { useId, useMemo, useRef } from "react";
import { ClockCounterClockwiseIcon } from "@phosphor-icons/react";

import type { ArtifactDraftContent, ArtifactDraftView, ArtifactError, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberLabel, decisionsNeeded, textApproved, versionSigners } from "../../../shared/artifacts";
import { approvedPercent } from "../../../shared/lockedPieces";
import { isDraft } from "../../../shared/paperStatus";
import { CARD_STOP, CHANGE_STOP, useArtifactChanges, useArtifactShown, useStopsInSight, useTextStops, type ArtifactChanges, type OpenedArtifact, type TextStops } from "./artifact-changes";
import { ArtifactContentSurface } from "./artifact-content-surface";
import type { ArtifactLocking } from "./artifact-locks";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactRevisionSurface } from "./artifact-revision";
import { ArtifactText } from "./artifact-text";
import { NewerPaperLine, NewerPaperWindow } from "./newer-paper";
import type { NewerTextState } from "./newer-text";
import { PaperChangeWindow } from "./paper-change-window";
import { PaperFilesList } from "./paper-files-list";
import { PaperFilesContext } from "./paper-picture";
import { comparedName, comparedOptions, type ComparedOption } from "./paper-versions";
import { StepArrows } from "./step-arrows";
import { TextHint } from "./text-actions";
import type { PaperActs } from "./use-paper-acts";
import type { PaperFiles } from "./use-paper-files";
import { useTextStays } from "./use-text-stays";
import type { PaperEditing } from "./use-words-edit";
import { useGoneWords } from "../comments/use-gone-words";
import { AppSelect } from "../primitives/app-select";
import { Delayed } from "@/components/ui/delayed";
import { ProgressRing } from "@/components/ui/progress-ring";
import { Switch } from "@/components/ui/switch";
import { appSentence, t, tOwn, useLocale } from "@/renderer/lib/i18n";

export interface ArtifactCompareState {
  fromVersion: number;
  toVersion: number;
  /** Of `toVersion`: a Draft changes under one number. */
  toRevision: string;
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

/** "21 changes since v1": what it is compared with is picked in the line itself (the User, 2026-12-31). */
const ChangesSince = ({ changes: { list, since, compareWith }, earlier }: { changes: ArtifactChanges; earlier: ComparedOption[] }): JSX.Element => {
  const count = list.length;
  const line = since.startsWith("proposal:")
    ? count === 0 ? t("No differences from {version}") : t(count === 1 ? "{count} difference from {version}" : "{count} differences from {version}", { count })
    : count === 0 ? t("No changes since {version}") : t(count === 1 ? "{count} change since {version}" : "{count} changes since {version}", { count });
  const [before = "", after = ""] = line.split("{version}");
  return (
    <span className="artifact-text-strip-since">
      <span role="status">{before.trim()}</span>
      <AppSelect
        variant="ghost"
        value={since}
        valueLabel={comparedName(since, earlier)}
        options={earlier}
        placeholder={t("Compare with")}
        testId="artifact-changes-since"
        onValueChange={(value) => compareWith(value as ComparedOption["value"])}
      />
      {after.trim() && <span>{after.trim()}</span>}
    </span>
  );
};

/** What the text under it asks of the User and how much of it she approved, and what is new in it: each with a way of its own through it (the User, 2027-01-01). */
const TextStrip = ({ decisions, approved, changes, earlier, cardStops, changeStops }: {
  decisions: number;
  /** In percent, once she approved any of it. */
  approved?: number;
  changes?: ArtifactChanges;
  /** What the current text can be compared with, newest first. */
  earlier: ComparedOption[];
  cardStops: TextStops;
  changeStops: TextStops;
}): JSX.Element => {
  const switchId = useId();
  const { standing, ...cards } = useStopsInSight(cardStops);
  const { hasPrevious, hasNext } = useStopsInSight(changeStops);
  const hasChanges = Boolean(changes?.list.length);
  const strip = useRef<HTMLDivElement>(null);
  useTextStays(strip, cardStops.area);
  return (
    <div ref={strip} className="artifact-text-strip">
      <div className="artifact-text-strip-rows">
        {(decisions > 0 || approved !== undefined) && (
          <div>
            {decisions > 0 && <StepArrows size="xs" previous={t("Previous decision")} next={t("Next decision")} {...cards} onStep={cardStops.step} />}
            {decisions > 0 && <strong role="status">{standing === undefined ? t(decisionsNeeded(decisions)) : t("Decision {number} of {count}", { number: standing, count: decisions })}</strong>}
            {approved !== undefined && <span role="status" className="artifact-text-strip-approved"><ProgressRing value={approved} tone="success" />{t(textApproved(approved))}</span>}
          </div>
        )}
        {changes && (
          <div className="artifact-text-strip-changes" data-long={!changes.since.startsWith("version:") || undefined}>
            <StepArrows size="xs" previous={t("Previous change")} next={t("Next change")} hasPrevious={hasPrevious} hasNext={hasNext} onStep={changeStops.step} />
            <ChangesSince changes={changes} earlier={earlier} />
            <label htmlFor={switchId}>{t("Show changes")}</label>
            <Switch id={switchId} aria-label={t("Show changes")} title={t("Show changes")} checked={!changes.isHidden} disabled={!hasChanges} onChange={changes.toggle} />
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
  /** The version on screen, when the User can sign it. */
  signVersion?: number;
  reviseBase: number;
  compare?: ArtifactCompareState;
  showDiff: boolean;
  locking?: ArtifactLocking;
  editing?: PaperEditing;
  /** What of the text stands selected as its editor opens. */
  reviseAt?: { from: number; to: number };
  files: PaperFiles;
  /** Of a Draft on screen. */
  publish?: PaperActs["publish"];
  /** Absent: a newer text takes its place by itself. */
  newerText?: NewerTextState;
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
  const staleDiff = props.compare !== undefined && props.compare.toRevision !== detail.version.versionEventId;
  const diffPair = staleDiff ? undefined : props.compare;
  // The newest text she opened is on screen as it is read; a newer one may wait for her.
  const reading = !selectedDraft && (!viewingOlder || detail.read !== undefined) && props.mode !== "revise" && !props.showDiff;
  const { newer, isAsked, stay } = props.newerText ?? {};
  const since = useArtifactChanges(detail, props.onReload);
  // Beside a newer text, that the one she signed has no changes since itself says nothing.
  const changes = newer && since?.since === `version:${detail.version.version}` ? undefined : since;
  useArtifactShown(detail.summary.id, reading ? detail.version.versionEventId : undefined);
  const earlier = comparedOptions({ ...detail.summary, headVersion: detail.version.version }, detail.history ?? [], props.drafts);
  const decisions = useArtifactDecisions(detail);
  const approved = useMemo(() => approvedPercent(detail.version.content, detail.locks), [detail.version.content, detail.locks]);
  const body = useRef<HTMLDivElement>(null);
  const changeStops = useTextStops(body, CHANGE_STOP);
  const cardStops = useTextStops(body, CARD_STOP);
  useGoneWords(detail);
  // Over its differences too: the server holds the change for as long as the Draft is on screen in any way.
  const change = !selectedDraft && !viewingOlder && props.mode !== "revise" ? detail.summary.paper?.change : undefined;
  const openNewer = (): void => {
    stay!();
    props.onShowVersion(newer!.version);
  };

  return (
    <PaperFilesContext.Provider value={paper}>
    {change && <PaperChangeWindow key={change.id} detail={detail} change={change} onDecided={props.onReload} />}
    {newer && isAsked && <NewerPaperWindow name={detail.summary.name} newer={newer} version={detail.version.version} onOpen={openNewer} onStay={stay!} />}
    {newer && !selectedDraft && <NewerPaperLine area={body} newer={newer} version={detail.version.version} onOpen={openNewer} />}
    {reading && (changes || decisions.open > 0 || approved !== undefined) && <TextStrip decisions={decisions.open} approved={approved} changes={changes} earlier={earlier} cardStops={cardStops} changeStops={changeStops} />}
    <div ref={body} className="artifacts-panel-body artifact-detail" tabIndex={0} aria-label={t("Paper details")}>
      {selectedDraft || (viewingOlder && !newer) ? (
        <div className="artifact-view-notice" role="status" data-testid="artifact-view-notice">
          <ClockCounterClockwiseIcon size={14} aria-hidden />
          <span>
            {selectedDraft
              ? withStrong(t("Viewing a proposal by {author}"), "{author}", artifactMemberText(selectedDraft.author))
              : withStrong(t("Viewing {version} · not the current version"), "{version}", `v${detail.version.version}`)}
          </span>
          <button type="button" className="artifact-link-button" onClick={() => props.onShowVersion(headVersion)}>
            {isDraft(detail.summary) ? t("Back to the draft") : t("Back to v{version}", { version: headVersion })}
          </button>
        </div>
      ) : null}
      {props.draftError ? (
        <div className="artifact-draft-error" role="alert">
          <span>{t("Proposals could not be loaded: {message}", { message: props.draftError.message })}</span>
          <button type="button" className="artifact-secondary-action" onClick={props.onReload}>{t("Retry")}</button>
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
            <div className="artifact-draft-unavailable">{t("Proposal content is unavailable.")}</div>
          )}
        </>
      ) : props.mode === "revise" ? (
        <ArtifactRevisionSurface
          key={`revise-${detail.summary.id}`}
          baseVersion={props.reviseBase}
          isIntoDraft={Boolean(detail.summary.paper)}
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
              asksSignatures={versionSigners(detail.summary.approval).length > 0}
              // An older version of a paper with a status is only read: what is open to change is the newest text.
              onRevise={props.canEdit && !(viewingOlder && detail.summary.paper) ? props.onStartRevise : undefined}
              reviseDisabled={props.busy}
              // With a status it stands with the signers (SignableRow).
              onSign={props.signVersion === undefined || detail.summary.paper ? undefined : props.onSign}
              publish={props.publish}
            >
              <ArtifactDecisionsContext.Provider value={decisions}>
                <ArtifactText
                  detail={detail}
                  changes={changes && !changes.isHidden ? changes.list : NO_CHANGES}
                  currentChange={changeStops.current}
                  locking={viewingOlder ? undefined : props.locking}
                  editing={viewingOlder ? undefined : props.editing}
                />
              </ArtifactDecisionsContext.Provider>
              <PaperFilesList content={detail.version.content} files={files} adding={adding} onAdd={props.canEdit && !viewingOlder ? add : undefined} />
            </ArtifactContentSurface>
          )}
        </>
      )}
    </div>
    {reading && !viewingOlder && props.locking?.lock && <TextHint />}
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
