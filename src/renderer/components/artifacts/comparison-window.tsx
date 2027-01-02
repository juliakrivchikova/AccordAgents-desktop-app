import { useMemo, useRef, type ReactNode } from "react";
import { XIcon } from "@phosphor-icons/react";

import { DocumentComparisonView, PLACE_ID, type ComparisonQuestion, type ComparisonWords } from "@/components/content/document-comparison";
import type { MarkdownParts } from "@/components/content/markdown";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { compareDocuments, type ComparedTexts } from "../../../shared/documentComparison";
import { t } from "../../lib/i18n";
import { useDialogFocus } from "../../lib/use-dialog-focus";
import { FileChangeCounts } from "../files/file-change-parts";
import { IconButton } from "../primitives/icon-button";
import { useStopsInSight, useTextStops } from "./artifact-changes";
import { StepArrows } from "./step-arrows";

export const comparisonWords = (): ComparisonWords => ({
  before: t("Before"), after: t("After"), open: t("Open full comparison"),
  unchanged: (count) => t(count === 1 ? "{count} unchanged line" : "{count} unchanged lines", { count }),
  removed: (count) => t(count === 1 ? "{count} removed line" : "{count} removed lines", { count })
});

interface ComparisonWindowProps {
  title: string;
  paperName: string;
  why?: string;
  /** Absent: it could not be read, and `children` say so. */
  change?: ComparedTexts;
  parts: MarkdownParts;
  /** How her answer stands. */
  state?: ReactNode;
  question?: ComparisonQuestion;
  /** What the User answers with, under the comparison. */
  children: ReactNode;
}

/** A change of a paper with its comparison whole and the User's answer to it. `onClose` absent: it stays until she answers. */
export const ComparisonWindow = ({ open, onClose, ...content }: ComparisonWindowProps & { open: boolean; onClose?: () => void }): JSX.Element => {
  // To the comparison, so that the keys scroll it at once.
  const focus = useDialogFocus(".comparison-window");
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose?.(); }}>
      <DialogContent
        className="lock-request-window flex max-h-[calc(100%-4rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1240px,calc(100%-4rem))]"
        showCloseButton={false}
        aria-describedby={undefined}
        {...focus}
      >
        <WindowContent {...content} canClose={onClose !== undefined} />
      </DialogContent>
    </Dialog>
  );
};

/** Made only while the window is open: the paper is compared whole anew for it. */
const WindowContent = ({ title, paperName, why, change, parts, state, question, children, canClose }: ComparisonWindowProps & { canClose: boolean }): JSX.Element => {
  const comparison = useMemo(() => change && compareDocuments(change, true), [change]);
  const area = useRef<HTMLDivElement>(null);
  const stops = useTextStops(area, PLACE_ID, { first: `${PLACE_ID}0` });
  const { hasPrevious, hasNext } = useStopsInSight(stops);
  return (
    <>
      <div className="lock-request-window-head">
        <DialogTitle className="text-[15px] font-semibold">{title}</DialogTitle>
        <span>{paperName}</span>
        {comparison && <FileChangeCounts additions={comparison.additions} deletions={comparison.deletions} isBrief />}
        {state}
        <div>
          {comparison && comparison.places.length > 1 && <StepArrows previous={t("Previous change")} next={t("Next change")} hasPrevious={hasPrevious} hasNext={hasNext} onStep={stops.step} />}
          {canClose && <DialogClose asChild><IconButton icon={XIcon} label={t("Close")} /></DialogClose>}
        </div>
      </div>
      {why && <p className="lock-request-why">{why}</p>}
      <div ref={area} className="flex min-h-0 flex-col">{comparison && <DocumentComparisonView comparison={comparison} parts={parts} words={comparisonWords()} question={question} whole />}</div>
      {children}
    </>
  );
};
