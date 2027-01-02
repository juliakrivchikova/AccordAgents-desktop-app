import { useId, useRef, type ReactNode, type Ref } from "react";

import { ProgressRing } from "@/components/ui/progress-ring";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { decisionsNeeded, textApproved } from "../../../shared/artifacts";
import type { PaperProgress } from "../../../shared/paperProgress";
import { FileChangeCounts } from "../files/file-change-parts";
import { AppSelect } from "../primitives/app-select";
import { useStopsInSight, type ArtifactChanges, type TextStops } from "./artifact-changes";
import { comparedName, type ComparedOption } from "./paper-versions";
import { StepArrows } from "./step-arrows";
import { useTextStays } from "./use-text-stays";

/** "21 changes since v1": what it is compared with is picked in the line itself (the User, 2026-12-31). */
const ChangesSince = ({ changes: { count, since, compareWith }, earlier }: { changes: ArtifactChanges; earlier: ComparedOption[] }): JSX.Element => {
  const line = since.startsWith("proposal:")
    ? count === 0 ? t("No differences from {version}") : t(count === 1 ? "{count} difference from {version}" : "{count} differences from {version}", { count })
    : count === 0 ? t("No changes since {version}") : t(count === 1 ? "{count} change since {version}" : "{count} changes since {version}", { count });
  const [before = "", after = ""] = line.split("{version}");
  return (
    <span className="artifact-text-strip-since">
      <span role="status">{before.trim()}</span>
      <span className="artifact-text-strip-compared">
        <AppSelect
          variant="ghost"
          value={since}
          valueLabel={comparedName(since, earlier)}
          options={earlier}
          placeholder={t("Compare with")}
          testId="artifact-changes-since"
          onValueChange={(value) => compareWith(value as ComparedOption["value"])}
        />
      </span>
      {after.trim() && <span>{after.trim()}</span>}
    </span>
  );
};

/** "7 changes +8 −5", where both texts are on screen with their names over them. */
const ChangesBeside = ({ count, lines }: { count: number; lines: Lines }): JSX.Element => (
  <span className="artifact-text-strip-since">
    <span role="status">{count === 0 ? t("No changes") : t(count === 1 ? "{count} change" : "{count} changes", { count })}</span>
    <FileChangeCounts additions={lines.additions} deletions={lines.deletions} isBrief />
  </span>
);

/** How much of the text she approved: the words are in its hint (the User, 2027-01-01), and what is left until it is whole (2027-01-02). */
const Approved = ({ progress: { percent, left } }: { progress: PaperProgress }): JSX.Element => {
  const what = left.length > 0 && t("Left: {what}", { what: left.map((one) => t(one)).join(", ") });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="status"><ProgressRing value={percent} tone="success" /><span aria-hidden>{percent}%</span><span className="sr-only">{t(textApproved(percent))}{what && `. ${what}`}</span></span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex-col items-start gap-0.5"><span>{t("Approved & locked")}</span>{what && <span>{what}</span>}</TooltipContent>
    </Tooltip>
  );
};

interface Lines { additions: number; deletions: number }

interface TextStripProps {
  decisions: number;
  hasLocks: boolean;
  /** Once she approved any of it. */
  progress?: PaperProgress;
  changes?: ArtifactChanges;
  /** What the current text can be compared with, newest first. */
  earlier: ComparedOption[];
  cardStops: TextStops;
  changeStops: TextStops;
  /** Where the text puts the button that folds all she approved (FoldAll). */
  foldSlot: Ref<HTMLSpanElement>;
  /** With something asked or locked; else they lie over the text. */
  actions: ReactNode;
  /** The lines that changed, where the two texts stand side by side. */
  beside?: Lines;
  /** How the changes are shown, where there is room to pick. */
  view?: ReactNode;
}

/** What the text under it asks of the User and how much of it she approved, and what is new in it, each with a way
 *  of its own through it (the User, 2027-01-01); and what she does with the text. */
export const TextStrip = ({ decisions, hasLocks, progress, changes, earlier, cardStops, changeStops, foldSlot, actions, beside, view }: TextStripProps): JSX.Element => {
  useLocale();
  const switchId = useId();
  const { standing, ...cards } = useStopsInSight(cardStops);
  const { hasPrevious, hasNext } = useStopsInSight(changeStops);
  const strip = useRef<HTMLDivElement>(null);
  useTextStays(strip, cardStops.area);
  return (
    <div ref={strip} className="artifact-text-strip">
      <div className="artifact-text-strip-rows">
        {decisions > 0 && (
          <div className="artifact-text-strip-asks">
            <StepArrows size="xs" previous={t("Previous decision")} next={t("Next decision")} {...cards} onStep={cardStops.step} />
            <strong role="status">{standing === undefined ? t(decisionsNeeded(decisions)) : t("Decision {number} of {count}", { number: standing, count: decisions })}</strong>
          </div>
        )}
        {hasLocks && <div className="artifact-text-strip-approved">{progress && <Approved progress={progress} />}<span ref={foldSlot} className="contents" /></div>}
        {actions && <div className="artifact-text-strip-actions">{actions}</div>}
        {changes && (
          <div className="artifact-text-strip-changes" data-long={!changes.since.startsWith("version:") || undefined}>
            <StepArrows size="xs" previous={t("Previous change")} next={t("Next change")} hasPrevious={hasPrevious} hasNext={hasNext} onStep={changeStops.step} />
            {beside ? <ChangesBeside count={changes.count} lines={beside} /> : <ChangesSince changes={changes} earlier={earlier} />}
            {view}
            <label htmlFor={switchId}>{t("Show changes")}</label>
            <Switch id={switchId} aria-label={t("Show changes")} title={t("Show changes")} checked={!changes.isHidden} onChange={changes.toggle} />
          </div>
        )}
      </div>
    </div>
  );
};
