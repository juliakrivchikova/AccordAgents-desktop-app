import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";

import { Input } from "@/components/ui/input";
import type { ProjectTreeFilterResult } from "../../../shared/types";
import { t, useLocale } from "@/renderer/lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { IconButton } from "../primitives";

/** Keystrokes are taken together for this long before the project is searched. */
const FILTER_DEBOUNCE_MS = 60;

export interface ProjectFilter {
  query: string;
  setQuery: (query: string) => void;
  /** The last answer, kept on screen while the next one comes. */
  result?: ProjectTreeFilterResult;
  searching: boolean;
  error?: string;
}

/** The filter over the whole project (the @ search's file list, matched off the main thread in main). */
export function useProjectFilter(conversationId: string, open: boolean): ProjectFilter {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<ProjectTreeFilterResult>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  const trimmed = open ? query.trim() : "";
  // The file list is read again once per opening of the filter: a file made in a closed folder sends no event.
  const fresh = useRef(true);
  useEffect(() => {
    if (!open) fresh.current = true;
  }, [open]);

  useEffect(() => {
    if (!trimmed) {
      setResult(undefined);
      setSearching(false);
      setError(undefined);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      const first = fresh.current;
      fresh.current = false;
      void window.consensus.filterProjectTree({ conversationId, query: trimmed, ...(first ? { fresh: true } : {}) }).then((next) => {
        if (cancelled) return;
        setResult(next);
        setError(undefined);
        setSearching(false);
      }, (cause: unknown) => {
        if (cancelled) return;
        setError((cause instanceof Error && cleanIpcError(cause)) || t("Could not search the project."));
        setSearching(false);
      });
    }, FILTER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [conversationId, trimmed]);

  return { query, setQuery, result: trimmed ? result : undefined, searching, error };
}

/** "23 files", "500 of 1,203 files". */
export function filterCountLabel(result: ProjectTreeFilterResult): string {
  const total = result.total.toLocaleString("en-US");
  if (result.matches.length < result.total) {
    const shown = result.matches.length.toLocaleString("en-US");
    return result.total === 1
      ? t("{shown} of {total} file", { shown, total })
      : t("{shown} of {total} files", { shown, total });
  }
  return result.total === 1 ? t("{total} file", { total }) : t("{total} files", { total });
}

export const ProjectFilterBar = (props: {
  filter: ProjectFilter;
  /** Escape in the box: the filter closes and the keyboard goes back to the tree. */
  onClose: () => void;
  /** Arrow down from the box: the results take the keyboard. */
  onFocusResults: () => void;
}): JSX.Element => {
  useLocale();
  const { filter } = props;
  const box = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    } else if (event.key === "ArrowDown" || event.key === "Enter") {
      event.preventDefault();
      props.onFocusResults();
    }
  };
  return (
    <div className="pt-filter">
      <div ref={box} className="pt-filter-box">
        <MagnifyingGlassIcon size={14} className="pt-filter-icon" aria-hidden />
        <Input
          autoFocus
          data-kept=""
          value={filter.query}
          onChange={(event) => filter.setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("Filter files")}
          aria-label={t("Filter project files")}
          spellCheck={false}
          className="pr-8 pl-7"
          data-testid="project-tree-filter"
        />
        {filter.query && <IconButton size="xs" icon={XIcon} label={t("Clear filter")} onClick={() => { filter.setQuery(""); box.current?.querySelector("input")?.focus(); }} className="pt-filter-clear" />}
      </div>
      {filter.result && <span className="pt-filter-count" role="status">{filterCountLabel(filter.result)}</span>}
    </div>
  );
};
