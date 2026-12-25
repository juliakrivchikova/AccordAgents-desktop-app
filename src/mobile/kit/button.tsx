import { StopIcon, type Icon } from "@phosphor-icons/react";
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { Button as DesktopButton } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** `primary` fills with violet: the one action a surface exists for, never a way to somewhere. */
type ButtonVariant = "primary" | "outline" | "text" | "danger";

const LOOKS: Record<ButtonVariant, { variant: "default" | "outline" | "ghost"; className?: string }> = {
  primary: { variant: "default", className: "active:bg-ui-primary-hover disabled:bg-ui-muted" },
  outline: { variant: "outline", className: "border-ui-border-strong active:bg-ui-row-hover" },
  text: { variant: "ghost", className: "text-ui-text-2 active:bg-ui-row-hover" },
  danger: { variant: "outline", className: "border-ui-border-strong text-ui-danger active:bg-ui-row-hover" }
};

interface ButtonProps extends ComponentPropsWithoutRef<"button"> {
  variant?: ButtonVariant;
  /** Its operation runs: it takes no taps, keeps its width and its name. */
  busy?: boolean;
}

/** Every button of the phone: 44 high at least, its label wraps, an icon in it is 20. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ variant = "outline", busy = false, disabled, className, children, ...props }, ref) => (
  <DesktopButton
    ref={ref}
    type="button"
    size="touch"
    variant={LOOKS[variant].variant}
    className={cn("disabled:text-ui-text-2 disabled:opacity-100", busy && "relative", LOOKS[variant].className, className)}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
    {...props}
  >
    {busy ? (
      <>
        <span className="contents text-transparent">{children}</span>
        <Spinner className="absolute text-ui-text-2" />
      </>
    ) : children}
  </DesktopButton>
));
Button.displayName = "Button";

/** Stop looks the same wherever it stands. */
export const StopButton = ({ className, children = "Stop", ...props }: Omit<ButtonProps, "variant">): JSX.Element => (
  <Button variant="text" className={cn("shrink-0 gap-1 px-2 whitespace-nowrap text-ui-danger", className)} {...props}><StopIcon weight="fill" className="size-3.5" />{children}</Button>
);

interface IconButtonProps extends Omit<ButtonProps, "children" | "aria-label"> {
  icon: Icon;
  /** Says what it does: nothing else on it does. */
  label: string;
  weight?: "regular" | "fill";
}

/** 44 by 44 with an icon of 20, in the main ink. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(({ icon: Icon, label, weight, variant = "text", className, ...props }, ref) => (
  <Button ref={ref} variant={variant} aria-label={label} className={cn("size-11 shrink-0 p-0", variant === "text" && "text-ui-text", className)} {...props}>
    <Icon weight={weight} />
  </Button>
));
IconButton.displayName = "IconButton";
