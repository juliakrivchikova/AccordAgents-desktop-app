import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClockCounterClockwiseIcon } from "@phosphor-icons/react";

import type { ArtifactDraftContent, ArtifactDraftView, ArtifactError, PublishedArtifactReadResult } from "../../../shared/types";
import { artifactMemberLabel, versionSigners } from "../../../shared/artifacts";
import { compareWhole } from "../../../shared/documentComparison";
import { isDraft } from "../../../shared/paperStatus";
import { CARD_STOP, CHANGE_STOP, useArtifactChanges, useArtifactShown, useTextStops, type ArtifactChanges, type OpenedArtifact } from "./artifact-changes";
import { ArtifactContentSurface, PaperActions } from "./artifact-content-surface";
import type { ArtifactLocking } from "./artifact-locks";
import { ArtifactDecisionsContext, useArtifactDecisions } from "./artifact-decisions";
import { ArtifactRevisionSurface } from "./artifact-revision";
import { ArtifactText } from "./artifact-text";
import { ComparedNames, comparedView, ComparedViewSelect } from "./compared-view";
import { NewerPaperLine, NewerPaperWindow } from "./newer-paper";
import type { NewerTextState } from "./newer-text";
import { PaperChangeWindow } from "./paper-change-window";
import { PaperFilesList } from "./paper-files-list";
import type { PaperTextId } from "./paper-memory";
import { PaperFilesContext } from "./paper-picture";
import { comparedOptions } from "./paper-versions";
import { SignOffer } from "./sign-offer";
import { TextHint } from "./text-actions";
import { TextStrip } from "./text-strip";
import type { PaperActs } from "./use-paper-acts";
import type { PaperFiles } from "./use-paper-files";
import { usePaperProgress } from "./use-paper-progress";
import type { EditBase } from "./use-text-edit";
import type { PaperEditing } from "./use-words-edit";
import { useGoneWords } from "../comments/use-gone-words";
import { Delayed } from "@/components/ui/delayed";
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

/** What the window of papers adds to a text (PaperPane). */
export interface WideText {
  /** Where the buttons of the text stand there. */
  acts: Element | null;
  /** Too narrow for two texts side by side. */
  isNarrow: boolean;
}

export interface ArtifactDetailViewProps {
  detail: PublishedArtifactReadResult & Pick<OpenedArtifact, "read">;
  drafts: ArtifactDraftView[];
  selectedDraftId?: string;
  draftError?: ArtifactError;
  mode: "view" | "revise";
  busy: boolean;
  canEdit: boolean;
  /** The version on screen, when the User can sign it. */
  signVersion?: number;
  /** What her edit of the text is an edit of. */
  base: EditBase;
  /** The text as she has it in that edit now. */
  edited?: string;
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
  /** Keeps what an older version is compared with. */
  compareOlderWith?: (text: PaperTextId) => void;
  /** Behind another tab: it asks nothing there, and nobody reads it. */
  isHidden?: boolean;
  /** What a change or a newer text asks is asked in another window. */
  isAskedElsewhere?: boolean;
  wide?: WideText;
  onStartRevise: () => void;
  onSubmitRevise: (content: string, note: string | undefined) => Promise<boolean>;
  onCancelForm: () => void;
  onSign: () => void;
  onShowVersion: (version: number) => void;
  onShowDiffChange: (showDiff: boolean) => void;
  onReload: () => void;
}

export function ArtifactDetailView(props: ArtifactDetailViewProps): JSX.Element {
  useLocale();
  const { detail, files: { files, adding, add }, wide } = props;
  const isAsking = !props.isHidden && !props.isAskedElsewhere;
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
  const { newer, isAsked, stay, open: openNewer = () => undefined } = props.newerText ?? {};
  const since = useArtifactChanges(detail, props.onReload, props.compareOlderWith);
  // Beside a newer text, that the one she signed has no changes since itself says nothing.
  const changes = newer && since?.since === `version:${detail.version.version}` ? undefined : since;
  const view = comparedView.use();
  const canBePair = reading && wide !== undefined && !wide.isNarrow && changes !== undefined && !changes.isHidden;
  const isPair = canBePair && view === "pair";
  const comparedWith = isPair ? detail.read : undefined;
  const beside = useMemo(() => comparedWith && { ...comparedWith, ...compareWhole(comparedWith.content, detail.version.content) }, [comparedWith, detail.version.content]);
  // An older version that is looked up is not what she read last.
  useArtifactShown(detail.summary.id, reading && !props.isHidden && !(viewingOlder && detail.read?.isOffered) ? detail.version.versionEventId : undefined);
  const earlier = comparedOptions({ ...detail.summary, headVersion: detail.version.version }, detail.history ?? [], props.drafts);
  const asked = useArtifactDecisions(detail);
  const { questions, answers, isHidden } = changes ?? {};
  const decisions = useMemo(() => ({ ...asked, ...(questions && answers && !isHidden ? { marks: { questions, answers } } : {}) }), [asked, questions, answers, isHidden]);
  const progress = usePaperProgress(detail, asked.anew, props.edited !== undefined);
  const body = useRef<HTMLDivElement>(null);
  const changeStops = useTextStops(body, CHANGE_STOP, { of: `${detail.version.versionEventId} ${changes?.since}` });
  const cardStops = useTextStops(body, CARD_STOP);
  const [foldSlot, setFoldSlot] = useState<HTMLSpanElement | null>(null);
  const hasSigners = versionSigners(detail.summary.approval).length > 0;
  const hasLocks = Boolean(detail.locks?.length);
  const hasActionsInStrip = !wide && reading && (decisions.open > 0 || hasLocks);
  const isRevising = props.mode === "revise";
  const readContent = isRevising ? props.edited ?? detail.version.content : selectedDraftContent?.content ?? detail.version.content;
  const actions = (
    // An older version of a paper with a status is only read: what is open to change is the newest text.
    <PaperActions content={wide ? readContent : detail.version.content} floating={!wide && !hasActionsInStrip} size={hasActionsInStrip ? "xs" : "sm"} disabled={props.busy} publish={props.publish} onSign={props.signVersion === undefined ? undefined : props.onSign}
      isRevising={isRevising} onRevise={props.canEdit && !selectedDraft && !(viewingOlder && detail.summary.paper) ? props.onStartRevise : undefined} />
  );
  useGoneWords(detail, reading && isAsking && detail.version.version === headVersion, beside);
  // Over its differences too: the server holds the change for as long as the Draft is on screen in any way.
  const change = !selectedDraft && !viewingOlder && props.mode !== "revise" ? detail.summary.paper?.change : undefined;
  // Asked here, it stays with what she has written of it, though she looks at the paper in another window meanwhile.
  const askedHere = useRef<string>();
  if (isAsking) askedHere.current = change?.id;
  const isChangeAsked = isAsking || (!props.isHidden && askedHere.current === change?.id);

  return (
    <PaperFilesContext.Provider value={paper}>
    {wide?.acts && createPortal(actions, wide.acts)}
    {change && isChangeAsked && <PaperChangeWindow key={change.id} detail={detail} change={change} onDecided={props.onReload} />}
    {newer && isAsked && isAsking && <NewerPaperWindow name={detail.summary.name} newer={newer} version={detail.version.version} onOpen={openNewer} onStay={stay!} />}
    <SignOffer detail={detail} progress={progress} isRead={isAsking && !selectedDraft && !viewingOlder && !props.showDiff} onDone={props.onReload} />
    {newer && !selectedDraft && <NewerPaperLine area={body} newer={newer} version={detail.version.version} onOpen={openNewer} />}
    {reading && (changes || hasActionsInStrip || (wide && (decisions.open > 0 || hasLocks))) && (
      <TextStrip decisions={decisions.open} hasLocks={hasLocks} progress={progress} changes={changes} earlier={earlier} cardStops={cardStops} changeStops={changeStops} foldSlot={setFoldSlot} actions={hasActionsInStrip && actions} beside={beside} view={canBePair && <ComparedViewSelect />} />
    )}
    {isPair && <ComparedNames detail={detail} changes={changes!} earlier={earlier} onShowVersion={props.onShowVersion} />}
    <div ref={body} className="artifacts-panel-body artifact-detail" data-pair={isPair || undefined} tabIndex={0} aria-label={t("Paper details")}>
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
              actions={!wide && <PaperActions floating content={selectedDraftContent.content} />}
            />
          ) : (
            <div className="artifact-draft-unavailable">{t("Proposal content is unavailable.")}</div>
          )}
        </>
      ) : props.mode === "revise" ? (
        <ArtifactRevisionSurface
          key={`revise-${detail.summary.id}`}
          detail={detail}
          base={props.base}
          isWide={wide !== undefined}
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
              actions={!wide && !hasActionsInStrip && actions}
            >
              <ArtifactDecisionsContext.Provider value={decisions}>
                <ArtifactText
                  detail={detail}
                  changes={changes && !changes.isHidden ? changes.list : NO_CHANGES}
                  currentChange={changeStops.current}
                  locking={viewingOlder ? undefined : props.locking}
                  editing={viewingOlder ? undefined : props.editing}
                  foldSlot={foldSlot}
                  beside={beside}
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
