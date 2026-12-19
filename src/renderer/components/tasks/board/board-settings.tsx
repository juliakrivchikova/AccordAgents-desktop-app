import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  TASK_COLUMN_KINDS, TASK_COLUMN_KIND_NAMES, lostColumnKind, taskProjectName, type TaskBoard, type TaskBoardChange, type TaskColumnKind
} from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { tasksRequest } from "../use-tasks";
import { Entries } from "./board-settings-entries";
import { BoardFieldsTab } from "./board-settings-fields";
import { BoardTypesTab, removedTypes, sentReplacements, unplacedTypes, type TypeUse } from "./board-settings-types";

type Draft = Required<TaskBoardChange>;
type Column = Draft["columns"][number];

/** Why a change of the columns is refused here: it takes away the board's
 *  last column of a kind it keeps (its only Done column, say). */
function lostKind(before: readonly Column[], after: readonly Column[]): string | undefined {
  return lostColumnKind(before.map((column) => column.kind), after.map((column) => column.kind));
}

function draftOf(board: TaskBoard): Draft {
  return {
    columns: board.columns.map((column) => ({ ...column })),
    types: board.types.map((type) => ({ ...type })),
    priorities: board.priorities.map((priority) => ({ ...priority })),
    fields: board.fields.map((field) => ({ ...field, ...(field.values ? { values: [...field.values] } : {}) })),
    typeReplacements: {}
  };
}

const UNPLACED = "A removed type has tasks now: choose in Types where they move.";

/** How many tasks have each type; null from a server that does not count them yet. */
async function readTypeUse(project: string): Promise<TypeUse> {
  const result = await tasksRequest<TaskBoard>({ action: "board", project, typeUse: true });
  return result.ok ? result.value.typeUse ?? null : undefined;
}

/** A board's settings (mockup v5, 07): its columns with the kind each has,
 *  its types, and its fields with the built-in Priority, saved together. An agent changes the
 *  same with app_tasks_board. With several projects on the board, she picks
 *  whose board (the User, 2026-12-19). */
export const BoardSettingsDialog = (props: { boards: readonly TaskBoard[]; onClose: () => void; onSaved: () => void }): JSX.Element => {
  const [project, setProject] = useState(props.boards[0]!.project);
  const board = props.boards.find((entry) => entry.project === project) ?? props.boards[0]!;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="tasks-settings sm:max-w-[760px]" data-testid="tasks-board-settings">
        <DialogHeader>
          {props.boards.length > 1
            ? (
              <div className="flex items-center gap-2">
                <DialogTitle>Board settings</DialogTitle>
                <AppSelect size="sm" value={board.project} placeholder="Project" ariaLabel="Project" onValueChange={setProject} testId="tasks-settings-project"
                  options={props.boards.map((entry) => ({ value: entry.project, label: taskProjectName(entry.project) }))} />
              </div>
            )
            : <DialogTitle>Board settings · {taskProjectName(board.project)}</DialogTitle>}
        </DialogHeader>
        {/* Another project's board: its own draft. */}
        <BoardSettingsBody key={board.project} board={board} onClose={props.onClose} onSaved={props.onSaved} />
      </DialogContent>
    </Dialog>
  );
};

const BoardSettingsBody = (props: { board: TaskBoard; onClose: () => void; onSaved: () => void }): JSX.Element => {
  const [draft, setDraft] = useState<Draft>(() => draftOf(props.board));
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  // How many tasks have each type, read fresh: removing a used one asks where they go.
  const [typeUse, setTypeUse] = useState<TypeUse>();
  useEffect(() => {
    let live = true;
    void readTypeUse(props.board.project).then((use) => { if (live) setTypeUse(use); });
    return () => { live = false; };
  }, [props.board.project]);
  // The draft as it is now: a save sends the edits made while it read the counts.
  const latest = useRef(draft);
  latest.current = draft;
  const set = <K extends keyof Draft>(key: K) => (items: Draft[K]): void => setDraft((current) => ({ ...current, [key]: items }));
  const unplacedIn = (now: Draft, use: TypeUse): boolean => Boolean(use) && unplacedTypes(now.types, now.typeReplacements, props.board.types, use!).length > 0;
  const save = async (): Promise<void> => {
    setSaving(true);
    setError(undefined);
    if (removedTypes(latest.current.types, props.board.types).length) {
      // The counts again: a type removed while it had no tasks may have some now.
      // A read that fails falls back on the last one; with none, nothing is sent.
      const fresh = await readTypeUse(props.board.project);
      if (fresh !== undefined) setTypeUse(fresh);
      const use = fresh === undefined ? typeUse : fresh;
      const stop = use === undefined
        ? "Could not check which types have tasks. Try Save again."
        : use === null
          ? "Your server has not updated yet: removing a type now would leave its tasks without a type. Remove it once the server updates."
          : unplacedIn(latest.current, use) ? UNPLACED : undefined;
      if (stop) {
        setError(stop);
        setSaving(false);
        return;
      }
    }
    const now = latest.current;
    const result = await tasksRequest<TaskBoard>({
      action: "board-update", requestId: crypto.randomUUID(), project: props.board.project, baseVersion: props.board.version,
      columns: now.columns.map((column) => ({ ...column, name: column.name.trim() })),
      types: now.types.map((type) => ({ ...type, name: type.name.trim() })),
      priorities: now.priorities.map((priority) => ({ ...priority, name: priority.name.trim() })),
      fields: now.fields.map((field) => ({ ...field, name: field.name.trim() })),
      typeReplacements: sentReplacements(now.types, now.typeReplacements, props.board.types)
    });
    if (!result.ok) {
      // Refused for a type that got tasks after the count: ask where they go, in her words.
      const fresh = removedTypes(now.types, props.board.types).length ? await readTypeUse(props.board.project) : undefined;
      if (fresh !== undefined) setTypeUse(fresh);
      setError(unplacedIn(now, fresh) ? UNPLACED : result.error.message);
      setSaving(false);
      return;
    }
    setSaving(false);
    props.onSaved();
    props.onClose();
  };
  return (
    <>
    <Tabs defaultValue="columns">
      <TabsList variant="line">
        <TabsTrigger value="columns">Columns</TabsTrigger>
        <TabsTrigger value="types">Types</TabsTrigger>
        <TabsTrigger value="fields">Fields</TabsTrigger>
      </TabsList>
      <TabsContent value="columns">
        <Entries<Column> items={draft.columns} testId="tasks-settings-columns" addLabel="Add column"
          onChange={(columns) => {
            // The board's last Backlog, Working or Done column stays (its only Done one, say).
            const lost = lostKind(draft.columns, columns);
            if (lost) return setError(lost);
            if (error?.startsWith("A board keeps a ")) setError(undefined);
            set("columns")(columns);
          }}
          make={() => ({ name: "", kind: "other" })}
          row={(column, change) => (
            <>
              <Input aria-label="Column name" value={column.name} onChange={(event) => change({ ...column, name: event.target.value })} />
              <AppSelect size="sm" value={column.kind} ariaLabel="Kind" placeholder="Kind" className="tasks-settings-kind"
                options={TASK_COLUMN_KINDS.map((kind) => ({ value: kind, label: TASK_COLUMN_KIND_NAMES[kind] }))}
                onValueChange={(kind) => change({ ...column, kind: kind as TaskColumnKind })} />
            </>
          )} />
        <p className="task-muted">A kind says what a column means to agents and the app: tasks wait in Backlog, an agent works on one in Working and puts it aside in Paused; the app moves a task out of Working when its agent cannot (to Paused, Blocked or Backlog); Other columns mean what the project's own rules say. One Backlog and one Working column, at most one Paused, and at least one Done.</p>
      </TabsContent>
      <TabsContent value="types">
        <BoardTypesTab saved={props.board.types} types={draft.types} replacements={draft.typeReplacements} use={typeUse}
          onChange={(types, typeReplacements) => {
            setDraft((current) => ({ ...current, types, typeReplacements }));
            // The ask goes once every removed type with tasks has its move.
            if (error === UNPLACED && !unplacedIn({ ...draft, types, typeReplacements }, typeUse)) setError(undefined);
          }} />
      </TabsContent>
      <TabsContent value="fields">
        <BoardFieldsTab fields={draft.fields} priorities={draft.priorities} onFields={set("fields")} onPriorities={set("priorities")} />
      </TabsContent>
    </Tabs>
    {error && <p className="task-error" role="alert">{error}</p>}
    <DialogFooter>
      <Button variant="ghost" onClick={props.onClose}>Cancel</Button>
      <Button onClick={() => void save()} disabled={saving} data-testid="tasks-settings-save">Save</Button>
    </DialogFooter>
    </>
  );
};
