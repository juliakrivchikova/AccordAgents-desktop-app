import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRightIcon, CaretRightIcon, CheckCircleIcon, CircleIcon, DotsThreeCircleIcon, PlusIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { Input } from "@/components/ui/input";
import { t, tc, useLocale, tMessage } from "@/renderer/lib/i18n";
import { taskDayLabel, taskLinkPlace } from "../../../shared/taskView";
import type { TaskHistoryEntry, TaskLink, TaskPlanStep, TaskRecord } from "../../../shared/tasks";
import { ExternalLink } from "../content/markdown-text";
import { IconButton } from "../primitives";
import { AttachPaper, TaskPaperRow, usePapersNow } from "./task-papers";
import type { TaskChange } from "./use-tasks";

/** A heading of the task's view, with what stands at its end. */
export const TaskSectionHead = (props: { title: string; children?: ReactNode }): JSX.Element => {
  useLocale();
  return (
    <div className="task-section-head">
      <h4>{props.title}</h4>
      {props.children}
    </div>
  );
};

/** The assignee's plan: its CLI's own list (parity 1: as its CLI keeps it),
 *  or the one it wrote with app_tasks_plan when its CLI keeps none, shown
 *  alike: the steps done folded into one line, the rest as they stand. */
export const TaskPlan = (props: { plan: readonly TaskPlanStep[] }): JSX.Element => {
  useLocale();
  return (
    <section className="task-section" data-testid="task-plan">
      <TaskSectionHead title={tc("task", "Plan")}>
        <span className="task-section-count">{props.plan.filter((step) => step.status === "completed").length}/{props.plan.length}</span>
      </TaskSectionHead>
      <TaskPlanSteps plan={props.plan} />
    </section>
  );
};

/** A plan's steps, the done ones folded into one line by default (a task's
 *  plan, a member's under its row, or a chat reply's live plan card). */
export const TaskPlanSteps = (props: { plan: readonly TaskPlanStep[]; foldCompleted?: boolean }): JSX.Element => {
  useLocale();
  const [doneOpen, setDoneOpen] = useState(false);
  const fold = props.foldCompleted ?? true;
  const done = props.plan.filter((step) => step.status === "completed");
  const shown = !fold || doneOpen ? props.plan : props.plan.filter((step) => step.status !== "completed");
  return (
    <ol className="task-plan">
      {fold && done.length > 0 && (
        <li>
          <button type="button" className="task-plan-fold" aria-expanded={doneOpen} onClick={() => setDoneOpen((value) => !value)}>
            <CheckCircleIcon size={16} weight="fill" className="task-plan-mark is-completed" aria-hidden="true" />
            <span>{t("{count} done", { count: done.length })}</span>
            <CaretRightIcon size={11} className="task-plan-caret" aria-hidden="true" />
          </button>
        </li>
      )}
      {shown.map((step, index) => (
        <li key={`${index}:${step.text}`} className={`task-plan-step is-${step.status}`}>
          {step.status === "completed" ? <CheckCircleIcon size={16} weight="fill" className="task-plan-mark is-completed" role="img" aria-label={t("Completed")} />
            : step.status === "in_progress" ? <DotsThreeCircleIcon size={16} className="task-plan-mark is-in-progress" role="img" aria-label={t("In progress")} />
              : <CircleIcon size={16} className="task-plan-mark" role="img" aria-label={t("Pending")} />}
          <span>{step.text}</span>
        </li>
      ))}
    </ol>
  );
};

const NO_PAPERS: NonNullable<TaskRecord["papers"]> = [];

/** The task's links: each opens in the browser; one is added with its label
 *  and address, or taken off. The papers attached to it stand among them. */
export const TaskLinks = (props: {
  task: Pick<TaskRecord, "links" | "papers" | "conversationId">;
  /** Attaches papers to the task, or takes them off it. */
  onPapers: (change: Pick<TaskChange, "addPapers" | "removePapers">) => void;
  onAdd: (link: TaskLink) => Promise<string | undefined>;
  onRemove: (index: number) => Promise<string | undefined>;
}): JSX.Element => {
  useLocale();
  const [adding, setAdding] = useState(false);
  const { links, papers = NO_PAPERS, conversationId } = props.task;
  const papersNow = usePapersNow(papers);
  return (
    <section className="task-section" data-testid="task-links">
      <TaskSectionHead title={t("Links")} />
      {links.length + papers.length > 0 && (
        <ul className="task-links">
          {papers.map((paper) => <TaskPaperRow key={paper.artifactId} paper={paper} now={papersNow.get(paper.artifactId)} onRemove={() => props.onPapers({ removePapers: [paper.artifactId] })} />)}
          {links.map((link, index) => (
            <li key={`${index}:${link.url}`} className="task-link">
              <ExternalLink url={link.url} label={link.label || link.url} />
              <ArrowUpRightIcon size={11} className="task-link-arrow" aria-hidden="true" />
              <span className="task-link-url">{taskLinkPlace(link.url)}</span>
              <IconButton icon={XIcon} size="xs" label={t("Remove link")} tooltip={t("Remove link")} className="task-link-remove" onClick={() => void props.onRemove(index)} />
            </li>
          ))}
        </ul>
      )}
      {adding
        ? <TaskLinkForm onAdd={props.onAdd} onDone={() => setAdding(false)} />
        : (
          <div className="task-adds">
            <button type="button" className="task-add" onClick={() => setAdding(true)} data-testid="task-add-link">
              <PlusIcon size={12} aria-hidden="true" />{t("Add link")}
            </button>
            {conversationId && <AttachPaper chatId={conversationId} attached={papers} onAttach={(artifactId) => props.onPapers({ addPapers: [artifactId] })} />}
          </div>
        )}
    </section>
  );
};

const TaskLinkForm = (props: { onAdd: (link: TaskLink) => Promise<string | undefined>; onDone: () => void }): JSX.Element => {
  useLocale();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const address = url.trim();
    if (!address) return;
    setSending(true);
    const refused = await props.onAdd({ label: label.trim() || address, url: address });
    setSending(false);
    if (refused) {
      setError(refused);
      return;
    }
    props.onDone();
  };
  return (
    <form className="task-link-form" onSubmit={(event) => void submit(event)} data-testid="task-link-form">
      <Input autoFocus aria-label={t("Link label")} placeholder={t("Label")} value={label} data-unsaved={Boolean(label.trim()) || undefined} onChange={(event) => setLabel(event.target.value)} />
      <Input aria-label={t("Link address")} placeholder="https://" value={url} data-unsaved={Boolean(url.trim()) || undefined} onChange={(event) => { setUrl(event.target.value); setError(undefined); }} />
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
      <div className="task-form-actions">
        <Button type="button" size="sm" variant="ghost" onClick={props.onDone}>{t("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={!url.trim() || sending}>{t("Add")}</Button>
      </div>
    </form>
  );
};

/** What happened to the task, newest first, folded. */
export const TaskHistory = (props: { history: readonly TaskHistoryEntry[] }): JSX.Element | null => {
  useLocale();
  const [open, setOpen] = useState(false);
  if (props.history.length === 0) return null;
  return (
    <section className="task-section" data-testid="task-history">
      <button type="button" className="chat-tasks-fold" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <CaretRightIcon className="chat-tasks-fold-caret" size={12} aria-hidden="true" />
        <span>{t("History")}</span>
        <span className="chat-tasks-fold-count">{props.history.length}</span>
      </button>
      <Fold open={open} className="task-history-body">{() => <TaskHistoryList history={props.history} />}</Fold>
    </section>
  );
};

/** The history's entries, newest first. */
export const TaskHistoryList = (props: { history: readonly TaskHistoryEntry[] }): JSX.Element => {
  useLocale();
  const now = Date.now();
  return (
    <ol className="task-history">
      {[...props.history].reverse().map((entry, index) => (
        <li key={`${index}:${entry.at}`}>
          <span className="task-history-text"><b>{entry.by === "User" ? t("User") : entry.by}</b> {entry.text}</span>
          <time dateTime={entry.at} className="task-history-at">{historyTime(entry.at, now)}</time>
        </li>
      ))}
    </ol>
  );
};

function historyTime(iso: string, now: number): string {
  const day = taskDayLabel(iso, now);
  return day === "Today" ? new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false }) : t(day);
}
