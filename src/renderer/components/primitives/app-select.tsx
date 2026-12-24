import type * as React from "react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";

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
  const hasEmptyOption = props.options.some((option) => option.value === "");
  const selectedValue = props.value === "" && hasEmptyOption ? EMPTY_VALUE : props.value || undefined;
  // The closed control names the option; its description stays in the list.
  const chosen = props.options.find((option) => option.value === props.value);
  const valueLabel = props.valueLabel ?? (chosen?.description ? chosen.label : undefined);
  return (
    <Select
      value={selectedValue}
      disabled={props.disabled}
      onValueChange={(value) => props.onValueChange(value === EMPTY_VALUE ? "" : value)}
    >
      {/* app-select-trigger carries the boxed field's legacy sizes (a 28px minimum,
          a 206px minimum in settings rows): never on the inline ghost variant. */}
      <SelectTrigger id={props.id} size={props.size} variant={props.variant} className={`${props.variant === "ghost" ? "" : "app-select-trigger "}${props.className ?? ""}`} aria-label={props.ariaLabel ?? props.placeholder} data-testid={props.testId}>
        {props.prefix && <span className="shrink-0 text-ui-text-3">{props.prefix}</span>}
        {/* A long value (a machine, a model id) ends in an ellipsis, not past the caret. */}
        <SelectValue placeholder={props.placeholder}>{valueLabel === undefined ? undefined : <span className="min-w-0 truncate">{valueLabel}</span>}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {props.options.map((option) => (
            <SelectItem value={option.value || EMPTY_VALUE} textValue={option.label} disabled={props.disabled || option.disabled} key={option.value || EMPTY_VALUE}
              // Its hint is read at full strength; only the label is dimmed.
              className={option.hint ? "data-disabled:opacity-100" : undefined}>
              {/* Typing a name finds the option, and it is read out once. */}
              {option.icon && <span aria-hidden="true" className="inline-flex shrink-0 text-ui-text-3">{option.icon}</span>}
              {option.hint || option.description ? (
                <span className="grid min-w-0 gap-0.5">
                  <span className={`truncate${props.disabled || option.disabled ? " text-ui-text-3" : ""}`}>{option.label}</span>
                  {option.description && <span className="max-w-64 text-ui-12 whitespace-normal text-ui-text-3">{option.description}</span>}
                  {option.hint && <span className="text-ui-12 text-ui-warning">{option.hint}</span>}
                </span>
              ) : <span className="min-w-0 truncate">{option.label}</span>}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
