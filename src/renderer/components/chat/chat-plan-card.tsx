import { useState } from "react";
import { CaretRightIcon, CheckCircleIcon, ListChecksIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import type { TaskPlanStep } from "../../../shared/tasks";
import { TaskPlanSteps } from "../tasks/task-sections";

export interface ChatPlanCardProps {
  plan: readonly TaskPlanStep[];
  /** Live streaming turn: expanded by default; finished reply: collapsed by default. */
  live?: boolean;
}

interface ChatPlanSummary {
  completed: number;
  total: number;
  allDone: boolean;
  percent: number;
  activeStep?: string;
}

export function summarizeChatPlan(plan: readonly TaskPlanStep[]): ChatPlanSummary {
  let completed = 0;
  let activeStep: string | undefined;
  for (const step of plan) {
    if (step.status === "completed") completed += 1;
    else if (step.status === "in_progress" && activeStep === undefined) activeStep = step.text;
  }
  const total = plan.length;
  const allDone = total > 0 && completed === total;
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { completed, total, allDone, percent, activeStep };
}

/** Collapsible plan checklist rendered inside a chat reply (live while streaming,
 *  collapsed summary once finished). Reuses TaskPlanSteps from the task panel. */
export const ChatPlanCard = (props: ChatPlanCardProps): JSX.Element | null => {
  useLocale();
  const isLive = Boolean(props.live);
  const [override, setOverride] = useState<{ live: boolean; open: boolean } | undefined>(undefined);
  if (props.plan.length === 0) return null;

  const open = override && override.live === isLive ? override.open : isLive;
  const summary = summarizeChatPlan(props.plan);
  const countLabel = summary.allDone
    ? t("({completed}/{total} completed)", { completed: summary.completed, total: summary.total })
    : `(${summary.completed}/${summary.total})`;
  const preview = !open && isLive ? summary.activeStep : undefined;

  return (
    <section
      className={`chat-plan-card ${isLive ? "is-live" : "is-finished"} ${summary.allDone ? "is-complete" : ""}`}
      data-testid="chat-plan-card"
      data-live={isLive ? "true" : "false"}
      data-expanded={open ? "true" : "false"}
      aria-label={t("Plan {count}", { count: countLabel })}
    >
      <button
        type="button"
        className="chat-plan-card-toggle"
        aria-expanded={open}
        onClick={() => setOverride({ live: isLive, open: !open })}
      >
        <span className="chat-plan-card-lead">
          {summary.allDone ? (
            <CheckCircleIcon size={14} weight="fill" className="chat-plan-card-icon is-complete" aria-hidden="true" />
          ) : (
            <ListChecksIcon size={14} className="chat-plan-card-icon" aria-hidden="true" />
          )}
          <span className="chat-plan-card-title">{tc("task", "Plan")}</span>
          <span className="chat-plan-card-count">{countLabel}</span>
          {preview && <span className="chat-plan-card-preview">{preview}</span>}
        </span>
        <span className="chat-plan-card-end">
          <span className="chat-plan-card-meter" aria-hidden="true">
            <span className="chat-plan-card-meter-fill" style={{ transform: `scaleX(${summary.percent / 100})` }} />
          </span>
          <CaretRightIcon size={12} className="chat-plan-card-caret" aria-hidden="true" />
        </span>
      </button>
      <Fold open={open} motion="fade" className="chat-plan-card-body">
        <TaskPlanSteps plan={props.plan} foldCompleted={!summary.allDone} />
      </Fold>
    </section>
  );
};
