import * as React from "react";
import type { IconWeight } from "@phosphor-icons/react";

import { usePopupsDeferred } from "@/components/ui/deferred-popups";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t, useLocale } from "../../lib/i18n";

// "xs" is the compact size for rows and toolbars (24px); "sm" and "md" are the
// header and panel size (28px). Both names stay so existing call sites keep
// their meaning of "small" versus "regular".
export type IconButtonSize = "xs" | "sm" | "md";
export type IconButtonTone = "default" | "danger" | "primary";

export type IconButtonIcon = React.ComponentType<{
  className?: string;
  weight?: IconWeight;
  "aria-hidden"?: boolean | "true" | "false";
}>;

export interface IconButtonProps
  extends Omit<React.ComponentProps<"button">, "children"> {
  label: string;
  icon: IconButtonIcon;
  iconClassName?: string;
  // Fill for glyphs that read as solid, such as Stop.
  iconWeight?: IconWeight;
  size?: IconButtonSize;
  // Danger turns the icon red on hover; the shape never changes. Primary is
  // the one action a place offers (the sidebar's Update): a filled circle in
  // the primary color.
  tone?: IconButtonTone;
  // Floating buttons sit on top of content (a document, the timeline) and keep
  // a surface so they stay readable; everything else is a bare icon.
  floating?: boolean;
  tooltip?: React.ReactNode;
  tooltipSide?: "top" | "bottom";
  pressed?: boolean;
}

// The one icon-only button of the app: no border and no tinted background at
// rest, a grey surface on hover and while pressed or open.
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon: Icon,
    iconClassName,
    iconWeight = "regular",
    size = "sm",
    tone = "default",
    floating = false,
    tooltip,
    tooltipSide = "bottom",
    pressed,
    className,
    type = "button",
    ...rest
  },
  ref
) {
  useLocale();
  const tooltipDeferred = usePopupsDeferred();
  const localizedLabel = t(label);
  const localizedTooltip = typeof tooltip === "string" ? t(tooltip) : tooltip;
  const button = (
    <button
      ref={ref}
      type={type}
      data-slot="icon-button"
      data-size={size === "xs" ? "xs" : "md"}
      data-tone={tone === "default" ? undefined : tone}
      data-floating={floating ? "true" : undefined}
      aria-label={localizedLabel}
      aria-pressed={pressed}
      className={cn("aa-icon-button", className)}
      {...rest}
    >
      <Icon className={iconClassName} weight={iconWeight} aria-hidden />
    </button>
  );

  // Hints come only from the app's own delayed tooltip, never a system title.
  // In a row nobody has pointed at or focused yet it waits (DeferredPopups).
  if (!localizedTooltip || tooltipDeferred) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={tooltipSide}>{localizedTooltip}</TooltipContent>
    </Tooltip>
  );
});
