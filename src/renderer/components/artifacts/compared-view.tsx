import { storedValue } from "../../lib/stored-value";
import { t, useLocale } from "../../lib/i18n";
import type { PublishedArtifactReadResult } from "../../../shared/types";
import { AppSelect } from "../primitives/app-select";
import type { ArtifactChanges } from "./artifact-changes";
import { comparedName, versionOptions, type ComparedOption } from "./paper-versions";

/** How the window of papers shows what changed: two texts, or one with the changes marked in it. */
export type ComparedView = "pair" | "unified";

/** The one she picked last, for every paper. */
export const comparedView = storedValue<ComparedView>("accordagents.papers.view.v1", (kept) => (kept === "unified" ? "unified" : "pair"));

export const ComparedViewSelect = (): JSX.Element => {
  useLocale();
  return (
    <AppSelect variant="ghost" value={comparedView.use()} placeholder={t("View of the changes")} testId="paper-view"
      options={[{ value: "pair", label: t("Side by side") }, { value: "unified", label: t("Unified") }]}
      onValueChange={(value) => comparedView.write(value as ComparedView)} />
  );
};

interface ComparedNamesProps {
  detail: PublishedArtifactReadResult;
  changes: ArtifactChanges;
  /** What the one on the right can be compared with. */
  earlier: ComparedOption[];
  onShowVersion: (version: number) => void;
}

/** Over two texts side by side: which they are, each picked there. */
export const ComparedNames = ({ detail, changes: { since, compareWith }, earlier, onShowVersion }: ComparedNamesProps): JSX.Element => {
  useLocale();
  return (
    <div className="compared-names">
      <span>
        <AppSelect variant="ghost" value={since} valueLabel={comparedName(since, earlier, t("The text you last saw"))} options={earlier} placeholder={t("Compare with")} testId="paper-before" onValueChange={(value) => compareWith(value as ComparedOption["value"])} />
      </span>
      <span>
        <AppSelect variant="ghost" value={`version:${detail.version.version}`} options={versionOptions(detail)} placeholder={t("Version")} testId="paper-after" onValueChange={(value) => onShowVersion(Number(value.slice("version:".length)))} />
      </span>
    </div>
  );
};
