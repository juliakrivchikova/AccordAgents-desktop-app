import type * as React from "react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { useLocale } from "../../lib/i18n";

export interface AppSelectOption {
  value: string;
  label: string;
  /** Shown before the label, in the list and in the closed select. */
  icon?: React.ReactNode;
  disabled?: boolean;
  /** A second line under the label, in the list only: why a disabled option
   *  cannot be picked now. */
  hint?: string;
  /** A quiet second line under the label, in the list only: what the option means. */
  description?: string;
  /** Stands after the label, in the list only: what sets the option apart. */
  mark?: React.ReactNode;
}

/** Radix takes no empty value for an item: an option whose value is "" (a
 *  "Default" or "Do not check") travels under this one inside the select. */
const EMPTY_VALUE = "__app-select-empty__";

export function AppSelect(props: {
  value: string;
  options: AppSelectOption[];
  placeholder: string;
  disabled?: boolean;
  /** "sm" is the 28px control of a settings row. */
  size?: "sm" | "default";
  /** "ghost" sits in a line of text (a member's inline settings). */
  variant?: "default" | "ghost";
  /** Text before the value inside the control ("Run on:"). */
  prefix?: React.ReactNode;
  /** Shown instead of the chosen option's label. */
  valueLabel?: React.ReactNode;
  /** For a <label htmlFor> outside the control. */
  id?: string;
  className?: string;
  ariaLabel?: string;
  testId?: string;
  onValueChange: (value: string) => void;
}): JSX.Element {
  useLocale();
  const hasEmptyOption = props.options.some((option) => option.value === "");
  const selectedValue = props.value === "" && hasEmptyOption ? EMPTY_VALUE : props.value || undefined;
  // The closed control names the option; its description stays in the list.
  const chosen = props.options.find((option) => option.value === props.value);
  const valueLabel = props.valueLabel ?? (chosen?.description ? chosen.label : undefined);
  const placeholder = props.placeholder;
  const ariaLabel = props.ariaLabel ?? props.placeholder;
  const prefix = typeof props.prefix === "string" ? props.prefix : props.prefix;
  return (
    <Select
      value={selectedValue}
      disabled={props.disabled}
      onValueChange={(value) => props.onValueChange(value === EMPTY_VALUE ? "" : value)}
    >
      {/* app-select-trigger carries the boxed field's legacy sizes (a 28px minimum,
          a 206px minimum in settings rows): never on the inline ghost variant. */}
      <SelectTrigger id={props.id} size={props.size} variant={props.variant} className={`${props.variant === "ghost" ? "" : "app-select-trigger "}${props.className ?? ""}`} aria-label={ariaLabel} data-testid={props.testId}>
        {prefix && <span className="shrink-0 text-ui-text-3">{prefix}</span>}
        {/* A long value (a machine, a model id) ends in an ellipsis, not past the caret. */}
        <SelectValue placeholder={placeholder}>{valueLabel === undefined ? undefined : <span className="min-w-0 truncate">{valueLabel}</span>}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {props.options.map((option) => {
            const optionLabel = option.label;
            const optionDescription = option.description ? option.description : undefined;
            const optionHint = option.hint ? option.hint : undefined;
            return (
              <SelectItem value={option.value || EMPTY_VALUE} textValue={optionLabel} disabled={props.disabled || option.disabled} key={option.value || EMPTY_VALUE}
                // Its hint is read at full strength; only the label is dimmed.
                className={optionHint ? "data-disabled:opacity-100" : undefined}>
                {/* Typing a name finds the option, and it is read out once. */}
                {option.icon && <span aria-hidden="true" className="inline-flex shrink-0 text-ui-text-3">{option.icon}</span>}
                {optionHint || optionDescription || option.mark ? (
                  <span className="grid min-w-0 gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={`truncate${props.disabled || option.disabled ? " text-ui-text-3" : ""}`}>{optionLabel}</span>
                      {option.mark}
                    </span>
                    {optionDescription && <span className="max-w-64 text-ui-12 whitespace-normal text-ui-text-3">{optionDescription}</span>}
                    {optionHint && <span className="text-ui-12 text-ui-warning">{optionHint}</span>}
                  </span>
                ) : <span className="min-w-0 truncate">{optionLabel}</span>}
              </SelectItem>
            );
          })}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
