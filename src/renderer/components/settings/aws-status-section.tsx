import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { t, useLocale, type AppText, tMessage, appSentence } from "@/renderer/lib/i18n";
import { AwsAutoStopRow, AwsAutoStopSetupDialog } from "./aws-worker-auto-stop";
import { AwsConfirmDialog, AwsDialog, AwsWaiting } from "./aws-dialog";
import { cleanError, CONFIRM_TEXT, WorkerProgress } from "./aws-shared";
import { MachineSignInDialog } from "./machine-sign-in-dialog";
import { AwsSetupProgressLine, type AwsSetupView } from "./aws-setup-progress";
import { awsWorkerStateLabel, isAwsTransition } from "./use-aws-worker-status";
import type { AwsWorkerControl } from "./use-aws-worker-control";
import { Spinner } from "@/components/ui/spinner";

const FAILED_PREFIX: Record<string, AppText> = {
  setup: "Start failed", resize: "The change failed", stop: "Stop failed", delete: "Delete failed"
};

/** The instance at a glance: its state, the one thing to do now, its size,
 *  and automatic stop. Start progress and its sign-ins show here too. */
export function AwsStatusSection(props: { control: AwsWorkerControl; setupView: AwsSetupView }): JSX.Element {
  useLocale();
  const c = props.control;
  const [confirmStop, setConfirmStop] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [fixError, setFixError] = useState<string>();
  const status = c.status;
  const actual = c.actual;
  const transition = isAwsTransition(status) || c.monitor.awaitingStop;
  // An access check reads AWS only; the AWS access row shows it.
  const working = c.busy && (c.action === "setup" || c.action === "resize" || c.action === "delete") || c.showProgress && c.action !== "check";
  const workingLabel = c.action === "delete" ? t("Deleting…") : c.action === "resize" ? t("Applying…") : t("Starting…");
  const tryAgain = c.attemptFailed && c.action === "setup";
  const showStop = status?.state === "running" && !transition;
  // A start that failed on a running instance keeps Stop beside its retry:
  // the instance bills while it runs.
  const showStart = !transition && (c.stoppedLike || tryAgain);
  const failure = c.feedback?.failed && c.feedback.action && c.feedback.action !== "check" && c.feedback.action !== "command"
    ? t("{prefix}: {reason}", { prefix: t(FAILED_PREFIX[c.feedback.action] ?? "Failed"), reason: tMessage(c.feedback.message) }) : undefined;
  const operation = c.currentOperation;
  const [closedSignIn, setClosedSignIn] = useState<string>();
  // A setup with steps shows its sign-ins in its own window.
  const stepped = Boolean(props.setupView.operation);
  const signIn = !stepped && operation?.phase === "setting-up" && operation.authUrl && operation.authRequestId !== closedSignIn ? operation : undefined;
  const problem = c.configured ? status?.autoStop?.problem : undefined;
  const fixProblem = async (): Promise<void> => {
    if (!problem) return;
    setFixing(true);
    setFixError(undefined);
    try { await c.autoStopControl.fix(problem); }
    catch (cause) { setFixError(cleanError(cause)); }
    finally { setFixing(false); }
  };

  return (
    <section className="gen-section">
      <div className="gen-card">
        <div className="gen-aws" data-testid="aws-worker-panel" aria-busy={c.locked}>
          <div className="gen-aws-summary" data-testid="aws-worker-actions">
            <div className="gen-aws-summary-main">
              <strong className={`gen-aws-state${c.isRunning ? " is-billable" : ""}`} data-testid="aws-worker-state">
                {t(awsWorkerStateLabel(status, Boolean(c.monitor.error)))}
              </strong>
              <div className="gen-actions">
                {working ? (
                  <button type="button" className="gen-pill" data-testid="aws-worker-start" disabled>
                    <span className="gen-pill-label"><Spinner size={14} /> {workingLabel}</span>
                  </button>
                ) : <>
                  {showStart ? (
                    <button type="button" className="gen-pill" data-testid="aws-worker-start" disabled={!c.canStart || c.locked}
                      onClick={() => void c.start(undefined, c.baseSpec, "setup")}>
                      <span className="gen-pill-label">{tryAgain ? t("Try again") : t("Start")}</span>
                    </button>
                  ) : null}
                  {showStop ? (
                    <button type="button" className="gen-pill" data-testid="aws-worker-stop" disabled={c.locked} onClick={() => setConfirmStop(true)}>
                      <span className="gen-pill-label">{t("Stop")}</span>
                    </button>
                  ) : null}
                </>}
              </div>
            </div>
            {actual ? (
              <div className="gen-aws-specs" data-testid="aws-worker-actual-specs">
                <span>{actual.instanceType}</span>
                {actual.vCpu ? <span>{t("{count} vCPU", { count: actual.vCpu })}</span> : null}
                {actual.memoryMiB ? <span>{t("{size} GB RAM", { size: Math.round(actual.memoryMiB / 1024) })}</span> : null}
                <span>{t("{size} GiB disk", { size: actual.rootVolumeSizeGb })}</span>
                <span>{actual.region}</span>
              </div>
            ) : null}
            {transition ? <AwsTransitionLine control={c} /> : null}
            {failure ? <div className="gen-row-error" role="alert" data-testid="aws-worker-message">{failure}</div> : null}
            {status?.notices?.length ? (
              <div role="status" data-testid="aws-instance-notice">
                {status.notices.map((line) => <div className="gen-row-desc" key={line}>{tMessage(line)}</div>)}
              </div>
            ) : null}
          </div>
          {stepped ? <AwsSetupProgressLine view={props.setupView} />
            : c.showProgress && operation && operation.intent !== "check" ? <WorkerProgress operation={operation} /> : null}
          {c.configured && status?.autoStop ? (
            <AwsAutoStopRow
              autoStop={status.autoStop}
              busy={c.autoStopControl.busy || c.locked}
              onToggle={c.autoStopControl.toggle}
              error={[problem?.message ? tMessage(problem.message) : undefined, fixError ? tMessage(fixError) : undefined, c.autoStopError ? tMessage(c.autoStopError) : undefined].filter(Boolean).join(" ") || undefined}
              fix={problem?.action ? { label: problem.actionLabel ? tMessage(problem.actionLabel) : t("Fix"), busy: fixing, onClick: () => void fixProblem() } : undefined}
            />
          ) : null}
        </div>
      </div>
      <AwsAutoStopSetupDialog mode={c.autoStopControl.setup} region={c.instanceRegion} onClose={c.autoStopControl.closeSetup} onEnabled={c.monitor.accept} />
      <AwsConfirmDialog
        open={confirmStop}
        title={t("Stop the instance?")}
        description={CONFIRM_TEXT.stop}
        confirmLabel={t("Stop instance")}
        testId="aws-stop-dialog"
        onClose={() => setConfirmStop(false)}
        onConfirm={() => { setConfirmStop(false); void c.stop(); }}
      />
      <AwsSizeDecisionDialog control={c} />
      <MachineSignInDialog open={Boolean(signIn)} provider={signIn?.authProvider ?? "codex-cli"} place="instance"
        prompt={signIn} onClose={() => setClosedSignIn(signIn?.authRequestId)} />
    </section>
  );
}

/** AWS has not confirmed a start or stop yet; the page keeps checking. */
function AwsTransitionLine(props: { control: AwsWorkerControl }): JSX.Element {
  useLocale();
  const c = props.control;
  const stopping = c.monitor.awaitingStop || c.status?.state === "stopping";
  const [began] = useState(() => c.monitor.stopRequestedAt ?? (c.action === "stop" ? c.startedAt : undefined) ?? Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, Math.floor((now - began) / 1_000));
  const elapsed = appSentence(seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`);
  return (
    <div className="gen-row-desc" data-testid="aws-worker-transition" role="status">
      <AwsWaiting>{stopping ? t("Waiting for AWS to confirm the stop") : t("Waiting for AWS to confirm the start")} · {t(elapsed)}</AwsWaiting>
      {c.monitor.error ? ` ${t("Could not reach AWS just now; checking again by itself.")}` : null}
    </div>
  );
}

/** A start or change found the instance at another size than asked: keep
 *  it, grow its disk, or replace it. Replacing is said before it is chosen.
 *  Closing it leaves everything as it is; Start asks again. */
function AwsSizeDecisionDialog(props: { control: AwsWorkerControl }): JSX.Element {
  useLocale();
  const c = props.control;
  const mismatch = c.mismatch;
  const [closed, setClosed] = useState<string>();
  const decision = c.currentOperation?.phase === "needs-decision" ? `${c.currentOperation.operationId}:${c.currentOperation.updatedAt}` : undefined;
  const open = Boolean(mismatch) && decision !== closed;
  return (
    <AwsDialog
      open={open}
      title={t("Review the size change")}
      testId="aws-worker-spec-decision"
      busy={c.locked}
      onClose={() => setClosed(decision)}
      description={mismatch ? <>
        {t("The instance is {actualType} with {actualDisk} GiB; {desiredType} with {desiredDisk} GiB was asked for. Growing the disk keeps the instance and everything on it.", {
          actualType: mismatch.actual.instanceType,
          actualDisk: mismatch.actual.rootVolumeSizeGb,
          desiredType: mismatch.desired.instanceType,
          desiredDisk: mismatch.desired.rootVolumeSizeGb
        })}{" "}{CONFIRM_TEXT.recreate}
      </> : ""}
      actions={mismatch ? <>
        <Button type="button" variant="outline" size="sm" disabled={c.locked} onClick={() => setClosed(decision)}>{t("Not now")}</Button>
        <Button type="button" variant="outline" size="sm" disabled={c.locked} onClick={() => void c.start("recreate", mismatch.desired, c.decisionIntent)}>{t("Recreate")}</Button>
        {mismatch.diskTooSmall ? (
          <Button type="button" variant="outline" size="sm" disabled={c.locked} onClick={() => void c.start("grow-disk", mismatch.desired, c.decisionIntent)}>{t("Grow disk")}</Button>
        ) : null}
        <Button type="button" size="sm" disabled={c.locked} onClick={() => void c.start("keep", mismatch.desired, c.decisionIntent)}>{t("Keep current size")}</Button>
      </> : null}
    />
  );
}
