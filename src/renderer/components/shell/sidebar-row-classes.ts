import { cn } from "@/lib/utils";

/** A 28px sidebar row (the one row shape of the sidebar). */
export const ROW = cn(
  "flex h-7 items-center gap-2 rounded-ui-8 px-2 text-left text-ui-13",
  "transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-focus-ring"
);
export const CARET = "size-3.5 shrink-0 transition-transform duration-180 ease-ui-out";
