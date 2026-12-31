import { HardDrivesIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { useArrivalClass, useSettled } from "@/components/ui/use-arrival";
import { cn } from "@/lib/utils";
import type { MachineInactivityQuestion } from "../../shared/machineLink";
import { MachineRemoveDialog } from "../components/settings/machine-remove-dialog";
import { useMachineInactivityQuestions } from "./use-machine-inactivity";
import { IconButton, Notice } from "../components/primitives";
import { t, useLocale } from "../lib/i18n";
import { displayNoticeText, errorText } from "./conversation-helpers";
import type { WarningNoticeEntry } from "./warnings";
import type { DismissedWarningMap } from "./storage";
import { addDismissedWarningKeys } from "./warnings";
import { persistDismissedWarnings } from "./storage";

// Errors and warnings stack in the bottom-right corner and stay until the User
// dismisses them: a CLI warning must not slip away on a timer.
export function AppNotices(props: {
  error?: string;
  warnings: WarningNoticeEntry[];
  warningScope: string;
  conversationId?: string;
  /** Shown once per installation: reports are sent and can be turned off. */
  crashReportsNotice: boolean;
  onDismissCrashReportsNotice: () => void;
  onOpenCrashReportsSetting: () => void;
  /** How the open chat's view words a notice (warningNoticeEntries). */
  noticeText?: (text: string) => string;
  setError: (value: string | undefined) => void;
  setWarnings: React.Dispatch<React.SetStateAction<string[]>>;
  setDismissedWarningKeysByScope: React.Dispatch<React.SetStateAction<DismissedWarningMap>>;
}): JSX.Element | null {
  useLocale();
  // Machines that stopped being used: these wait for an answer, so they have
  // no dismiss button and "Dismiss all" leaves them.
  const { setError } = props;
  const machineInactivity = useMachineInactivityQuestions(setError);
  // An encrypted VM's Remove erases its disk for good: it is asked as on its
  // page (mockups D7, D8), not done at one click (closing review, 2026-12-20).
  const [removing, setRemoving] = useState<{ question: MachineInactivityQuestion; open: boolean }>();
  function dismissWarnings(keys: string[]): void {
    const dismissed = keys.filter(Boolean);
    if (dismissed.length === 0) return;
    const dismissedSet = new Set(dismissed);
    props.setDismissedWarningKeysByScope((current) => {
      const next = addDismissedWarningKeys(current, props.warningScope, dismissed);
      if (next !== current) {
        persistDismissedWarnings(next);
      }
      return next;
    });
    props.setWarnings((current) => current.filter((warning) => !dismissedSet.has(displayNoticeText(warning))));
    if (props.conversationId) {
      void window.consensus.dismissConversationWarnings({
        conversationId: props.conversationId,
        warnings: dismissed
      }).catch((caught) => props.setError(errorText(caught)));
    }
  }

  const settled = useSettled(props.warningScope);
  const machineQuestions = machineInactivity.questions;
  // Open only while it is still asked: a machine that came back meanwhile
  // settled it, and its Remove would do nothing.
  const removingAsked = Boolean(removing && machineQuestions.some((item) => item.machineId === removing.question.machineId));
  // …and it stays closed should the machine be asked about again later.
  useEffect(() => { if (removing?.open && !removingAsked) setRemoving((current) => current && { ...current, open: false }); }, [removing?.open, removingAsked]);
  if (!props.error && props.warnings.length === 0 && machineQuestions.length === 0 && !props.crashReportsNotice) {
    return null;
  }

  return (
    <div className="app-notice-stack" role="region" aria-label={t("Notifications")} data-testid="app-notice-stack">
      {props.warnings.length + (props.error ? 1 : 0) > 1 && (
        <button
          type="button"
          className="app-notice-dismiss-all"
          onClick={() => {
            dismissWarnings(props.warnings.map((warning) => warning.key));
            props.setError(undefined);
          }}
        >
          {t("Dismiss all")}
        </button>
      )}
      {/* Each tinted notice sits on an opaque card, so the chat under the
          corner never shows through it. The error comes first: in a
          long stack it must not be the card scrolled out of view. */}
      {props.error && (
        <NoticeCard arrives={settled}>
          <Notice
            tone="error"
            role="alert"
            action={<IconButton label={t("Dismiss error")} icon={XIcon} size="xs" onClick={() => props.setError(undefined)} />}
          >
            {props.noticeText ? props.noticeText(displayNoticeText(props.error)) : displayNoticeText(props.error)}
          </Notice>
        </NoticeCard>
      )}
      {props.crashReportsNotice && (
        <NoticeCard arrives={settled} data-testid="crash-reports-notice">
          <Notice tone="info" title={t("Error reports and usage statistics are on")}>
            <p>
              {t("AccordAgents sends them with a random ID of this installation. You can turn this off in Settings → General.")}
            </p>
            <div className="app-notice-actions">
              <Button type="button" variant="outline" size="sm" data-testid="crash-reports-notice-settings"
                onClick={props.onOpenCrashReportsSetting}>
                {t("Open Settings")}
              </Button>
              <Button type="button" variant="outline" size="sm" data-testid="crash-reports-notice-ok"
                onClick={props.onDismissCrashReportsNotice}>
                {t("OK")}
              </Button>
            </div>
          </Notice>
        </NoticeCard>
      )}
      {machineQuestions.map((question) => (
        <NoticeCard arrives={settled} key={`machine-inactive:${question.machineId}`} data-testid="machine-inactivity-question">
          <Notice
            tone="info"
            icon={HardDrivesIcon}
            title={t("Is {name} still in use?", { name: question.name })}
          >
            <p>
              {t("It has not been active for {days} days. While it is kept, this computer keeps every chat change for it until it comes back. Removing it takes it out of AccordAgents; a cloud instance is not deleted.", { days: question.inactiveDays })}
            </p>
            <div className="app-notice-actions">
              <Button type="button" variant="outline" size="sm" data-testid="machine-inactivity-keep"
                onClick={() => machineInactivity.answer(question.machineId, "keep")}>
                {t("Keep")}
              </Button>
              <Button type="button" variant="outline" size="sm" data-testid="machine-inactivity-remove"
                onClick={() => question.encrypted ? setRemoving({ question, open: true }) : machineInactivity.answer(question.machineId, "remove")}>
                {t("Remove")}
              </Button>
            </div>
          </Notice>
        </NoticeCard>
      ))}
      {props.warnings.map((warning) => (
        <NoticeCard arrives={settled} key={warning.key}>
          <Notice
            tone="warning"
            action={
              <IconButton
                label={t("Dismiss warning")}
                icon={XIcon}
                size="xs"
                onClick={() => dismissWarnings([warning.key])}
              />
            }
          >
            {warning.text}
          </Notice>
        </NoticeCard>
      ))}
      {removing && (
        <MachineRemoveDialog open={removing.open && removingAsked} name={removing.question.name} encrypted online={false} testId="machine-inactivity-remove-dialog"
          remove={() => machineInactivity.remove(removing.question.machineId)} onClose={() => setRemoving({ ...removing, open: false })} />
      )}
    </div>
  );
}

/** Rises in when it comes, but not when its chat is opened with it. */
const NoticeCard = ({ arrives, ...props }: ComponentProps<"div"> & { arrives: boolean }): JSX.Element => (
  <div className={cn("app-notice-card", useArrivalClass(arrives))} {...props} />
);
