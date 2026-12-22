import * as React from "react"
import { CaretRightIcon, type IconProps } from "@phosphor-icons/react"

import { cn } from "@/lib/utils"
import { usePresence } from "./use-presence"

export interface FoldProps extends Omit<React.ComponentProps<"div">, "children"> {
  open: boolean
  /** A function where making the content is work a closed fold should not do. */
  children?: React.ReactNode | (() => React.ReactNode)
  /** "height": what stands below moves with it; for short content outside the
   *  timeline. "fade": the room is made at once and the content fades in,
   *  closing is immediate; for rows of the timeline, which measures them. */
  motion?: "height" | "fade"
}

/**
 * What a heading folds and unfolds. It moves only when `open` changes while
 * it is on screen: a fold that is open when its screen opens, or whose row
 * scrolls back into the timeline, stands at once.
 */
function Fold({ open, motion = "height", className, children, ...props }: FoldProps) {
  const { mounted, moved, ref } = usePresence<HTMLDivElement>(open)
  if (!(motion === "fade" ? open : mounted)) return null
  const content = typeof children === "function" ? children() : children
  if (motion === "fade") {
    return <div className={cn(className, moved && "ui-motion-unfold")} {...props}>{content}</div>
  }
  return (
    <div
      ref={ref}
      data-slot="fold"
      data-state={open ? "open" : "closed"}
      className={cn("ui-fold", moved && "is-moving")}
      // Leaving, it takes neither clicks nor focus: a Tab right after closing goes past it.
      {...(open ? {} : { inert: "" })}
    >
      <div className={className} {...props}>{content}</div>
    </div>
  )
}

/** The caret of a control that folds: a direct child of the element that
 *  carries `aria-expanded`, it turns down when that is open. */
function FoldCaret({ className, size = 14, ...props }: IconProps) {
  return <CaretRightIcon aria-hidden size={size} className={cn("ui-fold-caret", className)} {...props} />
}

export { Fold, FoldCaret }
