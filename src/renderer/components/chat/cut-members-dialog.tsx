import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import type { AgentsAfterRestart, CutMember } from "../../../shared/cutMembers";
import { ChatProviderMark } from "./chat-member-mark";

interface CutMembersDialogProps {
  onRemember: (choice: AgentsAfterRestart) => Promise<void>;
}

const cutMemberName = ({ name, chatTitle }: CutMember): string => name ? `${name} (${chatTitle})` : chatTitle;

/**
 * Asked as the app opens: the members its last end cut while they worked, and
 * whether they go on (the User, 2026-12-27). "Remember my choice" is Settings
 * → General → Agents after a restart, saved with the button pressed; Esc
 * leaves them stopped this time only.
 */
export const CutMembersDialog = ({ onRemember }: CutMembersDialogProps): JSX.Element => {
  useLocale();
  const [members, setMembers] = useState<CutMember[]>([]);
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    let current = true;
    const read = (): void => {
      void window.consensus.cutMembers().then((cut) => {
        if (!current || cut.length === 0) return;
        setMembers(cut);
        setRemember(false);
        setOpen(true);
      }).catch(() => undefined);
    };
    read();
    const off = window.consensus.onCutMembersChanged(read);
    return () => {
      current = false;
      off();
    };
  }, []);

  const answer = async (restart: boolean, remembered: boolean): Promise<void> => {
    setOpen(false);
    if (remembered) await onRemember(restart ? "always" : "never");
    try {
      const failed = await window.consensus.answerCutMembers(restart);
      if (failed.length > 0) toast.error(t("Could not restart {names}", { names: failed.map(cutMemberName).join(", ") }));
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) void answer(false, false); }}>
      <DialogContent showCloseButton={false} onInteractOutside={(event) => event.preventDefault()} data-testid="cut-members-dialog">
        <div className="grid gap-1">
          <DialogTitle>{t("Restart agents?")}</DialogTitle>
          <DialogDescription>{t("They were working when the app closed.")}</DialogDescription>
        </div>
        <ul className="-mx-2 grid max-h-[min(16rem,calc(100vh-12rem))] overflow-y-auto" aria-label={tc("chat", "Agents")}>
          {members.map((member) => (
            <li key={`${member.conversationId}:${member.participantId}`} className="flex h-8 min-w-0 items-center gap-2 px-2" data-testid="cut-member">
              <ChatProviderMark member={{ kind: member.kind }} className="is-mini shrink-0" />
              {member.name && <span className="max-w-1/2 shrink-0 truncate">{member.name}</span>}
              <span className={member.name ? "min-w-0 flex-1 truncate text-ui-text-3" : "min-w-0 flex-1 truncate"}>{member.chatTitle}</span>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-2">
          <label className="mr-auto flex items-center gap-2">
            <Checkbox checked={remember} onChange={(event) => setRemember(event.target.checked)} data-testid="cut-members-remember" />
            {t("Remember my choice")}
          </label>
          <Button variant="outline" onClick={() => void answer(false, remember)}>{t("Don’t restart")}</Button>
          <Button onClick={() => void answer(true, remember)}>{t("Restart")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
