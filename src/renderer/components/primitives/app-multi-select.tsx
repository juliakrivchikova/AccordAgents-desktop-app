import * as React from "react";
import { CaretDownIcon, XIcon } from "@phosphor-icons/react";

import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { selectTriggerVariants } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { t, useLocale } from "../../lib/i18n";
import type { AppSelectOption } from "./app-select";

/** What the closed control says of the values chosen: "All" for none, their
 *  names for one or two, how many for more. */
export function multiSelectLabel(values: readonly string[], options: readonly AppSelectOption[], allLabel = "All"): string {
  if (values.length === 0) return t(allLabel);
  const names = values.map((value) => t(options.find((option) => option.value === value)?.label ?? value));
  return names.length <= 2 ? names.join(", ") : t(`${names.length} selected`);
}

/** The values chosen once one is checked or unchecked: in the options'
 *  order, whatever order they were picked in; a value chosen but not
 *  offered (one the list no longer has) stays. */
export function multiSelectToggled(values: readonly string[], options: readonly AppSelectOption[], value: string, on: boolean): string[] {
  const chosen = new Set(values);
  const offered = options.filter((option) => option.value === value ? on : chosen.has(option.value)).map((option) => option.value);
  return [...offered, ...values.filter((kept) => kept !== value && !options.some((option) => option.value === kept))];
}

/** A choice of several values at once (AppSelect takes one): the ghost
 *  select's control, a list with a check on each value chosen that stays
 *  open while values are picked, and "All" on top for none, which is every
 *  value. With values chosen the control is a chip whose × takes them all
 *  off (the board's chat chip, mockup v5 04). */
export function AppMultiSelect(props: {
  values: readonly string[];
  options: AppSelectOption[];
  /** Text before the value inside the control ("Type:"). */
  prefix?: React.ReactNode;
  /** What no value chosen means; "All" unless said. */
  allLabel?: string;
  ariaLabel: string;
  /** The chip's ×; "Clear <ariaLabel>" unless said. */
  clearLabel?: string;
  disabled?: boolean;
  testId?: string;
  onValuesChange: (values: string[]) => void;
  onOpenChange?: (open: boolean) => void;
  /** Asked before the list opens and takes the focus. */
  mayOpen?: () => boolean;
}): JSX.Element {
  useLocale();
  const [open, setOpen] = React.useState(false);
  const changeOpen = (next: boolean): void => {
    if (next && props.mayOpen?.() === false) return;
    setOpen(next);
    props.onOpenChange?.(next);
  };
  const chosen = new Set(props.values);
  const active = props.values.length > 0;
  const toggle = (value: string, on: boolean): void => props.onValuesChange(multiSelectToggled(props.values, props.options, value, on));
  // Keeps the list open while values are picked.
  const stayOpen = (event: Event): void => event.preventDefault();
  return (
    // One wrapper in both states, so picking the first value keeps the list open.
    <span className={cn("inline-flex min-w-0 max-w-80 items-center", active && "h-[26px] rounded-full bg-ui-muted pr-1")} data-active={active ? "true" : undefined}>
      <DropdownMenu open={open} onOpenChange={changeOpen}>
        <DropdownMenuTrigger
          disabled={props.disabled}
          className={cn(selectTriggerVariants({ variant: "ghost" }), active && "h-[26px] rounded-full pl-2.5 pr-1 text-ui-12 text-ui-text enabled:hover:bg-transparent data-[state=open]:bg-transparent")}
          aria-label={t(props.ariaLabel)}
          data-testid={props.testId}
        >
          {props.prefix && <span className={cn("shrink-0", !active && "text-ui-text-3")}>{typeof props.prefix === "string" ? t(props.prefix) : props.prefix}</span>}
          <span className="min-w-0 truncate">{multiSelectLabel(props.values, props.options, props.allLabel)}</span>
          {!active && <CaretDownIcon className="pointer-events-none size-3 text-ui-text-3" aria-hidden="true" />}
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem checked={!active} onSelect={stayOpen} onCheckedChange={() => { if (active) props.onValuesChange([]); }}>
            <span className="min-w-0 truncate">{t(props.allLabel ?? "All")}</span>
          </DropdownMenuCheckboxItem>
          {props.options.length > 0 && <DropdownMenuSeparator />}
          {props.options.map((option) => (
            <DropdownMenuCheckboxItem key={option.value} checked={chosen.has(option.value)} disabled={option.disabled} textValue={t(option.label)}
              onSelect={stayOpen} onCheckedChange={(on) => toggle(option.value, on === true)}>
              {option.icon && <span aria-hidden="true" className="inline-flex shrink-0 text-ui-text-3">{option.icon}</span>}
              <span className="min-w-0 truncate">{t(option.label)}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {active && (
        <button type="button" aria-label={t(props.clearLabel ?? `Clear ${t(props.ariaLabel)}`)} onClick={() => props.onValuesChange([])}
          className="grid size-[18px] shrink-0 place-items-center rounded-full text-ui-text-3 transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover hover:text-ui-text focus-visible:ring-2 focus-visible:ring-ui-focus-ring focus-visible:outline-none"
          data-testid={props.testId ? `${props.testId}-clear` : undefined}>
          <XIcon size={12} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
