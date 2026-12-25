import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Button, IconButton } from "./button";
import { useToast } from "./toast";

const DONE_MS = 1500;

interface CopyButtonProps {
  text: string;
  /** Shown beside the icon; without it the button is the icon alone. */
  label?: string;
  className?: string;
}

export const CopyButton = ({ text, label, className }: CopyButtonProps): JSX.Element => {
  const say = useToast();
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(0), DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  const copy = (): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setDone((times) => times + 1);
        say("Copied");
      },
      () => say("Select the text to copy it.")
    );
  };
  const icon = done ? CheckIcon : CopyIcon;
  if (!label) return <IconButton icon={icon} label="Copy" className={className} onClick={copy} />;
  const Mark = icon;
  return <Button variant="text" className={className} onClick={copy}><Mark />{label}</Button>;
};
