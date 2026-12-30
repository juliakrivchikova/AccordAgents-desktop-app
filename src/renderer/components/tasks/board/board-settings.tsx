import { useEffect, useState, type ReactNode } from "react";
import { KanbanIcon, ListChecksIcon, TagIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import type { TaskBoard, TaskBoardChange } from "../../../../shared/tasks";
import { AppSelect } from "../../primitives";
import { tasksRequest } from "../use-tasks";
import { boardProjectLabel } from "./board-projects";
import { BoardColumnsTab } from "./board-settings-columns";
import { addedField, BoardFieldsTab, NEW_FIELD, type NewFieldDraft } from "./board-settings-fields";
import { BoardTypesTab, removedTypes, sentReplacements, unplacedTypes, type TypeUse } from "./board-settings-types";

type Draft = Required<TaskBoardChange>;

function draftOf(board: TaskBoard): Draft {
  return {
    columns: board.columns.map((column) => ({ ...column })),
    types: board.types.map((type) => ({ ...type })),
    priorities: board.priorities.map((priority) => ({ ...priority })),
    fields: board.fields.map((field) => ({ ...field, ...(field.values ? { values: [...field.values] } : {}) })),
    typeReplacements: {}
  };
}

/** The board as a save sends it: the names trimmed, the field typed in the last row with the rest. */
function sentChange(draft: Draft, adding: NewFieldDraft, savedTypes: TaskBoard["types"]): Draft {
  const added = addedField(adding);
  return {
    columns: draft.columns.map((column) => ({ ...column, name: column.name.trim() })),
    types: draft.types.map((type) => ({ ...type, name: type.name.trim() })),
    priorities: draft.priorities.map((priority) => ({ ...priority, name: priority.name.trim(), red: priority.red === true })),
    fields: [...draft.fields, ...(added ? [added] : [])].map((field) => ({ ...field, name: field.name.trim(), onCards: field.onCards === true })),
    typeReplacements: sentReplacements(draft.types, draft.typeReplacements, savedTypes)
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
  useLocale();
  const [project, setProject] = useState(props.boards[0]!.project);
  // What is being saved stays as it is until the server answers.
  const [saving, setSaving] = useState(false);
  const board = props.boards.find((entry) => entry.project === project) ?? props.boards[0]!;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="tasks-settings gap-0 overflow-hidden p-0 sm:max-w-[880px]" aria-describedby={undefined} data-testid="tasks-board-settings">
        <Tabs defaultValue="columns" orientation="vertical" className="tasks-settings-panes gap-0">
          <div className="tasks-settings-nav">
            <DialogTitle>{t("Board settings")}</DialogTitle>
            {props.boards.length > 1
              ? <AppSelect size="sm" className="w-auto" disabled={saving} value={board.project} placeholder={t("Project")} ariaLabel={t("Project")} onValueChange={setProject} testId="tasks-settings-project"
                  options={props.boards.map((entry) => ({ value: entry.project, label: boardProjectLabel(entry.project) }))} />
              : <span className="tasks-settings-project">{boardProjectLabel(board.project)}</span>}
            <TabsList variant="nav" aria-label={t("Board settings")}>
              <TabsTrigger value="columns"><KanbanIcon aria-hidden="true" />{t("Columns")}</TabsTrigger>
              <TabsTrigger value="types"><TagIcon aria-hidden="true" />{t("Types")}</TabsTrigger>
              <TabsTrigger value="fields"><ListChecksIcon aria-hidden="true" />{t("Fields")}</TabsTrigger>
            </TabsList>
          </div>
          {/* Another project's board: its own draft. */}
          <BoardSettingsBody key={board.project} board={board} saving={saving} onSaving={setSaving} onClose={props.onClose} onSaved={props.onSaved} />
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};

/** One of the settings' sections: what it is for, then its list, which scrolls under it. */
const Section = (props: { value: string; title: AppText; about: AppText; children: ReactNode }): JSX.Element => {
  useLocale();
  return (
    <TabsContent value={props.value} className="tasks-settings-section">
      <h3>{t(props.title)}</h3>
      <p className="tasks-settings-about">{t(props.about)}</p>
      <div className="tasks-settings-scroll">{props.children}</div>
    </TabsContent>
  );
};

interface BoardSettingsBodyProps {
  board: TaskBoard;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
}

const BoardSettingsBody = ({ saving, onSaving: setSaving, ...props }: BoardSettingsBodyProps): JSX.Element => {
  useLocale();
  const [saved] = useState<Draft>(() => draftOf(props.board));
  const [draft, setDraft] = useState(saved);
  const [adding, setAdding] = useState(NEW_FIELD);
  const [error, setError] = useState<string>();
  /** A column that has to stay, just now taken off or given another kind. */
  const [refusal, setRefusal] = useState<string>();
  // How many tasks have each type, read fresh: removing a used one asks where they go.
  const [typeUse, setTypeUse] = useState<TypeUse>();
  useEffect(() => {
    let live = true;
    void readTypeUse(props.board.project).then((use) => { if (live) setTypeUse(use); });
    return () => { live = false; };
  }, [props.board.project]);
  const change = sentChange(draft, adding, props.board.types);
  const set = <K extends keyof Draft>(key: K) => (items: Draft[K]): void => setDraft((current) => ({ ...current, [key]: items }));
  const unplacedIn = (now: Draft, use: TypeUse): boolean => Boolean(use) && unplacedTypes(now.types, now.typeReplacements, props.board.types, use!).length > 0;
  const save = async (): Promise<void> => {
    setSaving(true);
    setError(undefined);
    setRefusal(undefined);
    const removes = removedTypes(draft.types, props.board.types).length > 0;
    if (removes) {
      // The counts again: a type removed while it had no tasks may have some now.
      // A read that fails falls back on the last one; with none, nothing is sent.
      const fresh = await readTypeUse(props.board.project);
      if (fresh !== undefined) setTypeUse(fresh);
      const use = fresh === undefined ? typeUse : fresh;
      const stop = use === undefined
        ? "Could not check which types have tasks. Try Save again."
        : use === null
          ? "Your server has not updated yet: removing a type now would leave its tasks without a type. Remove it once the server updates."
          : unplacedIn(draft, use) ? UNPLACED : undefined;
      if (stop) {
        setError(stop);
        setSaving(false);
        return;
      }
    }
    const result = await tasksRequest<TaskBoard>({
      action: "board-update", requestId: crypto.randomUUID(), project: props.board.project, baseVersion: props.board.version, ...change
    });
    if (!result.ok) {
      // Refused for a type that got tasks after the count: ask where they go, in her words.
      const fresh = removes ? await readTypeUse(props.board.project) : undefined;
      if (fresh !== undefined) setTypeUse(fresh);
      setError(unplacedIn(draft, fresh) ? UNPLACED : result.error.message);
      setSaving(false);
      return;
    }
    setSaving(false);
    props.onSaved();
    props.onClose();
  };
  // Edited back to what it was, there is nothing to save.
  const changed = JSON.stringify(change) !== JSON.stringify(sentChange(saved, NEW_FIELD, props.board.types));
  const alert = refusal ?? error;
  return (
    <div className="tasks-settings-pane">
      <div className="tasks-settings-sections" {...(saving ? { inert: "" } : {})}>
        <Section value="columns" title="Columns" about="The board from left to right. A column's kind tells agents and the app what the column is for.">
          <BoardColumnsTab columns={draft.columns} onChange={set("columns")} onRefused={setRefusal} />
        </Section>
        <Section value="types" title="Types" about="Every task has a type. When you remove one that tasks have, you choose the type they move to.">
          <BoardTypesTab saved={props.board.types} types={draft.types} replacements={draft.typeReplacements} use={typeUse}
            onChange={(types, typeReplacements) => {
              setDraft((current) => ({ ...current, types, typeReplacements }));
              // The ask goes once every removed type with tasks has its move.
              if (error === UNPLACED && !unplacedIn({ ...draft, types, typeReplacements }, typeUse)) setError(undefined);
            }} />
        </Section>
        <Section value="fields" title="Fields" about="What a task records besides its type. An agent can add one too: “add a Size field with S, M, L and show it on cards”.">
          <BoardFieldsTab fields={draft.fields} priorities={draft.priorities} onFields={set("fields")} onPriorities={set("priorities")}
            adding={adding} onAdding={setAdding} />
        </Section>
      </div>
      <DialogFooter className="tasks-settings-foot mx-0 mb-0 rounded-bl-none">
        {alert && <p className="task-error" role="alert">{tMessage(alert)}</p>}
        <Button variant="ghost" onClick={props.onClose}>{t("Cancel")}</Button>
        <Button onClick={() => void save()} disabled={saving || !changed} data-testid="tasks-settings-save">{t("Save")}</Button>
      </DialogFooter>
    </div>
  );
};
