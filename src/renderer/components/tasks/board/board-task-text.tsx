import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { PencilSimpleIcon, PlusIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { TASK_NOTES_MAX_CHARS, TASK_TITLE_MAX_CHARS, type TaskRecord } from "../../../../shared/tasks";
import { useSendSpoken } from "../../chat/speaking-field";
import { WritingField } from "../../chat/writing-field";
import { MarkdownText } from "../../content/markdown-text";
import { CopyButton, IconButton } from "../../primitives";
import { TaskFiles } from "../task-files";
import { TaskSectionHead } from "../task-sections";
import { useTaskFiles } from "../use-task-files";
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

const NO_FILES: Pick<TaskRecord, "attached"> = {};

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
  const { files, isReady, change } = useTaskFiles(title ? NO_FILES : task);
  const empty = title && !text.trim();
  // A button clicked has the focus too, but does not show it.
  const keyed = (): boolean => Boolean(form.current?.querySelector(":focus-visible"));
  const done = (): void => onDone(keyed());
  const save = async (): Promise<void> => {
    if (empty || !isReady || saving) return;
    const next = title ? text.trim() : text;
    if (next === seen && !change) {
      done();
      return;
    }
    const saidByKey = keyed();
    setSaving(true);
    const refused = await rewrite(field, seen, next, change);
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
  const name = useId();
  const spoken = useSendSpoken(name, () => void save());
  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    spoken.send();
  };
  const write = (next: string): void => {
    setText(next);
    setError(undefined);
  };
  const shared: Omit<ComponentProps<"textarea">, "ref" | "value" | "onChange"> & { "data-unsaved"?: boolean; value: string } = {
    autoFocus: true, "aria-label": t(label), value: text, readOnly: saving, "data-unsaved": text !== seen || Boolean(change) || undefined,
    onKeyDown: (event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter" && (title || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        spoken.send();
      }
      // What is on its way cannot be taken back.
      if (event.key !== "Escape" || saving) return;
      // A title is a line, put back as any field is; a description may be a page of work.
      if (title || (text === seen && !change && !spoken.isSpeaking)) done();
      else setError(t("Not saved yet. Save it, or press Cancel to leave the description as it was."));
    }
  };
  return (
    <form ref={form} className="task-text-form" onSubmit={onSubmit} data-testid="task-text-form">
      {title ? <Textarea {...shared} rows={2} maxLength={TASK_TITLE_MAX_CHARS} onChange={(event) => write(event.target.value)} />
        : <WritingField {...shared} className="min-h-16" rows={8} maxLength={TASK_NOTES_MAX_CHARS} names={[name]} files={files} onValueChange={write} />}
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
      <div className="task-form-actions">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={done}>{t("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={empty || !isReady || saving}>{t("Save")}</Button>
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
  const written = Boolean(task.notes.trim() || task.attached);
  return (
    <section className="task-section" data-testid="task-notes">
      {(written || editing) && (
        <TaskSectionHead title={t("Description")}>
          {!editing && <IconButton ref={opener} icon={PencilSimpleIcon} size="xs" label={t("Edit description")} tooltip={t("Edit description")} onClick={open} />}
        </TaskSectionHead>
      )}
      {editing ? <TextForm task={task} rewrite={rewrite} field="notes" label="Description" onDone={close} />
        : written ? <><MarkdownText content={task.notes} /><TaskFiles attached={task.attached} /></>
          : <button ref={opener} type="button" className="task-add" onClick={open}><PlusIcon size={12} aria-hidden="true" />{t("Add description")}</button>}
    </section>
  );
};
