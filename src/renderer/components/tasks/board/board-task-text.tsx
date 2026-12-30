import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { PencilSimpleIcon, PlusIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { TASK_NOTES_MAX_CHARS, TASK_TITLE_MAX_CHARS, type TaskRecord } from "../../../../shared/tasks";
import { MarkdownText } from "../../content/markdown-text";
import { CopyButton, IconButton } from "../../primitives";
import { TaskSectionHead } from "../task-sections";
import { textChangedMeanwhile, type TaskRecordState } from "../use-tasks";

export interface BoardTaskTextProps {
  task: TaskRecord;
  rewrite: TaskRecordState["rewrite"];
}

interface TextFormProps extends BoardTaskTextProps {
  field: "title" | "notes";
  label: "Title" | "Description";
  /** Closed, and whether with the keyboard. */
  onDone: (keyed: boolean) => void;
}

/** A text of the task being changed. Another change of the task does not stop
 *  it; one of this very text is not written over before the User is told. */
const TextForm = ({ task, rewrite, field, label, onDone }: TextFormProps): JSX.Element => {
  useLocale();
  const title = field === "title";
  const form = useRef<HTMLFormElement>(null);
  /** What it is written over, as the User saw it. */
  const [seen, setSeen] = useState(task[field]);
  const [text, setText] = useState(seen);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const empty = title && !text.trim();
  // A button clicked has the focus too, but does not show it.
  const keyed = (): boolean => Boolean(form.current?.querySelector(":focus-visible"));
  const done = (): void => onDone(keyed());
  const save = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    if (empty || saving) return;
    const next = title ? text.trim() : text;
    if (next === seen) {
      done();
      return;
    }
    const saidByKey = keyed();
    setSaving(true);
    const refused = await rewrite(field, seen, next);
    setSaving(false);
    if (!refused) {
      // Save gives the focus up while it is off; a click elsewhere meanwhile took it.
      onDone(saidByKey && (document.activeElement === document.body || keyed()));
    } else if ("now" in refused) {
      setSeen(refused.now);
      setError(textChangedMeanwhile(label));
    } else {
      setError(refused.why);
    }
  };
  return (
    <form ref={form} className="task-text-form" onSubmit={(event) => void save(event)} data-testid="task-text-form">
      <Textarea autoFocus aria-label={t(label)} rows={title ? 2 : 8} value={text} readOnly={saving} maxLength={title ? TASK_TITLE_MAX_CHARS : TASK_NOTES_MAX_CHARS}
        data-unsaved={text !== seen || undefined}
        onChange={(event) => {
          setText(event.target.value);
          setError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && (title || event.metaKey || event.ctrlKey)) void save(event);
          // What is on its way cannot be taken back.
          if (event.key !== "Escape" || saving) return;
          // A title is a line, put back as any field is; a description may be a page of work.
          if (title || text === seen) done();
          else setError(t("Not saved yet. Save it, or press Cancel to leave the description as it was."));
        }} />
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
      <div className="task-form-actions">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={done}>{t("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={empty || saving}>{t("Save")}</Button>
      </div>
    </form>
  );
};

/** Whether a text is being changed. Left with the keyboard, the focus goes
 *  back to what opened it; a mouse is somewhere else already. */
function useTextEditing() {
  const [editing, setEditing] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const goBack = useRef(false);
  useLayoutEffect(() => {
    if (!editing && goBack.current) opener.current?.focus();
    goBack.current = false;
  }, [editing]);
  return {
    editing, opener,
    open: () => setEditing(true),
    close: (keyed: boolean) => {
      goBack.current = keyed;
      setEditing(false);
    }
  };
}

/** The task's title: a click changes it where it stands. */
export const BoardTaskTitle = ({ task, rewrite }: BoardTaskTextProps): JSX.Element => {
  useLocale();
  const { editing, opener, open, close } = useTextEditing();
  if (editing) return <TextForm task={task} rewrite={rewrite} field="title" label="Title" onDone={close} />;
  return (
    <div className="tasks-board-task-title-row">
      <h2 className="tasks-board-task-title">
        <button ref={opener} type="button" aria-description={t("Click to edit")} onClick={open} data-testid="task-title">{task.title}</button>
      </h2>
      <CopyButton text={task.title} label={t("Copy title")} size="xs" />
    </div>
  );
};

/** Its description (stored as its notes; the User, 2026-12-03). */
export const BoardTaskNotes = ({ task, rewrite }: BoardTaskTextProps): JSX.Element => {
  useLocale();
  const { editing, opener, open, close } = useTextEditing();
  const written = Boolean(task.notes.trim());
  return (
    <section className="task-section" data-testid="task-notes">
      {(written || editing) && (
        <TaskSectionHead title={t("Description")}>
          {!editing && <IconButton ref={opener} icon={PencilSimpleIcon} size="xs" label={t("Edit description")} tooltip={t("Edit description")} onClick={open} />}
        </TaskSectionHead>
      )}
      {editing ? <TextForm task={task} rewrite={rewrite} field="notes" label="Description" onDone={close} />
        : written ? <MarkdownText content={task.notes} />
          : <button ref={opener} type="button" className="task-add" onClick={open}><PlusIcon size={12} aria-hidden="true" />{t("Add description")}</button>}
    </section>
  );
};
