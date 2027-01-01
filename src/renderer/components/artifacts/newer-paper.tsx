import { useRef, type RefObject } from "react";
import { FileDashedIcon, WarningIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t, useLocale } from "../../lib/i18n";
import { useDialogFocus } from "../../lib/use-dialog-focus";
import type { NewerText } from "./newer-text";
import { SETTLES_MS } from "./paper-change-window";
import { useTextStays } from "./use-text-stays";

interface NewerPaperProps {
  newer: NewerText;
  /** The one on screen. */
  version: number;
  onOpen: () => void;
}

const openLabel = ({ kind, version }: NewerText): string => (kind === "draft" ? t("Open draft") : t("Open {version}", { version: `v${version}` }));

/** The next Draft was begun, or the next version is out, while the User reads the one before it: what changed, and which of the two she reads on. */
export const NewerPaperWindow = ({ name, newer, version, onOpen, onStay }: NewerPaperProps & { name: string; onStay: () => void }): JSX.Element => {
  useLocale();
  const focus = useDialogFocus();
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onStay(); }}>
      <DialogContent className="settings-delete-dialog newer-paper" showCloseButton={false} aria-describedby={undefined} {...focus}>
        <NewerWords name={name} newer={newer} version={version} onOpen={onOpen} onStay={onStay} />
      </DialogContent>
    </Dialog>
  );
};

const NewerWords = ({ name, newer, version, onOpen, onStay }: NewerPaperProps & { name: string; onStay: () => void }): JSX.Element => {
  const isSettled = useDelayedFlag(true, SETTLES_MS);
  const settled = (act: () => void) => () => { if (isSettled) act(); };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{newer.kind === "draft" ? t("A new draft has just been created") : t("{version} has just been published", { version: `v${newer.version}` })}</DialogTitle>
        <div className="newer-paper-words">
          <strong>{name}</strong>
          {newer.note && <p>{newer.note}</p>}
        </div>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={settled(onStay)}>{t("Stay on {version}", { version: `v${version}` })}</Button>
        <Button type="button" size="sm" onClick={settled(onOpen)}>{openLabel(newer)}</Button>
      </DialogFooter>
    </>
  );
};

/** She stayed: the line over the text she reads on. */
export const NewerPaperLine = ({ area, newer, version, onOpen }: NewerPaperProps & { area: RefObject<HTMLElement | null> }): JSX.Element => {
  useLocale();
  const line = useRef<HTMLDivElement>(null);
  useTextStays(line, area);
  const [before, after] = t("{version} is outdated").split("{version}");
  return (
    <div ref={line} className="newer-paper-line" role="status" data-outdated={newer.kind === "version" || undefined}>
      {newer.kind === "draft" ? <FileDashedIcon size={16} aria-hidden /> : <WarningIcon size={16} aria-hidden />}
      <span>{newer.kind === "draft" ? t("A new draft has been created") : <>{before}<strong>v{version}</strong>{after}</>}</span>
      <button type="button" className="open-pill" onClick={onOpen}>{openLabel(newer)}</button>
    </div>
  );
};
