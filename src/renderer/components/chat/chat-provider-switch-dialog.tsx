import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t, useLocale } from "@/renderer/lib/i18n";

import { insertsApproximateText, insertsPartsLine, insertsTotal, movedTokensText, providerSwitchReasonText } from "../../../shared/providerSwitch";
import type { ProviderSwitchTarget, ProviderSwitchVerdict, SessionInsertsMode, SessionInsertsSummary } from "../../../shared/types";

/** A move whose source CLI keeps parts of the session in its own form: the
 *  User chooses what happens to them before it starts (the User, 2026-12-18
 *  and 2026-12-19; docs/design/provider-switch/mockups/inserts-choice.html). */
export interface ProviderSwitchChoice {
  target: ProviderSwitchTarget;
  generation: number;
  /** "Codex", the provider the session moves to. */
  targetLabel: string;
  /** "gpt-5.5", the model it moves to. */
  modelLabel: string;
  inserts: SessionInsertsSummary;
  byInserts: Partial<Record<SessionInsertsMode, ProviderSwitchVerdict>>;
}

interface ProviderSwitchDialogProps {
  choice: ProviderSwitchChoice | undefined;
  /** "Claude Code", the provider it runs on now. */
  fromLabel: string;
  /** "opus", its model now. */
  fromModel: string;
  /** Its task's title for a member; none for the main session, which the dialog does not name. */
  memberTitle?: string;
  onCancel: () => void;
  onConfirm: (choice: ProviderSwitchChoice, mode: SessionInsertsMode) => void;
}

export const ProviderSwitchDialog = (props: ProviderSwitchDialogProps): JSX.Element => (
  <Dialog open={props.choice !== undefined} onOpenChange={(open) => { if (!open) props.onCancel(); }}>
    {props.choice && <ProviderSwitchDialogContent {...props} choice={props.choice} />}
  </Dialog>
);

const MODES: SessionInsertsMode[] = ["text", "drop"];

const modeLabel = (mode: SessionInsertsMode, total: number): string =>
  mode === "text"
    ? t(total === 1 ? "Move it as text" : "Move them as text")
    : t(total === 1 ? "Leave it out" : "Leave them out");

const ProviderSwitchDialogContent = (props: ProviderSwitchDialogProps & { choice: ProviderSwitchChoice }): JSX.Element => {
  useLocale();
  const { choice, fromLabel } = props;
  const [mode, setMode] = useState<SessionInsertsMode>(() => MODES.find((item) => choice.byInserts[item]?.available) ?? "text");
  const chosen = choice.byInserts[mode];
  const total = insertsTotal(choice.inserts.counts);
  const approximate = insertsApproximateText(choice.inserts, fromLabel);
  return (
    <DialogContent className="gap-3 sm:max-w-[400px]" data-testid="chat-provider-switch-dialog">
      <DialogHeader className="gap-1 pr-6">
        <DialogTitle>
          {props.memberTitle
            ? t("Switch “{title}” to {target}?", { title: props.memberTitle, target: choice.targetLabel })
            : t("Switch to {target}?", { target: choice.targetLabel })}
        </DialogTitle>
        <DialogDescription className="text-ui-12 text-ui-text-3">
          {`${fromLabel} (${props.fromModel}) → ${choice.targetLabel} (${choice.modelLabel})${chosen?.movedBytes ? ` · ${t(movedTokensText(chosen.movedBytes))}` : ""}`}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-0.5">
        <p>
          {total === 1
            ? t("1 part of the session only {from} can read:", { from: fromLabel })
            : t("{count} parts of the session only {from} can read:", { count: total, from: fromLabel })}
        </p>
        <p className="text-ui-12 text-ui-text-3">{t(insertsPartsLine(choice.inserts.counts))}</p>
      </div>
      <div className="grid gap-1" role="radiogroup" aria-label={t("What happens to them")}>
        {MODES.map((item) => {
          const verdict = choice.byInserts[item];
          const reason = verdict && !verdict.available ? providerSwitchReasonText(verdict) : undefined;
          const detail = reason ?? (item === "text" ? approximate : undefined);
          return (
            <label key={item} className="flex items-start gap-2 py-0.5" data-testid={`chat-provider-switch-inserts-${item}`}>
              <input type="radio" name="provider-switch-inserts" className="mt-[3px]" checked={mode === item} disabled={!verdict?.available}
                onChange={() => setMode(item)} />
              <span className="grid">
                <span className={verdict?.available ? undefined : "text-ui-text-disabled"}>{modeLabel(item, total)}</span>
                {detail && <span className="text-ui-12 text-ui-text-3">{t(detail)}</span>}
              </span>
            </label>
          );
        })}
      </div>
      <p className="text-ui-12 text-ui-text-3">{t("Until its first reply on {target}, switching back restores everything as it was.", { target: choice.targetLabel })}</p>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">{t("Cancel")}</Button>
        </DialogClose>
        <Button type="button" disabled={!chosen?.available} data-testid="chat-provider-switch-confirm" onClick={() => props.onConfirm(choice, mode)}>{t("Switch")}</Button>
      </DialogFooter>
    </DialogContent>
  );
};
