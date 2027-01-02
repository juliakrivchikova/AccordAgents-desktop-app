import { forwardRef, useImperativeHandle, useRef, type ComponentProps } from "react";

import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useFieldDictation } from "./speaking-field";
import { DictationButton, DictationNoticeText, useHasMicrophone, type UseComposerDictationOptions } from "./speech-to-text-button";

interface DictatedFieldProps extends Omit<ComponentProps<"textarea">, "value" | "onChange"> {
  value: string;
  onValueChange: (value: string) => void;
  /** What its words belong to (speaking-field.ts): its card, its paper. */
  names: readonly string[];
  /** Dictated words are in it. */
  onSpoken?: () => void;
  /** They came once it was gone (UseComposerDictationOptions). */
  onLate?: UseComposerDictationOptions["onLate"];
}

/** A field of a card with the composer's microphone in its corner. */
export const DictatedField = forwardRef<HTMLTextAreaElement, DictatedFieldProps>(function DictatedField({ value, onValueChange, names, onSpoken, onLate, className, ...rest }, ref) {
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => field.current!);
  const dictation = useFieldDictation({ names, field, value, onChange: onValueChange, onSpoken, onLate });
  const hasMicrophone = useHasMicrophone(dictation);
  return (
    <div className="dictated-field" data-in-use={dictation.phase !== "idle" || undefined}>
      <Textarea ref={field} value={value} className={cn(className, hasMicrophone && "pb-9")} onChange={(event) => onValueChange(event.target.value)} {...rest} />
      {hasMicrophone && <span className="dictated-field-microphone"><DictationButton dictation={dictation} disabled={rest.disabled || rest.readOnly} /></span>}
      <DictationNoticeText dictation={dictation} className="is-line" />
    </div>
  );
});
