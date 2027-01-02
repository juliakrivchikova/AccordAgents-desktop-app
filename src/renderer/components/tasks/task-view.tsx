import { useId, useState, type ReactNode } from "react";
import { ArrowUpRightIcon, PencilSimpleIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";
import { leadWaits, taskStatus } from "../../../shared/taskView";
import { TASK_NOTES_MAX_CHARS, TASK_TITLE_MAX_CHARS, type TaskBoard, type TaskFieldValue, type TaskLive, type TaskRecord } from "../../../shared/tasks";
import type { ChatProviderKind } from "../../../shared/types";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useSendSpoken } from "../chat/speaking-field";
import { WritingField } from "../chat/writing-field";
import { MarkdownText } from "../content/markdown-text";
import { AppSelect, CopyButton, IconButton } from "../primitives";
import { TaskChecklist } from "./task-checklist";
import { TaskFieldGrid, TaskPickers, type TaskUpdate } from "./task-fields";
import { TaskComments, TaskSubscribers } from "./task-comments";
import { TaskAnsweredCards } from "./task-answered-cards";
import { TaskMembers, type TaskMembersProps } from "./task-members";
import { AttachPaper, TaskPapers, type PapersNow } from "./task-papers";
import { TaskFiles } from "./task-files";
import { TaskHistory, TaskLinks, TaskPlan, TaskSectionHead } from "./task-sections";
import { sayTask } from "./task-status-parts";
import { TaskTextLinks } from "./task-text-links";
import { useTaskFiles } from "./use-task-files";
import { textChangedMeanwhile, type TaskRecordState } from "./use-tasks";

export interface TaskViewProps {
  task: TaskRecord;
  board: TaskBoard;
  /** How its assignee is doing now. */
  live?: TaskLive;
  update: TaskUpdate;
  rewrite: TaskRecordState["rewrite"];
  /** The assignee's cards waiting for the User's answer, answerable here; those of a split task's members stand under them (`members`). */
  cards?: ReactNode;
  /** The chat it is shown beside. */
  shownChatId?: string;
  /** Members the task can be given to (its chat's), when the chat is open. */
  assignees?: ReadonlyArray<{ id: string; handle: string }>;
  /** Opens the assignee's session. */
  onOpenSession?: () => void;
  /** A task split among members: how each is doing, its provider, and
   *  opening its session. */
  members?: Pick<TaskMembersProps, "liveOf" | "kindOf" | "onOpenMember" | "held">;
  /** Its papers as their chats have them (usePapersNow). */
  papersNow?: PapersNow;
  /** Reads the task again (after a comment or a subscriber changed). */
  reload: () => void;
}

/** One task, as the chat's side panel shows it (mockup v5; the board has
 *  its own panel, board/board-panel.tsx): its title, type and column, priority and the board's
 *  fields, the cards it waits on, its assignee, its members when its work
 *  is split, its papers and checklist, its assignee's plan, its description,
 *  links, who follows it and its comments, and its history. Every field is changed here or by asking an
 *  agent. */
export const TaskView = (props: TaskViewProps): JSX.Element => {
  useLocale();
  const { task, board } = props;
  const [editing, setEditing] = useState(false);
  const status = taskStatus(task, props.live, Date.now(), "board", sayTask);
  const notStarted = task.labels.columnKind === "backlog" && !task.assignee;
  // Split among members: the main session leads it; how it goes is theirs.
  const split = Boolean(task.members?.length);
  // Since when the box below waits: of a split task it has what holds its lead alone.
  const waits = split ? leadWaits(task, sayTask) : status.tone === "wait" ? status : undefined;
  // Why the last change was refused (a conflict, an address the server
  // does not take), until the next one goes through.
  const [error, setError] = useState<string>();
  const update: TaskUpdate = async (change) => {
    const refused = await props.update(change);
    setError(refused);
    return refused;
  };
  // Under its assignee, wherever that is, and above the plan (mockup v7, 10;
  // the User, 2026-12-03); a server from before checklists gives none.
  const checklist = task.checklist && <TaskChecklist items={task.checklist} update={update} />;
  // There are no tabs here: the papers stand above it, and without any the way to attach one is beside Add link.
  const onPapers = (change: Parameters<TaskUpdate>[0]): void => void update(change);
  const paperCount = task.papers?.length ?? 0;
  const papers = paperCount > 0 && (
    <section className="task-section" data-testid="task-papers">
      <TaskSectionHead title={t("Papers")}><span className="task-section-count">{paperCount}</span></TaskSectionHead>
      <TaskPapers task={task} now={props.papersNow ?? NOT_READ} onPapers={onPapers} />
    </section>
  );
  const assignee = (
    // A split task's assignee is its chat's main session, never picked (the User, 2026-12-03).
    <TaskAssignee task={task} assignees={split ? undefined : props.assignees} update={update} onOpenSession={props.onOpenSession}
      kindOf={props.members?.kindOf}
      state={split ? undefined : assigneeState(status.tone, props.live?.state)} />
  );
  return (
    <div className="task-view" data-testid="task-view" data-task-id={task.id}>
      {editing
        ? <TaskTextForm task={task} rewrite={props.rewrite} onDone={() => setEditing(false)} />
        : (
          <div className="task-title-row">
            <h2 className="task-title">{task.title}</h2>
            <CopyButton text={task.title} label={t("Copy title")} size="xs" />
            <IconButton icon={PencilSimpleIcon} size="xs" label={t("Edit title and description")} tooltip={t("Edit title and description")} onClick={() => setEditing(true)} />
          </div>
        )}
      <TaskPickers task={task} board={board} update={update} />
      {error && <p className="task-error" role="alert" data-testid="task-error">{tMessage(error)}</p>}
      {/* The fields with no value are left out (mockup v5, 02). */}
      <TaskFieldGrid task={task} board={{ ...board, fields: board.fields.filter((field) => hasValue(task.fields[field.id])) }} update={update} />
      {/* Her answer it waits for, in one amber box with how long (mockup v5, 02). */}
      {props.cards && (
        <section className="task-waitbox" data-testid="task-waiting">
          <p className="task-waitbox-title">
            {t("Waits for answer")}
            {waits?.detail && <span className="task-waitbox-age"> · {waits.detail}</span>}
          </p>
          {props.cards}
        </section>
      )}
      <TaskAnsweredCards cards={task.cards} />
      {/* Its background work stopped without finishing: what it was, as its CLI described it. */}
      {status.tone === "stopped" && (
        <section className="task-stoppedbox" data-testid="task-background-stopped">
          <p className="task-stoppedbox-title">{t("Background stopped")}{status.detail && <span className="task-waitbox-age"> · {status.detail}</span>}</p>
          {props.live?.backgroundLabels?.length ? (
            <ul className="task-stoppedbox-list">{props.live.backgroundLabels.map((label, index) => <li key={index}>{label}</li>)}</ul>
          ) : <p className="task-muted">{t("Its background tasks ended with its process before they finished.")}</p>}
        </section>
      )}
      <TaskTextLinks conversationId={task.conversationId} shownChatId={props.shownChatId}>
        {!notStarted && assignee}
        {split && <TaskMembers liveOf={noLive} kindOf={noKind} {...props.members} members={task.members!} cards={task.cards} />}
        {papers}
        {!notStarted && checklist}
        {!split && task.plan && task.plan.length > 0 && <TaskPlan plan={task.plan} />}
        {/* A task not started yet: its description says what it is, under no
            heading (mockup v5, 06). Stored as its notes; the User renamed them
            Description (2026-12-03). */}
        {!editing && (notStarted
          ? (task.notes.trim() || task.attached) && <div className="task-description" data-testid="task-notes"><MarkdownText content={task.notes} /><TaskFiles attached={task.attached} /></div>
          : (
            <section className="task-section" data-testid="task-notes">
              <TaskSectionHead title={t("Description")} />
              {task.notes.trim() ? <MarkdownText content={task.notes} /> : !task.attached && <p className="task-muted">{t("No description yet.")}</p>}
              <TaskFiles attached={task.attached} />
            </section>
          ))}
        {/* Nobody on it yet: who will be, under what it is (mockup v5, 06). */}
        {notStarted && assignee}
        {notStarted && checklist}
        <TaskLinks
          links={task.links}
          onAdd={(link) => props.update({ addLinks: [link] })}
          onRemove={(index) => update({ links: task.links.filter((_, at) => at !== index), baseVersion: task.version })}
        >
          {!papers && <AttachPaper task={task} onPapers={onPapers} />}
        </TaskLinks>
        <TaskSubscribers task={task} onChanged={props.reload} />
        <TaskComments task={task} onChanged={props.reload} />
        <TaskHistory history={task.history} />
      </TaskTextLinks>
    </div>
  );
};

const NOT_READ: PapersNow = new Map();
const noLive = (): undefined => undefined;
const noKind = (): undefined => undefined;

function hasValue(value: TaskFieldValue | undefined): boolean {
  return value !== undefined && String(value).trim() !== "";
}

/** How the assignee is doing, in a word or two after its handle: at work
 *  ("Running" in the card's purple, the User 2026-12-03), only its
 *  background tasks running, or out of the chat (in a grey note, as its card
 *  on the board says). */
function assigneeState(tone: string, live: string | undefined): AssigneeState | undefined {
  if (live === "removed") return { label: "removed from the chat" };
  if (live === "archived") return { label: "chat archived" };
  if (tone === "run") return { label: "Running", run: true };
  return tone === "background" ? { label: "background tasks" } : tone === "stopped" ? { label: "background stopped" } : undefined;
}

interface AssigneeState {
  label: AppText;
  /** At work: the purple of a running task's status. */
  run?: boolean;
}

/** The assignee: its provider's mark (mockup v7, 13), then a picker of the
 *  chat's members when the chat is open, else its handle; its session opens
 *  from the handle or the grey arrow at the row's end, as a member's does (no
 *  "Open session" link; the User, 2026-12-03). */
const TaskAssignee = (props: {
  task: TaskRecord;
  assignees?: ReadonlyArray<{ id: string; handle: string }>;
  update: TaskUpdate;
  onOpenSession?: () => void;
  /** A member's provider, when its chat is known here. */
  kindOf?: (participantId: string) => ChatProviderKind | undefined;
  /** How it is doing, in a word after its handle. */
  state?: AssigneeState;
}): JSX.Element => {
  useLocale();
  const current = props.task.assignee;
  const [shown, setShown] = useState<string>();
  // The mark of the one the row shows, the new one while it is saved.
  const shownId = shown ?? current?.participantId;
  const kind = shownId ? props.kindOf?.(shownId) : undefined;
  const options = props.assignees
    ? [...props.assignees.map((member) => ({ value: member.id, label: member.handle })), { value: "", label: t("Not assigned") }]
    : undefined;
  // A member no longer in the chat stays named.
  if (options && current && !options.some((option) => option.value === current.participantId)) {
    options.unshift({ value: current.participantId, label: current.handle });
  }
  return (
    <div className="task-assignee" data-testid="task-assignee">
      <span className="task-label">{t("Assignee")}</span>
      {kind && <span className="chat-agent-glyph"><ChatProviderMark member={{ kind }} /></span>}
      {options ? (
        <AppSelect
          variant="ghost"
          size="sm"
          value={shown ?? current?.participantId ?? ""}
          options={options}
          placeholder={t("not assigned yet")}
          ariaLabel={t("Assignee")}
          onValueChange={(value) => {
            if (value === (current?.participantId ?? "")) return;
            setShown(value);
            void props.update({ assignee: value || null }).finally(() => setShown(undefined));
          }}
        />
      ) : current
        ? props.onOpenSession
          ? <button type="button" className="task-member-handle" onClick={props.onOpenSession} data-testid="task-assignee-handle">{current.handle}</button>
          : <span>{current.handle}</span>
        : <span className="task-muted">{t("not assigned yet")}</span>}
      {current && props.state && (
        <span className="task-assignee-state" data-testid="task-assignee-state">
          · {props.state.run ? <span className="chat-task-status is-run">{t(props.state.label)}</span> : t(props.state.label)}
        </span>
      )}
      <span className="grow" />
      {current && props.onOpenSession && (
        <IconButton icon={ArrowUpRightIcon} size="xs" label={t("Open @{handle}'s session", { handle: current.handle })} tooltip={t("Open @{handle}'s session", { handle: current.handle })}
          className="task-member-open" onClick={props.onOpenSession} data-testid="task-open-session" />
      )}
    </div>
  );
};

/** The title and description (its notes), changed together. Another change of
 *  the task does not stop them; one of the same text is not written over
 *  before the User is told. */
const TaskTextForm = ({ task, rewrite, onDone }: { task: TaskRecord; rewrite: TaskRecordState["rewrite"]; onDone: () => void }): JSX.Element => {
  useLocale();
  /** What is written over, as the User saw it. */
  const [seen, setSeen] = useState({ title: task.title, notes: task.notes });
  const [title, setTitle] = useState(seen.title);
  const [notes, setNotes] = useState(seen.notes);
  const { files, isReady, change } = useTaskFiles(task);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const save = async (): Promise<void> => {
    if (!title.trim() || !isReady || saving) return;
    setSaving(true);
    let refusal: string | undefined;
    for (const [field, text, label, files] of [["title", title.trim(), "Title", undefined], ["notes", notes, "Description", change]] as const) {
      if (refusal || (text === seen[field] && !files)) continue;
      const refused = await rewrite(field, seen[field], text, files);
      if (!refused || "now" in refused) setSeen((last) => ({ ...last, [field]: refused?.now ?? text }));
      if (refused) refusal = "now" in refused ? textChangedMeanwhile(label) : refused.why;
    }
    setSaving(false);
    setError(refusal);
    if (!refusal) onDone();
  };
  const name = useId();
  const spoken = useSendSpoken(name, () => void save());
  return (
    <form className="task-text-form" onSubmit={(event) => { event.preventDefault(); spoken.send(); }} data-testid="task-text-form">
      <Input autoFocus aria-label={t("Title")} value={title} data-unsaved={title !== seen.title || undefined} readOnly={saving} maxLength={TASK_TITLE_MAX_CHARS} onChange={(event) => setTitle(event.target.value)} />
      <WritingField className="min-h-16" aria-label={t("Description")} value={notes} data-unsaved={notes !== seen.notes || Boolean(change) || undefined} readOnly={saving} rows={8} maxLength={TASK_NOTES_MAX_CHARS} placeholder={t("Description")}
        names={[name]} files={files} onValueChange={setNotes} />
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
      <div className="task-form-actions">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onDone}>{t("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={!title.trim() || !isReady || saving}>{t("Save")}</Button>
      </div>
    </form>
  );
};
