import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { backlogColumn, defaultTaskPriority, TASK_NOTES_MAX_CHARS, TASK_TITLE_MAX_CHARS, type TaskBoard, type TaskRecord } from "../../../../shared/tasks";
import { useSendSpoken } from "../../chat/speaking-field";
import { useAttachedFiles } from "../../chat/use-attached-files";
import { WritingField } from "../../chat/writing-field";
import { AppSelect } from "../../primitives";
import { tasksRequest } from "../use-tasks";
import { boardProjectLabel } from "./board-projects";
import { boardName, priorityOptions, typeOptions } from "./board-icons";

/** New task (the User's concept, 2026-12-01): into the board's backlog with
 *  no chat and no assignee; Start gives it a chat later. With several
 *  projects on the board, she picks which one (the User, 2026-12-19). */
export const NewTaskDialog = (props: { boards: readonly TaskBoard[]; onClose: () => void; onCreated: (task: TaskRecord) => void }): JSX.Element => {
  useLocale();
  const [project, setProject] = useState(props.boards[0]!.project);
  const board = props.boards.find((entry) => entry.project === project) ?? props.boards[0]!;
  const [title, setTitle] = useState("");
  // Every task has a type: the board's first unless she picks another; Major
  // unless she picks another priority (the User, 2026-12-02).
  const [type, setType] = useState(board.types[0]?.id ?? "");
  const [priority, setPriority] = useState(defaultTaskPriority(board)?.id ?? "");
  // Another project's board has its own types and priorities.
  const pickProject = (next: string): void => {
    const picked = props.boards.find((entry) => entry.project === next);
    if (!picked) return;
    setProject(next);
    setType(picked.types[0]?.id ?? "");
    setPriority(defaultTaskPriority(picked)?.id ?? "");
  };
  const [notes, setNotes] = useState("");
  const { files, attached, isReady } = useAttachedFiles();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const create = async (): Promise<void> => {
    if (!title.trim() || !isReady) return;
    setSaving(true);
    const result = await tasksRequest<TaskRecord>({
      action: "create", requestId: crypto.randomUUID(), project: board.project, title: title.trim(), notes,
      ...(type ? { type } : {}), priority: priority || null, ...(attached ? { inputs: attached } : {})
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    props.onCreated(result.value);
    props.onClose();
  };
  const name = useId();
  const spoken = useSendSpoken(name, () => void create());
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="sm:max-w-[520px]" aria-describedby={undefined} data-testid="tasks-new-task">
        <DialogHeader>
          <DialogTitle>{props.boards.length > 1 ? t("New task") : t("New task in {project}", { project: boardProjectLabel(board.project) })}</DialogTitle>
        </DialogHeader>
        <form className="task-text-form" onSubmit={(event) => { event.preventDefault(); spoken.send(); }}>
          <Input autoFocus aria-label={t("Title")} placeholder={t("Title")} value={title} maxLength={TASK_TITLE_MAX_CHARS} onChange={(event) => setTitle(event.target.value)} />
          <div className="tasks-new-task-pickers">
            {props.boards.length > 1 && (
              <AppSelect size="sm" value={board.project} placeholder={t("Project")} ariaLabel={t("Project")} onValueChange={pickProject} testId="tasks-new-task-project"
                options={props.boards.map((entry) => ({ value: entry.project, label: boardProjectLabel(entry.project) }))} />
            )}
            <AppSelect size="sm" value={type} placeholder={t("Type")} ariaLabel={t("Type")}
              options={typeOptions(board)} onValueChange={setType} testId="tasks-new-task-type" />
            <AppSelect size="sm" value={priority} placeholder={t("Priority")} ariaLabel={t("Priority")}
              options={[...priorityOptions(board), { value: "", label: t("No priority") }]} onValueChange={setPriority}
              testId="tasks-new-task-priority" />
          </div>
          <WritingField className="min-h-16" aria-label={t("Description")} placeholder={t("Description")} rows={6} maxLength={TASK_NOTES_MAX_CHARS} value={notes} readOnly={saving} names={[name]} files={files} onValueChange={setNotes} />
          <p className="task-muted">{t("It lands in {column}. Start it from there to give it a chat.", { column: boardName(backlogColumn(board).name) })}</p>
          {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={props.onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={!title.trim() || !isReady || saving} data-testid="tasks-new-task-create">{t("Create")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
