import type { Icon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface PaperActButtonProps {
  icon: Icon;
  name: string;
  disabled?: boolean;
  /** Why it cannot be pressed yet, a line for each reason. */
  problems?: readonly string[];
  testId: string;
  size?: "sm" | "xs";
  onPress: () => void;
}

/** Publish, and Sign in the same place, beside what is only said or read. */
export const PaperActButton = ({ icon: Mark, name, disabled, problems = [], testId, size = "sm", onPress }: PaperActButtonProps): JSX.Element => {
  const isHeld = problems.length > 0;
  const button = (
    <Button type="button" variant="ghost" size={size} disabled={disabled} data-testid={testId}
      // Held, it still says why on hover and focus, which a disabled button cannot.
      aria-disabled={isHeld || undefined}
      className="paper-act border-0 bg-ui-elevated text-ui-text-2 shadow-ui-sm aria-disabled:cursor-default aria-disabled:text-ui-text-3 aria-disabled:hover:bg-ui-elevated aria-disabled:active:scale-100"
      onClick={() => { if (!isHeld) onPress(); }}>
      <Mark size={16} aria-hidden /> {name}
    </Button>
  );
  if (!isHeld) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom" className="flex-col items-start gap-0.5">{problems.map((problem) => <span key={problem}>{problem}</span>)}</TooltipContent>
    </Tooltip>
  );
};
