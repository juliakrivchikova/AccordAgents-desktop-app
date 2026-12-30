import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import { ClockCounterClockwiseIcon, PlayIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, tc, useLocale } from "@/renderer/lib/i18n";
import { scriptHealthLabel, type ScheduledScriptSummary, type ScriptRunRow, type ScriptRunStatus } from "../../../shared/scripts";
import { errorText } from "../../app/conversation-helpers";
import { scriptHostText } from "../chat/chat-script-approval-details";

function when(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

const RUN_STATUSES = {
  ok: "OK", failed: "Failed", timeout: "Timeout", skipped: "Skipped", blocked: "Blocked", missed: "Missed", interrupted: "Interrupted", stopped: "Stopped"
} as const satisfies Record<ScriptRunStatus, string>;

function runLabel(row: ScriptRunRow): string {
  const status = tc("scriptStatus", RUN_STATUSES[row.status]);
  const count = row.count > 1 ? ` ×${row.count}` : "";
  const sent = row.messagesSent > 0 ? ` · ${t("{count} sent", { count: row.messagesSent })}` : "";
  const range = row.count > 1 ? `${when(row.firstAt)} – ${when(row.lastAt)}` : when(row.lastAt);
  return `${status}${count}${sent} · ${range}`;
}

export function ScriptSettingsItem(props: {
  script: ScheduledScriptSummary;
  onError: (message: string | undefined) => void;
}): JSX.Element {
  useLocale();
  const { script } = props;
  // Where the script lives; a machine's script is controlled on that machine.
  const target = { scriptId: script.id, hostId: script.hostId };
  const away = script.hostReachable === false;
  const [busyState, setBusy] = useState(false);
  const busy = busyState || away || script.moving !== undefined;
  const [runs, setRuns] = useState<ScriptRunRow[] | undefined>();
  const [showRuns, setShowRuns] = useState(false);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function act(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    props.onError(undefined);
    try {
      await action();
    } catch (caught) {
      props.onError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  async function toggleRuns(): Promise<void> {
    if (showRuns) {
      setShowRuns(false);
      return;
    }
    await act(async () => {
      setRuns(await window.consensus.getScriptRuns(target));
      setShowRuns(true);
    });
  }

  const movingText = script.moving
    ? (script.movesTo ? t("Moving to {destination} with its member.", { destination: script.movesTo }) : t("Moving with its member."))
    : script.movesTo ? t("Moves to {destination} with its member once both computers are connected and it is not running.", { destination: script.movesTo }) : undefined;
  const chats = script.permissions.chatIds.map((chatId) => script.chatLabels[chatId] ?? chatId).join(", ");
  const members = script.permissions.participantIds.map((id) => script.participantLabels[id] ?? id).join(", ");

  return (
    <div className="gen-card scripts-settings-item" data-testid={`script-${script.id}`}>
      <div className="gen-row">
        <div className="gen-row-text scripts-settings-item-title">
          <strong>{script.name}</strong>
          <span>{script.description}</span>
        </div>
        <div className="scripts-settings-head-controls">
          <span className={`scripts-settings-status is-${script.running ? "running" : script.health}`} data-testid="script-health">
            {script.running ? t("Running") : tc("scriptStatus", scriptHealthLabel(script.health))}
          </span>
          {script.approved && (
            <Switch title={t(script.enabled ? "Switch off" : "Switch on")}
              aria-label={t(script.enabled ? "Switch {name} off" : "Switch {name} on", { name: script.name })}
              checked={script.enabled}
              disabled={busy}
              onChange={(event) => void act(() => window.consensus.setScriptEnabled({ ...target, enabled: event.target.checked }))}
            />
          )}
        </div>
      </div>
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-desc">
            {scriptHostText(script.hostLabel)} · {t(script.scheduleText)} · {t("next run {time}", { time: when(script.nextRunAt) })} · {t("last run {time}", { time: when(script.lastRunAt) })}
            {script.lastRunStatus ? ` (${tc("scriptRunStatus", script.lastRunStatus)})` : ""}
          </div>
          <div className="gen-row-desc">
            {t("Posts to {chats}", { chats: chats || "—" })} · {t("may wake {members}", { members: members || t("nobody") })} · {t("at most {count} wake-ups per hour", { count: script.permissions.maxWakeupsPerHour })}
            {script.createdByLabel ? ` · ${t("created by {author}", { author: script.createdByLabel })}` : ""}
          </div>
          {script.lastError && <div className="scripts-settings-error">{script.lastError}</div>}
          {movingText && <div className="gen-row-desc" data-testid="script-moves">{movingText}</div>}
          {away && <div className="gen-row-desc" data-testid="script-host-away">{t("{host} is not connected; this is what it last reported.", { host: scriptHostText(script.hostLabel) })}</div>}
        </div>
      </div>
      {script.secretNames.length > 0 && (
        <div className="gen-row">
          <div className="gen-row-text">
            {script.secretNames.map((name) => {
              const saved = script.savedSecretNames.includes(name);
              const draft = keyDrafts[name];
              return (
                <div className="chat-script-approval-key" key={name}>
                  <code>{name}</code>
                  {draft === undefined ? (
                    <span className="chat-script-approval-key-saved">
                      {t(saved ? "Saved" : "Missing")}
                      <button type="button" className="chat-script-approval-link" onClick={() => setKeyDrafts((current) => ({ ...current, [name]: "" }))}>
                        {saved ? t("Replace") : tc("secret", "Enter")}
                      </button>
                      {saved && (
                        <button type="button" className="chat-script-approval-link" disabled={busy}
                          onClick={() => void act(() => window.consensus.deleteScriptSecret({ ...target, name }))}>
                          {t("Remove")}
                        </button>
                      )}
                    </span>
                  ) : (
                    <span className="scripts-settings-key-entry">
                      <Input type="password" autoComplete="off" spellCheck={false} aria-label={t("Value for {name}", { name })} placeholder={t("Paste value")}
                        value={draft} onChange={(event) => setKeyDrafts((current) => ({ ...current, [name]: event.target.value }))} />
                      <Button variant="outline" size="sm" disabled={busy || !draft.trim()}
                        onClick={() => void act(async () => {
                          await window.consensus.setScriptSecret({ ...target, name, value: draft });
                          setKeyDrafts((current) => {
                            const next = { ...current };
                            delete next[name];
                            return next;
                          });
                        })}>
                        {t("Save")}
                      </Button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {(script.environmentNames?.length ?? 0) > 0 && (
        <div className="gen-row" data-testid="script-environment-keys">
          <div className="gen-row-text">
            {script.environmentNames!.map((name) => (
              <div className="chat-script-approval-key" key={name}>
                <code>{name}</code>
                <span className="chat-script-approval-key-saved">
                  {t((script.missingEnvironmentNames ?? []).includes(name) ? "Missing in Settings → Environment" : "From Settings → Environment")}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {script.heldMessageCount > 0 && (
        <div className="gen-row">
          <div className="gen-row-text">
            <div className="gen-row-title">{script.heldMessageCount === 1 ? t("1 message waiting") : t("{count} messages waiting", { count: script.heldMessageCount })}</div>
            <div className="gen-row-desc">{t(script.enabled ? "Over the hourly limit. They go out together as soon as it allows." : "Over the hourly limit. They go out together as soon as it allows and the task is on.")}</div>
          </div>
          <div className="scripts-settings-actions">
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => void act(() => window.consensus.releaseHeldScriptMessages(target))}>{t("Send now")}</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => void act(() => window.consensus.discardHeldScriptMessages(target))}>{t("Discard")}</Button>
          </div>
        </div>
      )}
      <div className="gen-row">
        <div className="scripts-settings-actions">
          {script.approved && script.enabled && (
            <Button type="button" variant="outline" size="sm" disabled={busy || script.running}
              onClick={() => void act(() => window.consensus.runScriptNow(target))}>
              <PlayIcon size={14} aria-hidden /> {t("Run now")}
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void toggleRuns()}>
            <ClockCounterClockwiseIcon size={14} aria-hidden /> {tc("script", showRuns ? "Hide history" : "History")}
          </Button>
          {confirmDelete ? (
            <>
              <span className="gen-row-desc">{t("Delete the task, its keys and history?")}</span>
              <Button type="button" variant="destructive" size="sm" disabled={busy}
                onClick={() => void act(() => window.consensus.deleteScript(target))}>{t("Delete")}</Button>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDelete(false)}>{t("Keep")}</Button>
            </>
          ) : (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDelete(true)}>
              <TrashIcon size={14} aria-hidden /> {t("Delete")}
            </Button>
          )}
        </div>
      </div>
      {showRuns && (
        <ul className="scripts-settings-runs" data-testid="script-runs">
          {(runs ?? []).length === 0 && <li className="scripts-settings-meta">{t("No runs yet.")}</li>}
          {(runs ?? []).map((row) => (
            <li className="scripts-settings-run" key={row.id}>
              <span>{runLabel(row)}{row.exitCode !== undefined && row.exitCode !== null ? ` · ${t("exit {code}", { code: row.exitCode })}` : ""}</span>
              {row.detail && <span className="scripts-settings-meta">{row.detail}</span>}
              {row.outputTail && <pre>{row.outputTail}</pre>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
