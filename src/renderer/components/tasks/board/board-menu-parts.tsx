import { useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PopoverContent } from "@/components/ui/popover";
import { t, useLocale } from "@/renderer/lib/i18n";

export interface MenuCheckProps {
  label: string;
  icon?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** One thing a menu of the board turns on or off. */
export const MenuCheck = ({ label, icon, checked, onChange }: MenuCheckProps): JSX.Element => {
  useLocale();
  return (
    <label className="tasks-board-check">
      <Checkbox tone="neutral" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {icon}
      <span>{t(label)}</span>
    </label>
  );
};

export interface BoardMenuContentProps {
  title: string;
  className: string;
  /** Offered while there is something to put back. */
  onReset?: () => void;
  children: ReactNode;
}

// Radix gives the focus back to the button a moment after closing: a shortcut pressed meanwhile may have moved it.
const keepNewFocus = (event: Event): void => {
  if (document.activeElement && document.activeElement !== document.body) event.preventDefault();
};

/** A menu under the board's header (Filter, View): its title with Reset, then
 *  its parts, the focus on the first of them: Enter pressed too soon must not
 *  take everything off. As tall as the window lets it be. */
export const BoardMenuContent = ({ title, className, onReset, children }: BoardMenuContentProps): JSX.Element => {
  useLocale();
  const parts = useRef<HTMLDivElement>(null);
  const localizedTitle = t(title);
  const focusParts = (event: Event): void => {
    const first = parts.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ?? parts.current?.querySelector("button");
    if (!first) return;
    event.preventDefault();
    first.focus();
  };
  return (
    <PopoverContent align="start" className={`max-h-(--radix-popover-content-available-height) gap-0 p-0 ${className}`} aria-label={localizedTitle}
      onOpenAutoFocus={focusParts} onCloseAutoFocus={keepNewFocus}>
      <div className="tasks-board-menu-title">
        <h2>{localizedTitle}</h2>
        {onReset && <Button variant="ghost" size="xs" className="-mr-2 text-ui-text-2" onClick={onReset}>{t("Reset")}</Button>}
      </div>
      <div ref={parts} className="tasks-board-menu-parts">{children}</div>
    </PopoverContent>
  );
};
