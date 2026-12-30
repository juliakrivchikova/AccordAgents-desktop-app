import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import {
  PLAN_USAGE_CLI_NAMES, planUsageAgeText, planUsagePercentText, planUsageResetText, planUsageResetTime, planUsageWindowTitle, type MemberPlanUsage
} from "../../../../shared/planUsage";
import type { PlanUsageProvider, PlanUsageRefreshResult, PlanUsageTone, PlanUsageWindow } from "../../../../shared/types";

type ShownPlanUsage = Exclude<MemberPlanUsage, { state: "none" }>;

interface PlanUsageCardProps {
  reading?: boolean;
  failed?: PlanUsageRefreshResult["failed"];
  usage: ShownPlanUsage;
  /** The member's context line the app already reads ("62% left (…)"). */
  contextLabel?: string;
  /** When the card opened: resets read against it. */
  now: number;
}

/**
 * The ring's hover card (the User's design, 2026-11-27): the headline window
 * first with its reset, then the account's other windows one per line, then
 * the member's context. Limit reached says when the CLI takes requests again;
 * not read yet says when it will be.
 */
export const PlanUsageCard = ({ usage, contextLabel, now, reading, failed }: PlanUsageCardProps): JSX.Element => {
  useLocale();
  const cli = PLAN_USAGE_CLI_NAMES[usage.provider];
  return (
    <>
      {usage.state === "unread"
        ? <span className="plan-usage-card-lead">{failed ? failureText(failed) : t(reading ? "Checking plan usage…" : "Waiting for plan usage")}</span>
        : <PlanUsageCardLead usage={usage} cli={cli} now={now} />}
      {usage.state === "read" && (failed || (usage.provider === "codex-cli" && now - Date.parse(usage.snapshot.checkedAt ?? usage.snapshot.observedAt) >= 900_000)) && (
        <span className="plan-usage-card-sub">
          {t("{reason}. Last read {age}.", {
            reason: failed ? failureText(failed) : t("Usage may be outdated"),
            age: t(planUsageAgeText(usage.snapshot.observedAt, now))
          })}
        </span>
      )}
      {usage.state === "read" && usage.others.length > 0 && (
        <div className="plan-usage-card-rows">
          {usage.others.map((window) => (
            <div key={window.id} className="plan-usage-card-line">
              <span className="plan-usage-card-name">{planUsageWindowText(window)}</span>
              <span className="plan-usage-card-value">{t(planUsagePercentText(window))}</span>
            </div>
          ))}
        </div>
      )}
      {contextLabel && <div className="plan-usage-card-foot">{t("Context: {context}", { context: contextLabel })}</div>}
    </>
  );
};

const FAILURE_TEXTS: Record<NonNullable<PlanUsageRefreshResult["failed"]>, AppText> = {
  "machine-offline": "Machine offline", "server-unreachable": "Server unreachable", timeout: "Machine did not confirm the read",
  unconfirmed: "This version cannot confirm remote checks",
  "signed-out": "CLI signed out", "read-failed": "CLI usage unavailable"
};

export const failureText = (failed: NonNullable<PlanUsageRefreshResult["failed"]>): string => t(FAILURE_TEXTS[failed]);

/** A window by its name ("Weekly limit", an app word), after the name of the
 *  models' group its CLI gives it ("Gemini Models, weekly"). */
export function planUsageWindowText(window: PlanUsageWindow): string {
  return window.group ? planUsageWindowTitle({ ...window, label: tMessage(window.label) }) : tMessage(window.label);
}

/** The headline as each CLI words it: Claude Code's ring "Current week (all
 *  models): 87%", Codex's "Weekly limit: 82% used", Antigravity's group
 *  "Gemini Models, weekly: 39% used". */
export function planUsageShown(provider: PlanUsageProvider, window: PlanUsageWindow): string {
  const unused = !window.resetPending && window.usedPercent === undefined;
  return t("{window}: {used}", {
    window: planUsageWindowText(window),
    used: unused ? t("not used yet") : t(planUsagePercentText(window, provider !== "claude-code"))
  });
}

const PlanUsageCardLead = ({ usage, cli, now }: { usage: Extract<ShownPlanUsage, { state: "read" }>; cli: string; now: number }): JSX.Element => {
  useLocale();
  if (usage.accountBlocked) return <span className="plan-usage-card-lead"><PlanUsageStatus tone="reached">{t("Account limit reached")}</PlanUsageStatus></span>;
  const headline = usage.headline;
  if (!headline) {
    return (
      <>
        <span className="plan-usage-card-lead">{t("No limits reported")}</span>
        <span className="plan-usage-card-sub">{t("{cli} reports no plan windows for this account.", { cli })}</span>
      </>
    );
  }
  const reset = planUsageResetText(headline.resetsAt, now);
  if (headline.tone === "reached") {
    const until = t(planUsageResetTime(headline.resetsAt, now) ?? "the limit resets");
    const extraOff = usage.snapshot.facts.some((fact) => fact.label === "Extra usage" && fact.value === "Off");
    return (
      <>
        <span className="plan-usage-card-lead"><PlanUsageStatus tone="reached">{t("Limit reached: {window}", { window: planUsageWindowText(headline) })}</PlanUsageStatus></span>
        <span className="plan-usage-card-sub">
          {extraOff
            ? t("{cli} refuses requests until {until}. Extra usage is off.", { cli, until })
            : t("{cli} refuses requests until {until}.", { cli, until })}
        </span>
      </>
    );
  }
  return (
    <>
      <span className="plan-usage-card-lead"><PlanUsageStatus tone={headline.tone}>{planUsageShown(usage.provider, headline)}</PlanUsageStatus></span>
      {reset && <span className="plan-usage-card-sub">{t(reset)}</span>}
    </>
  );
};

/** Quiet status: a small dot and colored text where the CLI warns or
 *  refuses, plain text otherwise (never a filled pill). */
export const PlanUsageStatus = ({ tone, children }: { tone: PlanUsageTone; children: string }): JSX.Element =>
  tone === "normal"
    ? <>{children}</>
    : <span className={`plan-usage-status is-${tone}`}>{children}</span>;
