import { useState } from "react";
import {
  CellSignalHighIcon, ChatCircleIcon, CircleHalfIcon, DiamondsFourIcon, FunnelSimpleIcon, ListBulletsIcon, UserCircleIcon, type Icon
} from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { TaskBoard } from "../../../../shared/tasks";
import { AppMultiSelect, multiSelectToggled, type AppSelectOption } from "../../primitives";
import { NOT_ASSIGNED, type BoardFilterValues } from "./board-filters-state";
import { columnOptions, priorityOptions, typeOptions } from "./board-icons";
import { BoardMenuContent, MenuCheck } from "./board-menu-parts";

/** One property the board filters by: the values offered and those chosen. */
export interface BoardFilter {
  /** Its chip's test id is "tasks-board-<key>". */
  key: string;
  name: string;
  icon: Icon;
  values: readonly string[];
  options: AppSelectOption[];
  /** Its values are the project's own (chats, handles, a field's), any number of them: they can be searched. */
  searched?: boolean;
  clearLabel?: string;
  set: (values: string[]) => void;
}

export interface BoardFiltersInput {
  board: TaskBoard;
  /** The values in force (those still on the board). */
  filters: BoardFilterValues;
  onFilters: (next: BoardFilterValues) => void;
  chats: readonly string[];
  chatOptions: AppSelectOption[];
  onChats: (next: string[]) => void;
  /** Handles the assignee filter offers. */
  assignees: readonly string[];
}

export function boardFilters({ board, filters, onFilters, chats, chatOptions, onChats, assignees }: BoardFiltersInput): BoardFilter[] {
  const set = (patch: Partial<BoardFilterValues>): void => onFilters({ ...filters, ...patch });
  return [
    { key: "priority", name: "Priority", icon: CellSignalHighIcon, values: filters.priorities, options: priorityOptions(board), set: (priorities) => set({ priorities }) },
    { key: "assignee", name: "Assignee", icon: UserCircleIcon, values: filters.assignees, searched: true,
      options: [...assignees.map((handle) => ({ value: handle, label: handle })), { value: NOT_ASSIGNED, label: "Not assigned" }],
      set: (values) => set({ assignees: values }) },
    { key: "column-filter", name: "Column", icon: CircleHalfIcon, values: filters.columns, options: columnOptions(board), set: (columns) => set({ columns }) },
    { key: "type", name: "Type", icon: DiamondsFourIcon, values: filters.types, options: typeOptions(board), set: (types) => set({ types }) },
    { key: "chat", name: "Chat", icon: ChatCircleIcon, values: chats, searched: true, clearLabel: "Show all chats", options: chatOptions, set: onChats },
    ...board.fields.filter((field) => field.kind === "list" && field.values?.length).map((field): BoardFilter => ({
      key: `field-${field.id}`, name: field.name, icon: ListBulletsIcon, searched: true, values: filters.fields[field.id] ?? [],
      options: (field.values ?? []).map((value) => ({ value, label: value })),
      set: (values) => set({ fields: { ...filters.fields, [field.id]: values } })
    }))
  ];
}

const FilterValues = ({ filter }: { filter: BoardFilter }): JSX.Element => {
  useLocale();
  const [query, setQuery] = useState("");
  const { name, options, values } = filter;
  const words = query.trim().toLocaleLowerCase();
  const found = words
    ? options.filter((option) => option.label.toLocaleLowerCase().includes(words) || t(option.label).toLocaleLowerCase().includes(words))
    : options;
  return (
    <>
      {filter.searched && options.length > 1 && (
        <Input className="h-7 shrink-0" aria-label={t("Search {name}", { name: t(name) })} placeholder={t("Find a value")} value={query} onChange={(event) => setQuery(event.target.value)} />
      )}
      <div className="tasks-board-filter-values">
        {found.map((option) => (
          <MenuCheck key={option.value} label={t(option.label)} icon={option.icon} checked={values.includes(option.value)}
            onChange={(on) => filter.set(multiSelectToggled(values, options, option.value, on))} />
        ))}
        {found.length === 0 && <p className="tasks-board-menu-note">{t(words ? "No matches" : "No values")}</p>}
      </div>
    </>
  );
};

export interface BoardFilterMenuProps {
  filters: readonly BoardFilter[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Offered while a filter is on. */
  onReset?: () => void;
}

/** Filter: the properties on the left, the values of the one chosen beside them. */
export const BoardFilterMenu = ({ filters, open, onOpenChange, onReset }: BoardFilterMenuProps): JSX.Element => {
  useLocale();
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" aria-keyshortcuts="F" disabled={filters.length === 0} data-testid="tasks-board-filter">
          <FunnelSimpleIcon weight={onReset ? "bold" : "regular"} aria-hidden="true" />{t("Filter")}
        </Button>
      </PopoverTrigger>
      <BoardMenuContent title={t("Filter")} className="w-100" onReset={onReset}>
        <Tabs orientation="vertical" className="tasks-board-filter gap-0" defaultValue={filters.find((filter) => filter.values.length > 0)?.key ?? filters[0]?.key}>
          <div className="tasks-board-filter-nav">
            <TabsList variant="nav" aria-label={t("Filter by")}>
              {filters.map(({ key, name, icon: Mark, values }) => (
                <TabsTrigger key={key} value={key}>
                  <Mark size={14} aria-hidden="true" /><span className="truncate">{t(name)}</span>
                  {values.length > 0 && <span className="tasks-board-filter-count">{values.length}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {filters.map((filter) => (
            <TabsContent key={filter.key} value={filter.key} tabIndex={-1} className="tasks-board-filter-pane"><FilterValues filter={filter} /></TabsContent>
          ))}
        </Tabs>
      </BoardMenuContent>
    </Popover>
  );
};

/** The filters in force under the header, a chip each whose × takes it off,
 *  and Reset for them all (the User, 2026-12-03); none, no row. */
export const ActiveBoardFilters = ({ filters, onReset }: { filters: readonly BoardFilter[]; onReset?: () => void }): JSX.Element | null => {
  useLocale();
  // One whose list is open stays while its last value is swapped for another there.
  const [openKey, setOpenKey] = useState<string>();
  const active = filters.filter((filter) => filter.values.length > 0 || filter.key === openKey);
  if (active.length === 0) return null;
  return (
    <div className="tasks-board-filters" data-testid="tasks-board-filters">
      {active.map(({ key, name, values, options, clearLabel, set }) => (
        <AppMultiSelect key={key} prefix={<span className="text-ui-text-3">{t(name)}:</span>} ariaLabel={t(name)} clearLabel={clearLabel ? t(clearLabel) : undefined} testId={`tasks-board-${key}`}
          values={values} options={options} onValuesChange={set} onOpenChange={(open) => setOpenKey((now) => open ? key : now === key ? undefined : now)} />
      ))}
      {onReset && <Button size="xs" variant="ghost" className="text-ui-text-2" onClick={onReset} data-testid="tasks-board-filters-reset">{t("Reset")}</Button>}
    </div>
  );
};
