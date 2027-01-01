import type { KeyboardEvent, RefObject } from "react";
import { CaretDownIcon, CaretUpIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";

import { Input } from "@/components/ui/input";
import { t, useLocale } from "../../lib/i18n";
import { IconButton } from "../primitives";
import { usePaperSearch } from "./use-paper-search";

/** Words looked for in the open paper, over its text (⌘F; the User, 2027-01-01). */
export const PaperSearch = ({ panel }: { panel: RefObject<HTMLElement> }): JSX.Element | null => {
  useLocale();
  const { isOpen, query, setQuery, found: { count, at }, step, close, bar, field } = usePaperSearch(panel);
  if (!isOpen) return null;
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    const isInField = event.target === field.current;
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && isInField) step(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div ref={bar} role="search" data-testid="paper-search" onKeyDown={onKeyDown}
      className="flex flex-none items-center gap-0.5 border-b border-ui-border-subtle py-1.5 pr-3 pl-4">
      <div className="relative mr-1.5 min-w-0 flex-1">
        <MagnifyingGlassIcon size={14} aria-hidden className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-ui-text-3" />
        <Input
          ref={field}
          data-kept=""
          className="pr-20 pl-7"
          value={query}
          spellCheck={false}
          placeholder={t("Find in paper")}
          aria-label={t("Find in paper")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span role="status" className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ui-12 tabular-nums text-ui-text-3">
          {query.trim() && (count ? t("{position} of {count}", { position: at + 1, count }) : t("No matches"))}
        </span>
      </div>
      <IconButton size="xs" icon={CaretUpIcon} label={t("Previous match")} tooltip={t("Previous match")} disabled={!count} onClick={() => step(-1)} />
      <IconButton size="xs" icon={CaretDownIcon} label={t("Next match")} tooltip={t("Next match")} disabled={!count} onClick={() => step(1)} />
      <IconButton size="xs" icon={XIcon} label={t("Close search")} tooltip={t("Close search")} onClick={close} />
    </div>
  );
};
