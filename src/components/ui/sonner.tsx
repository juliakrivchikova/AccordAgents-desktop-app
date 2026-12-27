"use client"

import { useTheme } from "@/renderer/components/theme-provider"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CheckCircleIcon, InfoIcon, WarningIcon, XCircleIcon } from "@phosphor-icons/react";
import { Spinner } from "@/components/ui/spinner";

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme()

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        success: (
          <CheckCircleIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <WarningIcon className="size-4" />
        ),
        error: (
          <XCircleIcon className="size-4" />
        ),
        loading: (
          <Spinner size={16} />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--app-status-success-bg)",
          "--success-text": "var(--app-status-success-text)",
          "--success-border": "var(--app-status-success-border)",
          "--info-bg": "var(--app-status-info-bg)",
          "--info-text": "var(--app-status-info-text)",
          "--info-border": "var(--app-status-info-border)",
          "--warning-bg": "var(--app-status-warning-bg)",
          "--warning-text": "var(--app-status-warning-text)",
          "--warning-border": "var(--app-status-warning-border)",
          "--error-bg": "var(--app-status-danger-bg)",
          "--error-text": "var(--app-status-danger-text)",
          "--error-border": "var(--app-status-danger-border)",
          "--border-radius": "var(--radius)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--ui-fs-13)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
        style: {
          fontFamily: "var(--font-body)",
          fontSize: "var(--ui-fs-13)",
          transitionDuration: "var(--ui-duration-slow)",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
