import { useMemo, useState } from "react";
import { LockIcon, ShieldWarningIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { askedChange, type AskedLock } from "../../../shared/lockedChange";
import type { ChangedPiece, RestoredLockedText } from "../../../shared/types";
import { t, useLocale, type AppText } from "../../lib/i18n";
import { isWindowsPlatform } from "../../lib/platform";
import { ChatTime } from "../chat/chat-time";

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
export const UnlockQuestion = ({ open, onClose, onUnlock }: { open: boolean; onClose: () => void; onUnlock: () => void }): JSX.Element => (
  <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="settings-delete-dialog" showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>{t("Unlock this text?")}</DialogTitle>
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

const Piece = ({ kind, text, next }: ChangedPiece & { next?: ChangedPiece }): JSX.Element => {
  if (kind === "added") return <ins>{text}</ins>;
  if (kind === "removed") return <><del>{text}</del>{next?.kind === "added" ? " " : null}</>;
  return <>{text}</>;
};

const Pieces = ({ pieces }: { pieces: readonly ChangedPiece[] }): JSX.Element =>
  <>{pieces.map((piece, place) => <Piece key={place} {...piece} next={pieces[place + 1]} />)}</>;

/** What the system asks the User for on this computer (userPresence.ts). */
export const PRESENCE_NAME = isWindowsPlatform() ? "Windows Hello" : "Touch ID";

/** On the card that asks to change locked text: why, and what of it changes. */
export const LockedChange = ({ content, lock }: { content: string; lock: AskedLock }): JSX.Element => {
  const { why } = lock.asked;
  const pieces = useMemo(() => askedChange(content, lock), [content, lock]);
  return (
    <div className="locked-change">
      {why && <p>{why}</p>}
      <p className="locked-change-wording"><Pieces pieces={pieces} /></p>
    </div>
  );
};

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
