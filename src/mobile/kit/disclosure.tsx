import { useId, type ReactNode } from "react";
import { FoldCaret } from "@/components/ui/fold";
import { usePresence } from "@/components/ui/use-presence";
import { cn } from "@/lib/utils";

interface DisclosureProps {
  label: ReactNode;
  open: boolean;
  onToggle: () => void;
  /** Rows of the timeline measure themselves: there it opens and closes at once. */
  still?: boolean;
  /** Of the button: its ink, its ground. */
  className?: string;
  children: ReactNode;
}

/** One line that opens what stands under it: a group, the steps of a turn, a record. The screen keeps which are open. */
export const Disclosure = ({ label, open, onToggle, still = false, className, children }: DisclosureProps): JSX.Element => {
  const id = useId();
  const { mounted, moved, ref } = usePresence<HTMLDivElement>(open);
  return (
    <>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
        className={cn("flex min-h-11 w-full items-center gap-2 text-start text-label text-ui-text-2 active:bg-ui-row-active", className)}>
        <span className="flex min-w-0 flex-1 items-center gap-2">{label}</span>
        <FoldCaret size={16} />
      </button>
      {(still ? open : mounted) && (
        <div ref={ref} id={id} data-state={open ? "open" : "closed"} className={cn(!still && moved && "phone-fold")} {...(open ? {} : { inert: "" })}>{children}</div>
      )}
    </>
  );
};
