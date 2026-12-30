import { useEffect, useState } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { useDelayedFlag } from "@/components/ui/delayed";
import { ProgressRing } from "@/components/ui/progress-ring";
import { t, useLocale } from "@/renderer/lib/i18n";
import { CLI_PROVIDER_DISPLAY_ORDER, readinessForProvider } from "../../../../shared/cliReadiness";
import {
  PLAN_USAGE_CLI_NAMES,
  isPlanUsageProvider,
  memberPlanUsage,
  planUsageHeadline,
  planUsageHeadlineText,
  type MemberPlanUsage
} from "../../../../shared/planUsage";
import type { AgentHealth, PlanUsageProvider, PlanUsageSnapshot, ProviderSettings } from "../../../../shared/types";
import { ChatProviderMark } from "../chat-member-mark";
import { ComposerMenu } from "../composer-menu";
import { PlanUsageCard } from "./plan-usage-card";
import { PLAN_USAGE_KIT_TONE, PlanUsageDetail } from "./plan-usage-detail";
import { usePlanUsageCheck, usePlanUsageView } from "./use-plan-usage";

export interface TopBarPlanUsageProps {
  agents: AgentHealth[];
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>;
}

export interface TopBarPlanUsageSummary {
  ringValue: number | undefined;
  percentText: string | undefined;
  tone: "neutral" | "warning" | "danger";
}

/** Local CLI providers whose plan usage should be observed by the TopBar.
 *  Keeps ready providers mounted even when a snapshot currently reports
 *  `hasPlanLimits: false` so switching from an API key to a subscription
 *  re-reads on window return, matching `MemberPlanUsageRing`. */
export function observedTopBarPlanUsageProviders(
  agents: AgentHealth[],
  providers: Array<Pick<ProviderSettings, "kind" | "enabled">>,
  localSnapshots: readonly PlanUsageSnapshot[]
): PlanUsageProvider[] {
  const result: PlanUsageProvider[] = [];
  for (const kind of CLI_PROVIDER_DISPLAY_ORDER) {
    if (!isPlanUsageProvider(kind)) continue;
    const readiness = readinessForProvider(kind, agents, providers);
    const snapshot = localSnapshots.find((item) => item.provider === kind);
    if (readiness === "ready" || (readiness === "checking" && Boolean(snapshot && !snapshot.invalidated && snapshot.hasPlanLimits))) {
      result.push(kind);
    }
  }
  return result;
}

/** Account-wide plan usage across all reported windows, buckets, and model groups. */
export function accountPlanUsage(
  provider: PlanUsageProvider,
  localSnapshots: readonly PlanUsageSnapshot[],
  now: number = Date.now()
): MemberPlanUsage {
  const base = memberPlanUsage({ kind: provider }, localSnapshots, now);
  if (base.state !== "read") return base;
  const { snapshot } = base;
  const preferred = snapshot.windows.find((window) => window.id === snapshot.headlineId && !window.resetPending);
  const headline = planUsageHeadline(snapshot.windows, preferred?.id);
  return {
    state: "read",
    provider,
    snapshot,
    headline,
    others: snapshot.windows.filter((window) => window !== headline),
    ...(base.accountBlocked
      ? { tone: "reached" as const, accountBlocked: true }
      : { tone: headline?.tone ?? "normal" })
  };
}

/** Compact ring fill, tabular percentage, and semantic tone for one provider in the TopBar. */
export function topBarPlanUsageSummary(usage: Exclude<MemberPlanUsage, { state: "none" }>): TopBarPlanUsageSummary {
  if (usage.state === "unread") {
    return { ringValue: undefined, percentText: undefined, tone: "neutral" };
  }
  const tone = PLAN_USAGE_KIT_TONE[usage.tone];
  const headline = usage.headline;
  const usedPercent = headline && !headline.resetPending ? headline.usedPercent : undefined;
  return {
    ringValue: usedPercent,
    percentText: usedPercent !== undefined ? `${usedPercent}%` : undefined,
    tone
  };
}

interface TopBarPlanUsageItemProps {
  provider: PlanUsageProvider;
  localSnapshots: readonly PlanUsageSnapshot[];
}

const TopBarPlanUsageItem = ({ provider, localSnapshots }: TopBarPlanUsageItemProps): JSX.Element | null => {
  useLocale();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const check = usePlanUsageCheck(provider, undefined, undefined);
  const showChecking = useDelayedFlag(check.reading);
  const now = check.now || Date.now();
  const usage = accountPlanUsage(provider, localSnapshots, now);
  useEffect(() => {
    if (usage.state === "none") {
      setHoverOpen(false);
      setMenuOpen(false);
    }
  }, [usage.state]);
  if (usage.state === "none") return null;

  const snapshot = localSnapshots.find((item) => item.provider === provider);
  const failure = check.failed ?? snapshot?.failure;
  const cli = PLAN_USAGE_CLI_NAMES[provider];
  const headline = usage.state === "read" ? usage.headline : undefined;
  const title = usage.state === "unread"
    ? t("{cli} plan usage not read yet", { cli })
    : usage.accountBlocked
      ? t("{cli}: account limit reached", { cli })
      : headline
        ? t("{cli}: {headline}", { cli, headline: t(planUsageHeadlineText(usage.provider, headline)) })
        : t("{cli} plan usage", { cli });
  const summary = topBarPlanUsageSummary(usage);

  return (
    <HoverCard
      open={hoverOpen && !menuOpen}
      onOpenChange={(open) => {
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
            testId={`topbar-plan-usage-${provider}`}
            title={title}
            width={320}
            align="end"
            bare
            triggerClassName="topbar-plan-usage-item"
            onOpenChange={(open) => {
              setHoverOpen(false);
              setMenuOpen(open);
              if (open) check.opened();
            }}
            label={
              <>
                <ChatProviderMark member={{ kind: provider }} className="is-mini" />
                <ProgressRing value={summary.ringValue} tone={summary.tone} size={14} />
                {summary.percentText && (
                  <span className={`topbar-plan-usage-pct is-${summary.tone}`}>
                    {summary.percentText}
                  </span>
                )}
              </>
            }
          >
            {() => (
              <PlanUsageDetail
                member={{ kind: provider }}
                usage={usage}
                place={t("This computer")}
                readFailed={failure}
                now={now}
                reading={showChecking}
                refreshDisabled={check.reading}
                onRefresh={check.refresh}
              />
            )}
          </ComposerMenu>
        </span>
      </HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="chat-agent-card plan-usage-card"
        data-testid={`topbar-plan-usage-card-${provider}`}
      >
        <PlanUsageCard usage={usage} now={now} reading={showChecking} failed={failure} />
      </HoverCardContent>
    </HoverCard>
  );
};

/**
 * Always-visible global plan usage cluster in the workspace TopBar (Variant D):
 * shows each connected local CLI with its real provider mark, kit ProgressRing,
 * and tabular percentage; hovering opens PlanUsageCard and clicking opens PlanUsageDetail.
 */
export const TopBarPlanUsage = ({ agents, providers }: TopBarPlanUsageProps): JSX.Element | null => {
  useLocale();
  const view = usePlanUsageView();
  const observed = observedTopBarPlanUsageProviders(agents, providers, view.local);
  if (observed.length === 0) return null;
  const hasVisible = observed.some((provider) => accountPlanUsage(provider, view.local).state !== "none");

  return (
    <div
      className="topbar-plan-usage"
      role="group"
      aria-label={t("Connected provider plan usage")}
      data-testid="topbar-plan-usage"
      hidden={!hasVisible}
    >
      {observed.map((provider) => (
        <TopBarPlanUsageItem key={provider} provider={provider} localSnapshots={view.local} />
      ))}
      {hasVisible && <span className="topbar-plan-usage-divider" aria-hidden="true" />}
    </div>
  );
};
