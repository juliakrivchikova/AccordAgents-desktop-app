import { forwardRef, useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const FIELD = "block min-h-11 w-full scroll-my-10 rounded-ui-8 border border-ui-border-strong bg-ui-bg px-3 py-2.25 text-body caret-ui-link placeholder:text-quiet disabled:text-ui-text-2 aria-invalid:border-ui-danger";

interface FieldProps {
  /** Always there; `hideLabel` leaves it to screen readers where the place says it. */
  label: string;
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** `secret` shows no letters. `lines` grows with its text to 160 high and scrolls from there. */
  kind?: "line" | "lines" | "search" | "secret" | "link";
  placeholder?: string;
  help?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  /** Only straight from a tap: iOS shows no keyboard for it otherwise. */
  autoFocus?: boolean;
  /** The return key of the keyboard, for all but `lines`. */
  onEnter?: () => void;
}

const INPUTS = {
  line: { type: "text" },
  search: { type: "search", enterKeyHint: "search" },
  secret: { type: "password", autoComplete: "off" },
  link: { type: "url", autoCapitalize: "none", autoCorrect: "off", spellCheck: false, dir: "ltr" }
} as const;

/** Text she types, with its label above it and what is wrong with it below. */
export const Field = forwardRef<HTMLInputElement | HTMLTextAreaElement, FieldProps>(
  ({ label, hideLabel = false, value, onChange, kind = "line", help, error, onEnter, ...rest }, ref) => {
    const id = useId();
    const below = error ?? help;
    const shared = {
      id,
      dir: "auto",
      value,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
      "aria-invalid": error ? true : undefined,
      "aria-describedby": below ? `${id}-below` : undefined,
      ...rest
    };
    return (
      <div>
        <label htmlFor={id} className={hideLabel ? "sr-only" : "mb-1 block text-label"}>{label}</label>
        {kind === "lines"
          ? <textarea ref={ref as React.Ref<HTMLTextAreaElement>} rows={1} className={cn(FIELD, "max-h-40 field-sizing-content resize-none")} {...shared} />
          : <input ref={ref as React.Ref<HTMLInputElement>} className={FIELD} {...shared} {...INPUTS[kind]}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) onEnter?.(); }} />}
        {below && <p id={`${id}-below`} role={error ? "alert" : undefined} className={cn("mt-1 text-note", error ? "text-ui-danger" : "text-ui-text-2")}>{below}</p>}
      </div>
    );
  }
);
Field.displayName = "Field";
