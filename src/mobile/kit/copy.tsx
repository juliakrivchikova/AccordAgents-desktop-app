import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Button, IconButton } from "./button";
import { useToast } from "./toast";

const DONE_MS = 1500;

interface CopyButtonProps {
  text: string;
  /** Beside the icon; without it the button is the icon alone. */
  label?: string;
  className?: string;
}

/** Copies a text, and shows a check for a moment. */
export const CopyButton = ({ text, label, className }: CopyButtonProps): JSX.Element => {
  const say = useToast();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  const copy = (): void => {
    navigator.clipboard.writeText(text).then(() => setDone(true), () => say("Select the text to copy it."));
  };
  const Mark = done ? CheckIcon : CopyIcon;
  const name = done ? "Copied" : "Copy";
  return label
    ? <Button variant="text" aria-label={name} className={cn("text-ui-text-2", className)} onClick={copy}><Mark />{label}</Button>
    : <IconButton icon={Mark} label={name} className={cn("text-ui-text-2", className)} onClick={copy} />;
};
