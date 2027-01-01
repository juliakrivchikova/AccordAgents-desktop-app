import type { ReactNode } from "react";
import { SealCheckIcon, CheckIcon, CaretRightIcon, ClockCounterClockwiseIcon } from "@phosphor-icons/react";
import { DropdownMenu } from "radix-ui";

import { t, useLocale, type AppText, appSentence, tOwn } from "@/renderer/lib/i18n";
import { ARTIFACT_USER_MEMBER, type ArtifactDraftView, type ArtifactVersionMeta } from "../../../shared/types";
import { artifactMemberLabel, computeArtifactApproval, versionSigners } from "../../../shared/artifacts";
import { ALLOWED_CHANGE_NOTE } from "../../../shared/lockedChange";

export interface ArtifactPickerEntry {
  value: string;
  title: string;
  meta: string;
  note?: string;
  signed?: { count: number; required: number };
}

export interface ArtifactSubtitleParts {
  prefix: string;
  strong: string;
  suffix: string;
}

const VERSION_PREFIX = "version:";
const DRAFT_PREFIX = "draft:";

export function artifactVersionEntryValue(version: number): string {
  return `${VERSION_PREFIX}${version}`;
}

export function artifactDraftEntryValue(draftId: string): string {
  return `${DRAFT_PREFIX}${draftId}`;
}

function formatWhen(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : value;
}

/** Who wrote a version and when. */
export const artifactVersionMeta = ({ author, createdAt }: Pick<ArtifactVersionMeta, "author" | "createdAt">): string =>
  `${tOwn(artifactMemberLabel(author), "User")} · ${formatWhen(createdAt)}`;

/** Marks the versions the User signed among those to compare with (the User, 2026-12-31). */
export const signedByUserMark = ({ signatures }: Pick<ArtifactVersionMeta, "signatures">): JSX.Element | undefined =>
  signatures.some(({ signer }) => signer === ARTIFACT_USER_MEMBER)
    ? <span className="artifact-version-signed is-complete"><SealCheckIcon size={13} aria-hidden />{t("Signed by you")}</span>
    : undefined;

export function artifactDraftLabel(draft: ArtifactDraftView): string {
  return t("Draft by {author}", { author: tOwn(artifactMemberLabel(draft.author), "User") });
}

function draftStateLabel(draft: ArtifactDraftView): string {
  return t(appSentence(`${draft.state.charAt(0).toUpperCase()}${draft.state.slice(1)}`));
}

// Rows of the header's version picker: every version (newest first) and every draft.
export function artifactPickerEntries(props: {
  history: ArtifactVersionMeta[];
  drafts: ArtifactDraftView[];
  headVersion?: number;
  requiredSigners?: string[];
}): { versions: ArtifactPickerEntry[]; drafts: ArtifactPickerEntry[] } {
  const signedOf = ({ signatures }: ArtifactVersionMeta): ArtifactPickerEntry["signed"] => {
    const signers = versionSigners(computeArtifactApproval(props.requiredSigners ?? [], signatures));
    return signers.length ? { count: signers.filter(({ signed }) => signed).length, required: signers.length } : undefined;
  };
  const versions = [...props.history].sort((left, right) => right.version - left.version).map((version) => ({
    value: artifactVersionEntryValue(version.version),
    title: version.version === props.headVersion ? t("v{version} · Current", { version: version.version }) : `v${version.version}`,
    meta: artifactVersionMeta(version),
    note: version.note && tOwn(version.note, ALLOWED_CHANGE_NOTE),
    signed: signedOf(version)
  }));
  const drafts = props.drafts.map((draft) => ({
    value: artifactDraftEntryValue(draft.id),
    title: artifactDraftLabel(draft),
    meta: `${draftStateLabel(draft)} · ${formatWhen(draft.submittedAt ?? draft.updatedAt)}`
  }));
  return { versions, drafts };
}

export function selectArtifactPickerEntry(
  value: string,
  onShowVersion: (version: number) => void,
  onShowDraft: (draftId: string) => void
): void {
  if (value.startsWith(VERSION_PREFIX)) {
    const version = Number(value.slice(VERSION_PREFIX.length));
    if (Number.isFinite(version)) {
      onShowVersion(version);
    }
    return;
  }
  if (value.startsWith(DRAFT_PREFIX)) {
    const draftId = value.slice(DRAFT_PREFIX.length);
    if (draftId) {
      onShowDraft(draftId);
    }
  }
}

// The version line: shown in the title menu's Version entry.
export function artifactSubtitleParts(input: {
  lifecycle: "published" | "collecting_drafts";
  archived: boolean;
  version?: { version: number; author: string };
  draft?: ArtifactDraftView;
  submittedDraftCount: number;
  requiredDraftCount: number;
  updatedLabel: AppText;
}): ArtifactSubtitleParts {
  const archived = input.archived ? `${t("Archived")} · ` : "";
  const draftLabel = input.draft ? artifactDraftLabel(input.draft) : "";
  if (input.lifecycle === "collecting_drafts") {
    const progress = t("Collecting drafts {submitted}/{required}", { submitted: input.submittedDraftCount, required: input.requiredDraftCount });
    return {
      prefix: `${archived}${progress}${draftLabel ? " · " : ""}`,
      strong: draftLabel,
      // Without the state a withdrawn or superseded draft reads as the live one.
      suffix: input.draft ? ` · ${draftStateLabel(input.draft)}` : ""
    };
  }
  if (input.draft) {
    return { prefix: archived, strong: draftLabel, suffix: ` · ${draftStateLabel(input.draft)}` };
  }
  const version = input.version;
  return {
    prefix: archived,
    strong: version ? `v${version.version}` : "",
    suffix: version ? ` ${t("by {author}", { author: tOwn(artifactMemberLabel(version.author), "User") })} · ${t(input.updatedLabel)}` : t(input.updatedLabel)
  };
}

// The "Version" entry of the artifact's title menu: every version and draft,
// with the one on screen checked. The line it shows is the old header
// subtitle ("v2 by @drew · Updated 5d ago").
export function ArtifactVersionSubmenu(props: {
  label: ReactNode;
  selectedVersion?: number;
  headVersion?: number;
  history: ArtifactVersionMeta[];
  drafts: ArtifactDraftView[];
  selectedDraftId?: string;
  requiredSigners?: string[];
  disabled?: boolean;
  onShowVersion: (version: number) => void;
  onShowDraft: (draftId: string) => void;
}): JSX.Element {
  useLocale();
  const selectedEntry = props.selectedDraftId
    ? artifactDraftEntryValue(props.selectedDraftId)
    : props.selectedVersion !== undefined ? artifactVersionEntryValue(props.selectedVersion) : "";
  const entries = artifactPickerEntries(props);
  const isEmpty = entries.versions.length === 0 && entries.drafts.length === 0;
  const selectEntry = (value: string): void => selectArtifactPickerEntry(value, props.onShowVersion, props.onShowDraft);

  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="artifact-menu-item artifact-version-subtrigger" disabled={props.disabled} data-testid="artifact-version-selector">
        <ClockCounterClockwiseIcon aria-hidden />
        <span className="artifact-menu-item-label">
          <span>{t("Version")}</span>
          <span className="artifact-version-subtrigger-meta">{props.label}</span>
        </span>
        <CaretRightIcon className="artifact-menu-chevron" aria-hidden />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent className="artifact-menu artifact-version-menu ui-motion-popup" sideOffset={6} collisionPadding={12}>
          {isEmpty && (
            <DropdownMenu.Item className="artifact-menu-item" disabled>
              <span className="artifact-menu-item-label">{t("No versions or drafts yet")}</span>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.RadioGroup value={selectedEntry} onValueChange={selectEntry}>
            {entries.versions.length > 0 && <DropdownMenu.Label className="artifact-menu-label">{t("Versions")}</DropdownMenu.Label>}
            {entries.versions.map((entry) => <ArtifactPickerRow key={entry.value} entry={entry} />)}
            {entries.versions.length > 0 && entries.drafts.length > 0 && <DropdownMenu.Separator className="artifact-menu-separator" />}
            {entries.drafts.length > 0 && <DropdownMenu.Label className="artifact-menu-label">{t("Drafts")}</DropdownMenu.Label>}
            {entries.drafts.map((entry) => <ArtifactPickerRow key={entry.value} entry={entry} />)}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

function ArtifactPickerRow({ entry }: { entry: ArtifactPickerEntry }): JSX.Element {
  useLocale();
  const complete = Boolean(entry.signed && entry.signed.count >= entry.signed.required);
  return (
    <DropdownMenu.RadioItem value={entry.value} className="artifact-menu-item artifact-version-item">
      <span className="artifact-menu-check">
        <DropdownMenu.ItemIndicator><CheckIcon size={15} aria-hidden /></DropdownMenu.ItemIndicator>
      </span>
      <span className="artifact-version-row">
        <span className="artifact-version-row-title">
          <span>{entry.title}</span>
          {entry.signed ? (
            <span className={`artifact-version-signed${complete ? " is-complete" : ""}`}>
              {complete ? <SealCheckIcon size={13} aria-hidden /> : null}
              {t("Signed {signed}/{required}", { signed: entry.signed.count, required: entry.signed.required })}
            </span>
          ) : null}
        </span>
        <span className="artifact-version-row-meta">{entry.meta}</span>
        {entry.note ? <span className="artifact-version-row-note">{entry.note}</span> : null}
      </span>
    </DropdownMenu.RadioItem>
  );
}
