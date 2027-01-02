import { useId, useState } from "react";
import { SealCheckIcon } from "@phosphor-icons/react";

import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { versionSigners } from "../../../shared/artifacts";
import { ARTIFACT_USER_MEMBER, type ArtifactApproval, type ChatParticipant } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { useMachineList } from "../chat/use-cli-start-defaults";
import { MemberChipContent, MemberChipName, StatusPill, memberChipClassName } from "../members/member-chips";
import { PaperActButton } from "./paper-act-button";

interface SignableRowProps {
  signable: boolean;
  /** It is decided once there is a text to sign. */
  hasText: boolean;
  /** Of the version on screen. */
  approval: ArtifactApproval;
  participants?: ChatParticipant[];
  /** Absent: the paper is archived, and only says it. */
  onChange?: (signable: boolean) => Promise<unknown>;
  busy?: boolean;
  /** Signs the version on screen; absent where the User has signed it, and where nobody does. */
  onSign?: () => void;
  /** Of the button. */
  size?: "sm" | "xs";
}

/** Whether the paper is there to be signed, which the User switches herself, who signs it, and her own Sign. Off, nothing else of signatures is on screen (2027-01-01). */
export const SignableRow = ({ signable, hasText, approval, participants, onChange, busy, onSign, size = "xs" }: SignableRowProps): JSX.Element => {
  useLocale();
  const id = useId();
  const machines = useMachineList();
  // Pressed, until the paper says it too.
  const [pressed, setPressed] = useState<boolean>();
  const signers = signable ? versionSigners(approval) : [];
  return (
    <section className="signable-row" aria-label={t("Signatures")} data-testid="signable-row">
      <div className="signable-row-switch">
        <label htmlFor={id}>{t("Signable")}</label>
        <Switch id={id} title={onChange && !hasText ? t("Available once the paper has text") : undefined} checked={pressed ?? signable} disabled={!onChange || !hasText || pressed !== undefined} onChange={({ target: { checked } }) => {
          setPressed(checked);
          void onChange!(checked).finally(() => setPressed(undefined));
        }} />
      </div>
      {signers.length > 0 && (
        <div className="signable-row-signed">
          <StatusPill complete={approval.state === "approved"}>{t("Signed {signed}/{required}", { signed: signers.filter(({ signed }) => signed).length, required: signers.length })}</StatusPill>
          {onSign && <PaperActButton icon={SealCheckIcon} name={t("Sign")} size={size} disabled={busy} testId="paper-sign" onPress={onSign} />}
        </div>
      )}
      {signers.length > 0 && (
        <span className="member-chips" aria-label={t("Signers")}>
          {signers.map(({ handle, signed }) => {
            const isUser = handle === ARTIFACT_USER_MEMBER;
            return (
              <Tooltip key={handle}>
                <TooltipTrigger asChild>
                  <span className={memberChipClassName(signed ? "given" : "waiting")} data-user={isUser || undefined}>
                    <MemberChipContent handle={handle} participants={participants} machines={machines} done={signed} name={isUser ? t("User") : undefined} plain={isUser} />
                  </span>
                </TooltipTrigger>
                <TooltipContent>{isUser ? t("User") : <MemberChipName handle={handle} participants={participants} machines={machines} />}{signed ? null : `: ${t("not signed yet")}`}</TooltipContent>
              </Tooltip>
            );
          })}
        </span>
      )}
    </section>
  );
};
