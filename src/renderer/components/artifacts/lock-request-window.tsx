import { useMemo, useRef, type ReactNode } from "react";
import { XIcon } from "@phosphor-icons/react";

import { DocumentComparisonView, PLACE_ID, type ComparisonWords } from "@/components/content/document-comparison";
import type { MarkdownParts } from "@/components/content/markdown";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { compareDocuments, type ComparedTexts } from "../../../shared/documentComparison";
import { t } from "../../lib/i18n";
import { FileChangeCounts } from "../files/file-change-parts";
import { IconButton } from "../primitives/icon-button";
import { useStopsInSight, useTextStops } from "./artifact-changes";
import { StepArrows } from "./step-arrows";

interface ComparisonWindowProps {
  title: string;
  paperName: string;
  why?: string;
  change: ComparedTexts;
  parts: MarkdownParts;
  words: ComparisonWords;
  notSent: boolean;
  /** What the User answers with, under the comparison. */
  children: ReactNode;
}

/** A request to change locked text with its comparison whole, and the same answer as in the paper. */
export const LockRequestWindow = ({ open, onClose, ...content }: ComparisonWindowProps & { open: boolean; onClose: () => void }): JSX.Element => {
  const opener = useRef<Element | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="lock-request-window flex max-h-[calc(100%-4rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1240px,calc(100%-4rem))]"
        showCloseButton={false}
        aria-describedby={undefined}
        // To the comparison, so that the keys scroll it at once; and back to where she opened it from.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          opener.current = document.activeElement;
          (event.currentTarget as HTMLElement).querySelector<HTMLElement>(".comparison-window")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
        }}
      >
        <WindowContent {...content} />
      </DialogContent>
    </Dialog>
  );
};

/** Made only while the window is open: the paper is compared whole anew for it. */
const WindowContent = ({ title, paperName, why, change, parts, words, notSent, children }: ComparisonWindowProps): JSX.Element => {
  const comparison = useMemo(() => compareDocuments(change, true), [change]);
  const area = useRef<HTMLDivElement>(null);
  const stops = useTextStops(area, PLACE_ID, `${PLACE_ID}0`);
  const { hasPrevious, hasNext } = useStopsInSight(stops);
  return (
    <>
      <div className="lock-request-window-head">
        <DialogTitle>{title}</DialogTitle>
        <span>{paperName}</span>
        <FileChangeCounts additions={comparison.additions} deletions={comparison.deletions} isBrief />
        {notSent && <small>{t("Not sent")}</small>}
        <div>
          {comparison.places.length > 1 && <StepArrows previous={t("Previous change")} next={t("Next change")} hasPrevious={hasPrevious} hasNext={hasNext} onStep={stops.step} />}
          <DialogClose asChild><IconButton icon={XIcon} label={t("Close")} /></DialogClose>
        </div>
      </div>
      {why && <p className="lock-request-why">{why}</p>}
      <div ref={area} className="flex min-h-0 flex-col"><DocumentComparisonView comparison={comparison} parts={parts} words={words} whole /></div>
      {children}
    </>
  );
};
