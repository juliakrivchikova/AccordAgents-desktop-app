import { useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from "react";
import { ArrowsInLineVerticalIcon, ArrowsOutLineVerticalIcon, LockIcon, ShieldWarningIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ShownPiece } from "../../../shared/foldedPieces";
import type { ChangedPiece, RestoredLockedText } from "../../../shared/types";
import { t, useLocale, type AppText } from "../../lib/i18n";
import { isWindowsPlatform } from "../../lib/platform";
import { ChatTime } from "../chat/chat-time";
import { IconButton } from "../primitives/icon-button";

/** What the User does with the locks of an artifact; an archived one only shows them. */
export interface ArtifactLocking {
  /** False when it was not locked. */
  lock?: (piece: { from: number; to: number }) => Promise<boolean>;
  /** A whole lock, or a piece of a version's text. After her finger or password; false when it stays locked. */
  unlock?: (what: { lockId: string } | UnlockedPiece) => Promise<boolean>;
  /** She read what was undone in her locked text. */
  seen: () => void;
}

/** Text the User selected to unlock, in the version it was selected in. */
export interface UnlockedPiece { versionEventId: string; from: number; to: number }

/** Asked before any text is unlocked; then the system makes sure that it is the User (the User, 2026-12-31: a lock that a press takes off surprises). */
export const UnlockQuestion = ({ open, isPicture, onClose, onUnlock }: { open: boolean; isPicture?: boolean; onClose: () => void; onUnlock: () => void }): JSX.Element => (
  <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="settings-delete-dialog" showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>{t(isPicture ? "Unlock this picture?" : "Unlock this text?")}</DialogTitle>
        <DialogDescription>{t("Agents will be able to change it without your permission.")}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose asChild><Button type="button" variant="outline" size="sm">{t("Cancel")}</Button></DialogClose>
        <Button type="button" size="sm" onClick={onUnlock}>{t("Unlock")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

/** The lock on a locked text: a press unlocks the whole of it. */
export const TextLock = ({ onUnlock }: { onUnlock?: () => Promise<unknown> }): JSX.Element => {
  useLocale();
  const [asked, setAsked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const lock = <LockIcon size={12} weight="fill" aria-hidden />;
  if (!onUnlock) return <span className="text-lock"><span role="img" aria-label={t("Locked")}>{lock}</span></span>;
  const unlock = (): void => {
    setAsked(false);
    setConfirming(true);
    void onUnlock().finally(() => setConfirming(false));
  };
  return (
    <span className="text-lock">
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label={t("Unlock")} aria-busy={confirming || undefined} disabled={confirming} onClick={() => setAsked(true)}>{lock}</button>
        </TooltipTrigger>
        <TooltipContent>{t("Unlock")}</TooltipContent>
      </Tooltip>
      <UnlockQuestion open={asked} onClose={() => setAsked(false)} onUnlock={unlock} />
    </span>
  );
};

interface FoldedLineProps {
  begins: string;
  paragraphs: number;
  button?: Ref<HTMLButtonElement>;
  onPress: (event: MouseEvent) => void;
}

/** What folded text is: its first words in one line. */
export const FoldedLine = ({ begins, paragraphs, button, onPress }: FoldedLineProps): JSX.Element => (
  // Approved from the menu on it, a picture folds under the pointer: the second press of a double click does not open it again.
  <button ref={button} type="button" className="folded-piece" aria-expanded={false} onClick={(event) => { if (event.detail < 2) onPress(event); }}>
    <ArrowsOutLineVerticalIcon size={14} aria-hidden />
    <span>{begins}</span>
    <small>{t(paragraphs === 1 ? "{count} paragraph" : "{count} paragraphs", { count: paragraphs })}</small>
  </button>
);

interface PieceFrameProps {
  piece: ShownPiece;
  onUnlock?: () => Promise<unknown>;
  onOpenChange: (isOpen: boolean) => void;
}

/** What stands on the frame of approved text: folded, the line that opens it; open, Collapse; and its lock. */
export const PieceFrame = ({ piece: { begins, paragraphs, isOpen, isHeld }, onUnlock, onOpenChange }: PieceFrameProps): JSX.Element => {
  useLocale();
  const button = useRef<HTMLButtonElement>(null);
  const hasKeys = useRef(false);
  // The button that was pressed is gone: from the keyboard she goes on with the one in its place.
  useLayoutEffect(() => {
    if (hasKeys.current) button.current?.focus({ preventScroll: true });
    hasKeys.current = false;
  }, [isOpen]);
  const press = ({ currentTarget }: MouseEvent): void => {
    hasKeys.current = currentTarget.matches(":focus-visible");
    onOpenChange(!isOpen);
  };
  return (
    <>
      {!isOpen && <FoldedLine begins={begins} paragraphs={paragraphs} button={button} onPress={press} />}
      {isOpen && paragraphs > 0 && !isHeld && (
        <span className="text-lock is-collapse">
          <Tooltip>
            <TooltipTrigger asChild>
              <button ref={button} type="button" aria-label={t("Collapse")} aria-expanded onClick={press}><ArrowsInLineVerticalIcon size={12} aria-hidden /></button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t("Collapse")}</TooltipContent>
          </Tooltip>
        </span>
      )}
      <TextLock onUnlock={onUnlock} />
    </>
  );
};

/** Beside how much of a paper is approved: folds all of it at once, or opens it once all is folded. What waits for her in a piece keeps that one open. */
export const FoldAll = ({ pieces, onOpenChange }: { pieces: readonly ShownPiece[]; onOpenChange: (pieces: readonly ShownPiece[], isOpen: boolean) => void }): JSX.Element => {
  useLocale();
  const free = pieces.filter(({ paragraphs, isHeld }) => paragraphs > 0 && !isHeld);
  const canOpen = free.length > 0 && free.every(({ isOpen }) => !isOpen);
  const label = t(canOpen ? "Expand approved & locked" : "Collapse approved & locked");
  return <IconButton size="xs" icon={canOpen ? ArrowsOutLineVerticalIcon : ArrowsInLineVerticalIcon} label={label} tooltip={label} disabled={free.length === 0} onClick={() => onOpenChange(free, canOpen)} />;
};

const Piece = ({ kind, text, next }: ChangedPiece & { next?: ChangedPiece }): JSX.Element => {
  if (kind === "added") return <ins>{text}</ins>;
  if (kind === "removed") return <><del>{text}</del>{next?.kind === "added" ? " " : null}</>;
  return <>{text}</>;
};

const Pieces = ({ pieces }: { pieces: readonly ChangedPiece[] }): JSX.Element =>
  <>{pieces.map((piece, place) => <Piece key={place} {...piece} next={pieces[place + 1]} />)}</>;

/** What the system asks the User for on this computer (userPresence.ts). */
export const PRESENCE_NAME = isWindowsPlatform() ? "Windows Hello" : "Touch ID";

/** Locked text, or its lock, was changed around the app: it is back, and this is what stood there. */
export const RestoredText = ({ restored: { at, changes, unverified }, onSeen }: { restored: RestoredLockedText; onSeen: () => void }): JSX.Element => {
  useLocale();
  const reworded = changes.filter(({ pieces }) => pieces.length > 0);
  const [title, back]: [AppText, AppText] = unverified ? ["Check the locked text", "Its record was removed or replaced outside the app, so AccordAgents can't tell whether the text is as you locked it."]
    : reworded.length ? ["Locked text was changed outside the app", "The text you locked is back. AccordAgents can't tell which program changed it."]
    : changes.length === 1 ? ["A lock was removed outside the app", "The lock is back. AccordAgents can't tell which program removed it."]
      : ["Locks were removed outside the app", "The locks are back. AccordAgents can't tell which program removed them."];
  return (
    <div className="restored-text" role="status">
      <ShieldWarningIcon size={18} aria-hidden />
      <div>
        <div className="restored-text-head">
          <strong>{t(title)}</strong>
          <ChatTime at={at} />
        </div>
        <p>{t(back)}</p>
        {reworded.length > 0 && <small>{t(reworded.length === 1 ? "Undone change" : "Undone changes")}</small>}
        {reworded.map(({ lockId, pieces }, index) => (
          <p key={`${lockId}-${index}`} className="restored-text-change"><Pieces pieces={pieces} /></p>
        ))}
      </div>
      <Button type="button" variant="outline" size="xs" onClick={onSeen}>{t("OK")}</Button>
    </div>
  );
};
