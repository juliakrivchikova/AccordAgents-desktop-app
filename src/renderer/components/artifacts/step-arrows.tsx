import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";

import { IconButton, type IconButtonSize } from "../primitives/icon-button";

interface StepArrowsProps {
  previous: string;
  next: string;
  size?: IconButtonSize;
  hasPrevious: boolean;
  hasNext: boolean;
  onStep: (isBack: boolean) => void;
}

/**
 * The way through the decisions or the changes of a paper, the same wherever
 * it stands: up and down, and dim where there is nothing further (the User,
 * 2027-01-01). A dim one keeps the focus of who came to the end by the keys.
 */
export const StepArrows = ({ previous, next, size, hasPrevious, hasNext, onStep }: StepArrowsProps): JSX.Element => (
  <>
    <IconButton size={size} icon={ArrowUpIcon} label={previous} tooltip={previous} aria-disabled={!hasPrevious} onClick={() => onStep(true)} />
    <IconButton size={size} icon={ArrowDownIcon} label={next} tooltip={next} aria-disabled={!hasNext} onClick={() => onStep(false)} />
  </>
);
