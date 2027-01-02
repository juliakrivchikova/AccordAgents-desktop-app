import { SealCheckIcon } from "@phosphor-icons/react";

import { artifactMemberLabel, computeArtifactApproval } from "../../../shared/artifacts";
import { ARTIFACT_USER_MEMBER, type ArtifactDraftView, type ArtifactSummary, type ArtifactVersionMeta, type PublishedArtifactReadResult } from "../../../shared/types";
import { t, tc, tOwn, useLocale } from "../../lib/i18n";
import type { AppSelectOption } from "../primitives/app-select";
import type { PaperTextId } from "./paper-memory";

// The versions of a paper and its members' proposals as its lists name them:
// the Version menu, and the texts the one on screen is compared with.

// One for all: a paper has a hundred versions, and each new one of these takes as long as they all do with it.
const WHEN = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function formatWhen(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? WHEN.format(timestamp) : value;
}

/** Who wrote a version and when. */
export const artifactVersionMeta = ({ author, createdAt }: Pick<ArtifactVersionMeta, "author" | "createdAt">): string =>
  `${tOwn(artifactMemberLabel(author), "User")} · ${formatWhen(createdAt)}`;

/** Its author named as a person is, not by the handle: "Proposal by Codex" (the picture the User approved, 2027-01-01). */
export const proposalLabel = ({ author }: Pick<ArtifactDraftView, "author">): string =>
  t("Proposal by {author}", { author: author === ARTIFACT_USER_MEMBER ? t("User") : author.charAt(0).toUpperCase() + author.slice(1) });

const proposalVersion = ({ forVersion = 1 }: Pick<ArtifactDraftView, "forVersion">): number => forVersion;

/** The version a proposal is for; one for the Draft is for the version that will be. */
export const proposalFor = (draft: Pick<ArtifactDraftView, "forVersion">): string => t("For {version}", { version: `v${proposalVersion(draft)}` });

/** Who signed a published version: everyone asked, the User, others, or nobody yet (the User, 2027-01-01). */
export const VersionMark = ({ version: { signatures }, signers }: { version: Pick<ArtifactVersionMeta, "signatures">; signers: readonly string[] }): JSX.Element => {
  useLocale();
  const isSigned = signers.length > 0 && computeArtifactApproval([...signers], signatures).state === "approved";
  const isByUser = signatures.some(({ signer }) => signer === ARTIFACT_USER_MEMBER);
  if (isSigned || isByUser) return <span className="artifact-version-signed is-complete"><SealCheckIcon size={13} aria-hidden />{t(isSigned ? "Signed" : "Signed by you")}</span>;
  return (
    <span className="artifact-version-signed">
      {signatures.length ? t("Signed by {names}", { names: signatures.map(({ signer }) => artifactMemberLabel(signer)).join(", ") }) : tc("paper", "Published")}
    </span>
  );
};

/** A text as the list to compare with has it. */
export type ComparedOption = AppSelectOption & { value: PaperTextId };

/**
 * What the newest text of a paper can be compared with, newest first, each
 * proposal under the version it was made for: it came before that version, and
 * one for the version to come is first. Not the Draft: while it is open, what
 * is new in it is marked anyway.
 */
export function comparedOptions({ headVersion, approval, paper }: Pick<ArtifactSummary, "headVersion" | "approval" | "paper">, history: readonly ArtifactVersionMeta[], drafts: readonly ArtifactDraftView[]): ComparedOption[] {
  const madeAt = ({ submittedAt, updatedAt }: ArtifactDraftView): string => submittedAt ?? updatedAt;
  const proposals = drafts.filter((draft) => draft.hasContent && draft.state === "submitted").sort((left, right) => Date.parse(madeAt(right)) - Date.parse(madeAt(left)));
  const optionsOf = (isFor: (version: number) => boolean): ComparedOption[] => proposals.filter((draft) => isFor(proposalVersion(draft))).map((draft) => ({
    value: `proposal:${draft.id}`, label: proposalLabel(draft), description: `${proposalFor(draft)} · ${formatWhen(madeAt(draft))}`
  }));
  const isSignedByUser = ({ signatures }: ArtifactVersionMeta): boolean => signatures.some(({ signer }) => signer === ARTIFACT_USER_MEMBER);
  const earlier = history.filter(({ version }) => version < headVersion).sort((left, right) => right.version - left.version);
  return [
    ...optionsOf((version) => version >= headVersion),
    ...earlier.flatMap((version): ComparedOption[] => [{
      value: `version:${version.version}`, label: `v${version.version}`, description: artifactVersionMeta(version),
      // A server of before statuses says nothing of who else signed.
      mark: paper || isSignedByUser(version) ? <VersionMark version={version} signers={paper ? approval.requiredSigners : []} /> : undefined
    }, ...optionsOf((proposed) => proposed === version.version)])
  ];
}

/** The versions of a paper, newest first, for the one that is read beside an earlier text. */
export const versionOptions = ({ summary: { headVersion, approval, paper }, history = [] }: Pick<PublishedArtifactReadResult, "summary" | "history">): AppSelectOption[] =>
  [...history].sort((left, right) => right.version - left.version).map((version) => ({
    value: `version:${version.version}`, label: version.draft && version.version === headVersion ? t("Draft") : `v${version.version}`, description: artifactVersionMeta(version),
    mark: paper && !version.draft ? <VersionMark version={version} signers={approval.requiredSigners} /> : undefined
  }));

/** What a text is called within a line: "2 changes since v1". `lastSeen` is the one that is no version. */
export function comparedName(id: PaperTextId, options: readonly ComparedOption[], lastSeen = t("you last looked")): string {
  const option = options.find(({ value }) => value === id);
  return option?.label ?? (id.startsWith("version:") ? `v${id.slice("version:".length)}` : lastSeen);
}
