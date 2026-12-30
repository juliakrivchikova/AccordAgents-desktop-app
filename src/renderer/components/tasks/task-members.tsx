import { useState } from "react";
import { ArrowUpRightIcon, CaretRightIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, useLocale } from "@/renderer/lib/i18n";
import { taskMemberStatus } from "../../../shared/taskView";
import type { TaskLive, TaskMember, TaskSummary } from "../../../shared/tasks";
import type { ChatProviderKind } from "../../../shared/types";
import { ChatProviderMark, ChatProviderMarkSlot } from "../chat/chat-member-mark";
import { IconButton } from "../primitives";
import { sayTask, taskStatusParts } from "./task-status-parts";
import { TaskPlanSteps, TaskSectionHead } from "./task-sections";

export interface TaskMembersProps {
  members: readonly TaskMember[];
  /** The task's cards: a member's say what its part waits for. */
  cards?: TaskSummary["cards"];
  /** How each member is doing on the task now. */
  liveOf: (participantId: string) => TaskLive | undefined;
  /** Its provider, when its chat is known here. */
  kindOf: (participantId: string) => ChatProviderKind | undefined;
  /** Opens a member's session (absent where it cannot be opened). */
  onOpenMember?: (participantId: string) => void;
}

/** The members of a task split among several (mockup v7, 13; the User,
 *  2026-12-03): a row each with its provider's mark and status dot, its
 *  handle, how its part stands and its plan's count; the running member's
 *  plan open. Its session opens from the handle or the grey arrow at the
 *  row's end (no repeated "Open session" text). */
export const TaskMembers = (props: TaskMembersProps): JSX.Element => {
  useLocale();
  // Rows the User opened or closed; the others follow whether they run.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const now = Date.now();
  return (
    <section className="task-section" data-testid="task-members">
      <TaskSectionHead title={t("Members")}><span className="task-section-count">{props.members.length}</span></TaskSectionHead>
      <ul className="task-members">
        {props.members.map((member) => {
          const live = props.liveOf(member.participantId);
          const status = taskMemberStatus(member, live, now, props.cards, sayTask);
          const plan = member.plan ?? [];
          const open = plan.length > 0 && (toggled.get(member.participantId) ?? live?.state === "running");
          const kind = props.kindOf(member.participantId);
          const progress = member.progress ?? (plan.length ? { done: plan.filter((step) => step.status === "completed").length, total: plan.length } : undefined);
          const openSession = props.onOpenMember ? () => props.onOpenMember!(member.participantId) : undefined;
          return (
            <li key={member.participantId} className="task-member" data-testid="task-member" data-participant-id={member.participantId}>
              <div className="task-member-row">
                {plan.length > 0
                  ? (
                    <button type="button" className="task-member-caret" aria-expanded={open} aria-label={t(open ? "Hide plan" : "Show plan")}
                      onClick={() => setToggled((current) => new Map(current).set(member.participantId, !open))}>
                      <CaretRightIcon size={11} aria-hidden="true" />
                    </button>
                  )
                  : <span className="task-member-caret" aria-hidden="true" />}
                <span className="chat-agent-glyph">
                  {kind ? <ChatProviderMark member={{ kind }} /> : <ChatProviderMarkSlot />}
                  {(live?.state === "running" || live?.state === "waiting") && <span className={`chat-agent-dot is-${live.state}`} aria-hidden="true" />}
                </span>
                {openSession
                  ? <button type="button" className="task-member-handle" onClick={openSession} data-testid="task-member-handle">{member.handle}</button>
                  : <span className="task-member-handle">{member.handle}</span>}
                <span className="chat-task-meta">{taskStatusParts(status)}</span>
                {/* Its step shows once, in its plan (mockup v7, 13). */}
                {status.detail && (status.tone !== "run" || !open) && <span className="chat-task-detail">{status.detail}</span>}
                <span className="grow" />
                {progress && <span className="task-member-progress tabular-nums">{progress.done}/{progress.total}</span>}
                {openSession && (
                  <IconButton icon={ArrowUpRightIcon} size="xs" label={t("Open @{handle}'s session", { handle: member.handle })} tooltip={t("Open @{handle}'s session", { handle: member.handle })}
                    className="task-member-open" onClick={openSession} data-testid="task-member-open" />
                )}
              </div>
              <Fold open={open} className="task-member-plan"><TaskPlanSteps plan={plan} /></Fold>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
