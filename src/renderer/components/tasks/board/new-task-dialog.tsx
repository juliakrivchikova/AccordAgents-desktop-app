import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { backlogColumn, defaultTaskPriority, TASK_NOTES_MAX_CHARS, TASK_TITLE_MAX_CHARS, taskProjectName, type TaskBoard, type TaskRecord } from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { tasksRequest } from "../use-tasks";

/** New task (the User's concept, 2026-12-01): into the board's backlog with
 *  no chat and no assignee; Start gives it a chat later. */
export const NewTaskDialog = (props: { board: TaskBoard; onClose: () => void; onCreated: (task: TaskRecord) => void }): JSX.Element => {
  const [title, setTitle] = useState("");
  // Every task has a type: the board's first unless she picks another; Major
  // unless she picks another priority (the User, 2026-12-02).
  const [type, setType] = useState(props.board.types[0]?.id ?? "");
  const [priority, setPriority] = useState(defaultTaskPriority(props.board)?.id ?? "");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const create = async (): Promise<void> => {
    if (!title.trim()) return;
    setSaving(true);
    const result = await tasksRequest<TaskRecord>({
      action: "create", requestId: crypto.randomUUID(), project: props.board.project, title: title.trim(), notes,
      ...(type ? { type } : {}), priority: priority || null
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    props.onCreated(result.value);
    props.onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="sm:max-w-[520px]" data-testid="tasks-new-task">
        <DialogHeader>
          <DialogTitle>New task in {taskProjectName(props.board.project)}</DialogTitle>
        </DialogHeader>
        <form className="task-text-form" onSubmit={(event) => { event.preventDefault(); void create(); }}>
          <Input autoFocus aria-label="Title" placeholder="Title" value={title} maxLength={TASK_TITLE_MAX_CHARS} onChange={(event) => setTitle(event.target.value)} />
          <div className="tasks-new-task-pickers">
            <AppSelect size="sm" value={type} placeholder="Type" ariaLabel="Type"
              options={props.board.types.map((entry) => ({ value: entry.id, label: entry.name }))} onValueChange={setType} testId="tasks-new-task-type" />
            <AppSelect size="sm" value={priority} placeholder="Priority" ariaLabel="Priority"
              options={[...props.board.priorities.map((entry) => ({ value: entry.id, label: entry.name })), { value: "", label: "No priority" }]} onValueChange={setPriority}
              testId="tasks-new-task-priority" />
          </div>
          <Textarea aria-label="Notes" placeholder="Notes" rows={6} maxLength={TASK_NOTES_MAX_CHARS} value={notes} onChange={(event) => setNotes(event.target.value)} />
          <p className="task-muted">It lands in {backlogColumn(props.board).name}. Start it from there to give it a chat.</p>
          {error && <p className="task-error" role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={props.onClose}>Cancel</Button>
            <Button type="submit" disabled={!title.trim() || saving} data-testid="tasks-new-task-create">Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
