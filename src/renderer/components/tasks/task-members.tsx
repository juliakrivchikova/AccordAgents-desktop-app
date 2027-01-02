import { useState, type ReactNode } from "react";
import { ArrowUpRightIcon, CaretRightIcon, ChatCircleDotsIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, useLocale } from "@/renderer/lib/i18n";
import { openTaskCards } from "../../../shared/taskCards";
import { taskMemberStatus } from "../../../shared/taskView";
import type { TaskLive, TaskMember, TaskSummary } from "../../../shared/tasks";
import type { ChatProviderKind } from "../../../shared/types";
import { ChatProviderMark, ChatProviderMarkSlot } from "../chat/chat-member-mark";
import { IconButton } from "../primitives";
import { sayTask } from "./task-status-parts";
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
  /** The papers and cards of this very member, shown under it. `isHeld`: it waits for them; others it works on beside. */
  held?: (participantId: string, isHeld: boolean) => ReactNode;
}

/** The members of a task split among several (mockup v7, 13; the User,
 *  2026-12-03) under a heading of their own: the chat's side panel. */
export const TaskMembers = (props: TaskMembersProps): JSX.Element => {
  useLocale();
  return (
    <section className="task-section" data-testid="task-members">
      <TaskSectionHead title={t("Members")}><span className="task-section-count">{props.members.length}</span></TaskSectionHead>
      <TaskMemberRows {...props} />
    </section>
  );
};

/** A row each: its provider's mark, its handle, how it does on its part and
 *  its plan's count, which unfolds the plan. Under one that waits for the
 *  User, on an amber ground, stands what holds it (the User, 2027-01-02).
 *  Its session opens from the handle or the grey arrow at the row's end (no
 *  repeated "Open session" text). */
export const TaskMemberRows = (props: TaskMembersProps): JSX.Element => {
  useLocale();
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const now = Date.now();
  const toggle = (id: string): void => setUnfolded((current) => new Set(current.has(id) ? [...current].filter((one) => one !== id) : [...current, id]));
  return (
    <ul className="task-members">
      {props.members.map((member) => {
        const { participantId, handle, plan = [] } = member;
        const live = props.liveOf(participantId);
        const status = taskMemberStatus(member, live, now, props.cards, sayTask);
        // A part that waits for another member, or is blocked by something else, waits too, but not for her.
        const isHeld = status.tone === "wait" && (live?.state === "waiting" || openTaskCards(props).some((card) => card.toId === participantId));
        const open = plan.length > 0 && unfolded.has(participantId);
        const kind = props.kindOf(participantId);
        const progress = member.progress ?? (plan.length ? { done: plan.filter((step) => step.status === "completed").length, total: plan.length } : undefined);
        const count = progress && `${progress.done}/${progress.total}`;
        const openSession = props.onOpenMember ? () => props.onOpenMember!(participantId) : undefined;
        const label = t("Open @{handle}'s session", { handle });
        return (
          <li key={participantId} className="task-member" data-testid="task-member" data-participant-id={participantId} data-waits={isHeld || undefined}>
            <div className="task-member-row">
              {kind ? <ChatProviderMark member={{ kind }} /> : <ChatProviderMarkSlot />}
              {openSession
                ? <button type="button" className="task-member-handle" onClick={openSession} data-testid="task-member-handle">{handle}</button>
                : <span className="task-member-handle">{handle}</span>}
              <span className={`chat-task-status is-${status.tone}`} data-testid="task-session-state">
                {isHeld && <ChatCircleDotsIcon size={14} weight="fill" aria-hidden="true" />}{status.state ?? status.label}
              </span>
              {/* Its step shows once, in its plan (mockup v7, 13). */}
              {status.detail && (status.tone !== "run" || !open) && <span className="chat-task-detail">{status.detail}</span>}
              {count && (plan.length > 0
                ? (
                  <button type="button" className="task-member-progress" aria-expanded={open} aria-label={t(open ? "Hide plan" : "Show plan")} onClick={() => toggle(participantId)}>
                    {count}<CaretRightIcon size={11} aria-hidden="true" />
                  </button>
                )
                : <span className="task-member-progress">{count}</span>)}
              {openSession && (
                <IconButton icon={ArrowUpRightIcon} size="xs" label={label} tooltip={label} className="task-member-open" onClick={openSession} data-testid="task-member-open" />
              )}
            </div>
            <div className="task-member-held">{props.held?.(participantId, isHeld)}</div>
            <Fold open={open} className="task-member-plan"><TaskPlanSteps plan={plan} /></Fold>
          </li>
        );
      })}
    </ul>
  );
};
