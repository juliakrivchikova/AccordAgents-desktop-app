import { forwardRef, type ComponentPropsWithoutRef } from "react";
import type { DraftPlace } from "../data/drafts";
import { Field } from "../kit/field";
import { Tray } from "./tray";
import { useAttach } from "./use-attach";

interface AnswerFieldProps extends Omit<ComponentPropsWithoutRef<typeof Field>, "kind" | "attach"> {
  /** Whose draft holds its files. */
  place: DraftPlace;
  /** Of a card that asks several questions, the one it answers. */
  question?: string;
  /** Nothing more is attached: what is here goes nowhere. */
  isLeft?: boolean;
}

/** Where she writes to an agent outside a message: her words, with files as a message has them. */
export const AnswerField = forwardRef<HTMLTextAreaElement, AnswerFieldProps>(({ place, question, isLeft = false, disabled, ...field }, ref) => {
  const { button, ...tray } = useAttach(place, { question, disabled: disabled || isLeft });
  return <Field ref={ref} kind="lines" disabled={disabled} {...field} attach={{ button, tray: <Tray {...tray} /> }} />;
});
AnswerField.displayName = "AnswerField";
