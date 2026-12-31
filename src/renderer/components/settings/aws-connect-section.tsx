import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { AwsCommandBox, AwsDialog } from "./aws-dialog";
import { adminCommandShell, AwsPasteField } from "./aws-shared";
import { AwsSetupProgressLine, type AwsSetupView } from "./aws-setup-progress";
import type { AwsWorkerControl } from "./use-aws-worker-control";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";

/** Machines → Add machine → On AWS: what connecting needs, the region,
 *  the setup command to run once with an AWS administrator account and the
 *  box for its result. With keys already saved (the instance was deleted) it
 *  only creates the instance. Once the setup runs, its own window takes over. */
export function AwsConnectDialog(props: { control: AwsWorkerControl; setupView: AwsSetupView; hasCredentials: boolean; open: boolean; onClose: () => void }): JSX.Element {
  useLocale();
  const c = props.control;
  const { open, onClose } = props;
  const starting = c.busy && c.action === "setup" || c.showProgress;
  const failed = c.feedback?.failed && c.feedback.action === "setup" ? c.feedback.message : undefined;
  useEffect(() => { if (open && !props.hasCredentials && !c.command) void c.loadCommand(c.region); }, [open]);
  // The cloud program connects through the User's server; without one the
  // instance would be made but could not be used, so that is said first.
  const [noServer, setNoServer] = useState(false);
  useEffect(() => {
    if (!open) return;
    void window.consensus.getHubSetupState().then((state) => setNoServer(!state.url)).catch(() => undefined);
  }, [open]);
  const setupRunning = props.setupView.live;
  useEffect(() => { if (setupRunning && open) onClose(); }, [setupRunning]);
  // An instance found meanwhile is not set up again.
  useEffect(() => { if (c.configured && open) onClose(); }, [c.configured]);
  const spec = c.baseSpec;
  return (
    <AwsDialog
      open={open}
      title={props.hasCredentials ? t("Create the AWS instance") : t("Connect AWS")}
      testId="aws-connect-dialog"
      busy={starting}
      onClose={onClose}
      description={props.hasCredentials
        ? t("The app creates a {instanceType} instance with a {rootVolumeSizeGb} GiB disk in the AWS account; both can be changed later.", {
          instanceType: spec.instanceType,
          rootVolumeSizeGb: spec.rootVolumeSizeGb
        })
        : t("The app creates a {instanceType} instance with a {rootVolumeSizeGb} GiB disk in the AWS account; both can be changed later. Run this command once in {shell} with an AWS administrator account, then paste its result here.", {
          instanceType: spec.instanceType,
          rootVolumeSizeGb: spec.rootVolumeSizeGb,
          shell: adminCommandShell()
        })}
      actions={<>
        <Button type="button" variant="outline" size="sm" disabled={starting} onClick={onClose}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="aws-worker-connect-start" disabled={starting || !c.canStart}
          onClick={() => void c.start(undefined, spec, "setup")}>
          {starting ? <Delayed><Spinner size={14} /></Delayed> : null}
          {starting ? t("Starting…") : props.hasCredentials ? t("Create and start") : t("Connect and start")}
        </Button>
      </>}
    >
      {props.hasCredentials ? null : (
        <>
          <label className="gen-aws-field">
            <span>{t("Region")}</span>
            <input className="gen-input" aria-label={t("AWS region")} value={c.region} disabled={starting}
              onChange={(event) => c.setRegion(event.target.value)}
              onBlur={() => void c.loadCommand(c.region)} />
          </label>
          <AwsCommandBox command={c.command} error={c.commandError} label={t("Copy AWS setup command")} testId="aws-worker-command" />
          <AwsPasteField value={c.blob} disabled={starting} onChange={c.setBlob} />
        </>
      )}
      {noServer ? (
        <div className="gen-row-error" role="note" data-testid="aws-connect-no-server">
          {t("Set up the server first (Settings → Server): the program on the instance connects through it, so the setup stops before creating anything without it.")}
        </div>
      ) : null}
      {failed ? <div className="gen-row-error" role="alert">{tMessage(failed)}</div> : null}
    </AwsDialog>
  );
}

/** What the AWS instance has to say while there is none to open: a removal,
 *  a connect that failed, a setup running with its window hidden. */
export function awsInstanceLines(c: AwsWorkerControl, setupView: AwsSetupView, connectOpen: boolean) {
  // The connect window says its own failure while it is open.
  const failed = c.feedback?.failed && c.feedback.action === "setup" && !connectOpen ? c.feedback.message : undefined;
  const deleted = c.feedback && !c.feedback.failed && c.feedback.action === "delete" ? c.feedback.message : undefined;
  const notices = c.status?.notices ?? [];
  return { failed, deleted, notices, any: Boolean(failed || deleted || notices.length || setupView.live) };
}

export function AwsInstanceLines(props: { control: AwsWorkerControl; setupView: AwsSetupView; connectOpen: boolean }): JSX.Element | null {
  useLocale();
  const { failed, deleted, notices, any } = awsInstanceLines(props.control, props.setupView, props.connectOpen);
  if (!any) return null;
  return (
    <>
      {deleted ? <div className="gen-row-desc" role="status" data-testid="aws-delete-message">{tMessage(deleted)}</div> : null}
      {notices.length ? (
        <div role="status" data-testid="aws-instance-gone-notice">
          {notices.map((line) => <div className="gen-row-desc" key={line}>{tMessage(line)}</div>)}
        </div>
      ) : null}
      {failed ? <div className="gen-row-error" role="alert">{t("Connecting failed: {reason}", { reason: failed })}</div> : null}
      <AwsSetupProgressLine view={props.setupView} />
    </>
  );
}
