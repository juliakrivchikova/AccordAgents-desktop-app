import { useEffect, useState } from "react";
import { ShieldWarningIcon } from "@phosphor-icons/react";

import { Delayed } from "@/components/ui/delayed";
import { Fold, FoldCaret } from "@/components/ui/fold";
import { t, useLocale, tOwn } from "@/renderer/lib/i18n";
import type { ChatScriptChangeRequest, ScriptRevisionContent } from "../../../shared/scripts";

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

interface ChatScriptApprovalDetailsProps {
  request: ChatScriptChangeRequest;
  hostId?: string;
  chats: string[];
  members: string[];
  /** The task's code runs and its keys are kept (added or changed). */
  installs: boolean;
  /** The card asks for keys. */
  asksKeys: boolean;
}

/** Where a scheduled task runs: this computer, or a machine by its name. */
export const scriptHostText = (host: string): string => tOwn(host, "This Mac", "this Mac", "This computer", "this computer");

/** What a scheduled task's card opens to: all the member said of it, where it
 *  runs and what it may do, and its code. */
export const ChatScriptApprovalDetails = ({ request, hostId, chats, members, installs, asksKeys }: ChatScriptApprovalDetailsProps): JSX.Element => {
  useLocale();
  const hostPhrase = scriptHostText(request.hostPhrase);
  return (
    <div className="chat-script-approval-details">
      {request.description && <p className="chat-script-approval-description">{request.description}</p>}
      {request.reason && <p className="chat-script-approval-reason">{request.reason}</p>}
      <dl className="chat-script-approval-facts">
        <dt>{t("Runs on")}</dt>
        <dd>{scriptHostText(request.hostLabel)}</dd>
        <dt>{t("Schedule")}</dt>
        <dd>{t(request.scheduleText)}</dd>
        <dt>{t("Posts to")}</dt>
        <dd>{chats.join(", ")}</dd>
        <dt>{t("May wake")}</dt>
        <dd>{members.length > 0 ? t("{members}, at most {max} per hour", { members: members.join(", "), max: request.permissions.maxWakeupsPerHour }) : t("Nobody; it only posts notes")}</dd>
        {installs && (
          <>
            <dt>{t("Stops after")}</dt>
            <dd>{t("{seconds} s per run", { seconds: request.timeoutSeconds })}</dd>
          </>
        )}
        {asksKeys && (
          <>
            <dt>{t("Keys")}</dt>
            <dd>{t("Saved only on {host}. The task reads them from its environment; agents never see them.", { host: hostPhrase })}</dd>
          </>
        )}
        {(request.environmentNames?.length ?? 0) > 0 && (
          <>
            <dt>{t("From Settings")}</dt>
            <dd>{t("{names}: their current value in Settings → Environment at each run; nothing to enter here.", { names: request.environmentNames!.join(", ") })}</dd>
          </>
        )}
      </dl>
      {request.revisionId && <ChatScriptApprovalCode request={request} revisionId={request.revisionId} hostId={hostId} />}
      {installs && (
        <p className="chat-script-approval-warning">
          <ShieldWarningIcon size={13} aria-hidden />
          {t("Runs with your user's full permissions on {host}. Read the code before approving.", { host: hostPhrase })}
        </p>
      )}
    </div>
  );
};

interface ChatScriptApprovalCodeProps {
  request: ChatScriptChangeRequest;
  revisionId: string;
  hostId?: string;
}

const ChatScriptApprovalCode = ({ request, revisionId, hostId }: ChatScriptApprovalCodeProps): JSX.Element => {
  useLocale();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<ScriptRevisionContent | undefined>();
  const [error, setError] = useState<string | undefined>();
  const { scriptId } = request;

  useEffect(() => {
    if (!open || code) return undefined;
    let cancelled = false;
    void window.consensus.getScriptRevision({ scriptId, revisionId, ...(hostId ? { hostId } : {}) })
      .then((content) => {
        if (!cancelled) setCode(content);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [open, code, scriptId, revisionId, hostId]);

  return (
    <div className="chat-script-approval-code">
      <button type="button" className="chat-script-approval-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <FoldCaret />
        {t(open ? "Hide code" : "Show code")}: {request.runtime}, {request.fileCount === 1 ? t("{count} file", { count: request.fileCount }) : t("{count} files", { count: request.fileCount })}, {formatBytes(request.totalBytes)}
      </button>
      <Fold open={open} motion="fade" className="chat-script-approval-files">
        {error && <p className="chat-script-approval-error">{error}</p>}
        {!code && !error && <Delayed><p className="chat-script-approval-hint">{t("Loading…")}</p></Delayed>}
        {code?.files.map((file) => (
          <div className="chat-script-approval-file" key={file.path}>
            <div className="chat-script-approval-file-name">{file.path}{file.path === code.entry ? ` ${t("(runs this)")}` : ""}</div>
            <pre><code>{file.content}</code></pre>
          </div>
        ))}
      </Fold>
    </div>
  );
};
