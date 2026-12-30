import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";

import { cleanIpcError } from "../../lib/ipc-error";

export const CLAUDE_PROGRESS_DESCRIPTION: AppText =
  "Members on Claude say in a few words what they are doing after a minute without a word from them, on this computer and on your machines (Claude Code’s own reminder). Off: as Claude Code does in the terminal. Members get it with their next message; a member still answering or running background tasks gets it once those finish. CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS in Settings → Environment or on this computer decides instead.";

/**
 * Claude Code's silent-turn reminder every minute for members on Claude
 * (shared/claudeSilentTurnReminder.ts): on by default, off is the
 * terminal's own pace (the User, 2026-12-01).
 */
export function ClaudeProgressRow(): JSX.Element {
  useLocale();
  const [enabled, setEnabled] = useState<boolean>();
  const [requested, setRequested] = useState<boolean>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.consensus.getSettings().then((settings) => {
      if (current) setEnabled(settings.claudeSilentTurnReminderEveryMinute);
    }).catch((caught: unknown) => {
      if (current) setError(cleanIpcError(caught));
    });
    return () => { current = false; };
  }, []);

  async function change(next: boolean): Promise<void> {
    setRequested(next);
    setError(undefined);
    try {
      setEnabled((await window.consensus.setClaudeSilentTurnReminderEveryMinute(next)).claudeSilentTurnReminderEveryMinute);
    } catch (caught) {
      setError(cleanIpcError(caught));
    } finally {
      setRequested(undefined);
    }
  }

  return (
    <>
      <div className="gen-card-divider" />
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Claude reports progress every minute")}</div>
          <div className="gen-row-desc">{t(CLAUDE_PROGRESS_DESCRIPTION)}</div>
          {error ? <div className="gen-row-error" role="alert">{error}</div> : null}
        </div>
        <Switch
          data-testid="claude-progress-toggle"
          aria-label={t("Claude reports progress every minute")}
          checked={requested ?? enabled ?? true}
          // Unread (the read failed): still usable, a change answers with
          // the stored value.
          disabled={(enabled === undefined && !error) || requested !== undefined}
          onChange={(event) => void change(event.target.checked)}
        />
      </div>
    </>
  );
}
