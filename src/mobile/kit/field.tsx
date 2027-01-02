import { forwardRef, useEffect, useId, useRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { showTypedField } from "./typing";

const TYPED = "block w-full bg-transparent text-body caret-ui-link placeholder:text-quiet disabled:text-ui-text-2";
const BOX = "rounded-ui-8 border border-ui-border-strong bg-ui-bg";
const FRAME = `min-h-11 ${BOX} px-3 py-2.25 aria-invalid:border-ui-danger`;

interface GrowingTextProps extends ComponentPropsWithoutRef<"textarea"> {
  value: string;
}

/**
 * Lines of text that grow as she types, and scroll from the `max-h-*` of
 * `className`. It has no frame: the composer has one of its own, Field below
 * draws the usual. The unseen copy behind it gives the height, because Safari
 * knows `field-sizing` only from 26.2.
 */
export const GrowingText = forwardRef<HTMLTextAreaElement, GrowingTextProps>(({ value, className, ...rest }, ref) => (
  <div className="relative">
    <div aria-hidden className={cn(TYPED, className, "invisible overflow-hidden whitespace-pre-wrap")}>
      {/* iOS keeps 3 more at each side of a field's own text. */}
      <span className="block supports-[-webkit-touch-callout:none]:px-0.75">{`${value || (rest.placeholder ?? "")}\n`}</span>
    </div>
    <textarea ref={ref} dir="auto" rows={1} value={value} className={cn(TYPED, className, "absolute inset-0 h-full resize-none")} {...rest} />
  </div>
));
GrowingText.displayName = "GrowingText";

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
  /** Of `lines`: what is attached over the words, and the button that attaches, before them. */
  attach?: { tray: ReactNode; button: ReactNode };
}

const INPUTS = {
  line: { type: "text" },
  search: { type: "search", enterKeyHint: "search" },
  secret: { type: "password", autoComplete: "off" },
  link: { type: "url", autoCapitalize: "none", autoCorrect: "off", spellCheck: false, dir: "ltr" }
} as const;

/** Text she types, with its label above it and what is wrong with it below. */
export const Field = forwardRef<HTMLInputElement | HTMLTextAreaElement, FieldProps>(
  ({ label, hideLabel = false, value, onChange, kind = "line", help, error, onEnter, attach, ...rest }, ref) => {
    const id = useId();
    const block = useRef<HTMLDivElement>(null);
    const below = error ?? help;
    const isWrong = Boolean(error);
    // It has grown, or something is said below it.
    useEffect(() => {
      if (block.current!.contains(document.activeElement)) showTypedField();
    }, [value, isWrong]);
    const shared = {
      id,
      value,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
      onFocus: showTypedField,
      "aria-invalid": isWrong || undefined,
      "aria-describedby": below ? `${id}-below` : undefined,
      ...rest
    };
    return (
      <div ref={block} data-field className="scroll-my-2">
        <label htmlFor={id} className={hideLabel ? "sr-only" : "mb-1 block text-label"}>{label}</label>
        {attach ? (
          <div className={cn(BOX, "p-1 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-ui-primary", isWrong && "border-ui-danger")}>
            {attach.tray}
            <div className="flex items-end">
              {attach.button}
              <div className="min-w-0 flex-1"><GrowingText ref={ref as React.Ref<HTMLTextAreaElement>} className="max-h-40 px-1 py-2.5 outline-none!" {...shared} /></div>
            </div>
          </div>
        ) : kind === "lines"
          ? <GrowingText ref={ref as React.Ref<HTMLTextAreaElement>} className={cn(FRAME, "max-h-40")} {...shared} />
          : <input ref={ref as React.Ref<HTMLInputElement>} dir="auto" className={cn(TYPED, FRAME)} {...shared} {...INPUTS[kind]}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) onEnter?.(); }} />}
        {below && <p id={`${id}-below`} role={isWrong ? "alert" : undefined} className={cn("mt-1 text-note", isWrong ? "text-ui-danger" : "text-ui-text-2")}>{below}</p>}
      </div>
    );
  }
);
Field.displayName = "Field";
