import { useState } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { useDelayedFlag } from "@/components/ui/delayed";
import { ProgressRing } from "@/components/ui/progress-ring";
import { t, useLocale } from "@/renderer/lib/i18n";
import { formatContextUsageLabel } from "../../../../shared/agentContext";
import { savedModelId } from "../../../../shared/geminiModels";
import type { MachineListResult } from "../../../../shared/machineLink";
import { isPlanUsageProvider, memberPlanUsage, planUsageHeadlineText } from "../../../../shared/planUsage";
import type { AgentContextUsage, ChatParticipant } from "../../../../shared/types";
import { ComposerMenu } from "../composer-menu";
import { cliStartDefaultsOf, machineIdOf, machineOf } from "../use-cli-start-defaults";
import { PlanUsageCard } from "./plan-usage-card";
import { PLAN_USAGE_KIT_TONE, PlanUsageDetail } from "./plan-usage-detail";
import { planUsageSnapshotsOf, usePlanUsageCheck, usePlanUsageView } from "./use-plan-usage";

interface MemberPlanUsageRingProps {
  participant: Pick<ChatParticipant, "kind" | "model" | "hostId" | "hostLabel" | "hostVendor" | "homeMachineId" | "cloudRun">;
  machines: MachineListResult;
  defaultModel?: string;
  hoverSide?: "top" | "left";
  contextUsage?: AgentContextUsage;
  sessionId?: string;
}

/**
 * How much of its plan the member's CLI account has used, as a ring left of
 * the model in the composer's context row (the User's design, 2026-11-27):
 * the hover card after 500ms, the account as its CLI's /usage shows it on
 * click. The figures come from where the member runs: this computer's CLI,
 * or its machine's through the User's server, so a cloud member's ring is a
 * local one's. No ring for a member without plan limits (an added provider,
 * an API key).
 */
export const MemberPlanUsageRing = ({ participant, machines, defaultModel, contextUsage, sessionId, hoverSide = "top" }: MemberPlanUsageRingProps): JSX.Element | null => {
  useLocale();
  const view = usePlanUsageView();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const onMachine = Boolean(participant.homeMachineId || participant.cloudRun);
  const machineId = onMachine ? machineIdOf(participant, machines) : undefined;
  const snapshots = planUsageSnapshotsOf(participant, view, machines);
  const machineModel = onMachine ? cliStartDefaultsOf(participant, undefined, machines)?.model : undefined;
  const model = savedModelId(participant.kind, participant.model) ?? machineModel ?? defaultModel;
  const provider = isPlanUsageProvider(participant.kind) && !participant.hostId && (!onMachine || machineId) ? participant.kind : undefined;
  const check = usePlanUsageCheck(provider, machineId, model);
  const showChecking = useDelayedFlag(check.reading);
  const now = check.now || Date.now();
  const usage = memberPlanUsage({ ...participant, model }, snapshots, now);
  const snapshot = snapshots?.find((item) => item.provider === provider);
  const failure = check.failed ?? snapshot?.failure;
  if (usage.state === "none") return null;

  const machineName = machineOf(machines, machineId)?.name;
  const baseMachine = machineName ?? t("Its machine");
  const place = !onMachine ? t("This computer") : (participant.cloudRun ? t("{machine} (cloud)", { machine: baseMachine }) : baseMachine);
  const headline = usage.state === "read" ? usage.headline : undefined;
  const title = usage.state === "unread" ? t("Plan usage not read yet")
    : usage.accountBlocked ? t("Account limit reached") : headline ? t("Plan usage: {headline}", { headline: t(planUsageHeadlineText(usage.provider, headline)) }) : t("Plan usage");
  const contextLabel = contextUsage ? t(formatContextUsageLabel(contextUsage)) : undefined;
  const contextLeft = contextUsage ? t("{percent}% left", { percent: Math.max(0, Math.min(100, 100 - contextUsage.percentage)) }) : undefined;

  return (
    <HoverCard
      open={hoverOpen && !menuOpen}
      onOpenChange={(open) => {
        // While the menu is open the card stays shut and is not armed to come
        // back when the menu closes.
        if (open && menuOpen) return;
        setHoverOpen(open);
        if (open) check.opened();

      }}
      openDelay={500}
      closeDelay={60}
    >
      <HoverCardTrigger asChild>
        <span className="plan-usage-anchor">
          <ComposerMenu
            testId="chat-plan-usage"
            title={title}
            width={320}
            align="end"
            bare
            triggerClassName="plan-usage-ring-button"
            onOpenChange={(open) => {
              // Radix is not told when the card is shut from here: its open
              // state is dropped on any change of the menu, so the card never
              // pops back up after the menu closes.
              setHoverOpen(false);
              setMenuOpen(open);
              if (open) check.opened();

            }}
            label={<ProgressRing value={headline && !headline.resetPending ? headline.usedPercent : undefined} tone={PLAN_USAGE_KIT_TONE[usage.state === "read" ? usage.tone : "normal"]} />}
          >
            {() => (
              <PlanUsageDetail member={participant} usage={usage} contextLeft={contextLeft} sessionId={sessionId} place={place} readFailed={failure} now={now} reading={showChecking}
                refreshDisabled={check.reading || !provider} onRefresh={check.refresh} />
            )}
          </ComposerMenu>
        </span>
      </HoverCardTrigger>
      <HoverCardContent side={hoverSide} align={hoverSide === "left" ? "center" : "end"} sideOffset={8} collisionPadding={8} className="chat-agent-card plan-usage-card"
        data-testid="chat-plan-usage-card">
        <PlanUsageCard usage={usage} contextLabel={contextLabel} now={now} reading={showChecking} failed={failure} />
      </HoverCardContent>
    </HoverCard>
  );
};
