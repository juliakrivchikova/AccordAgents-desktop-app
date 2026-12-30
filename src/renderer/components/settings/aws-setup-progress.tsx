import { Button } from "@/components/ui/button";
import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import type { AwsSetupStep, AwsWorkerOperationSnapshot } from "../../../shared/types";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { SetupSteps, useSetupWindow } from "./setup-steps";
import { isLiveAwsPhase, type AwsWorkerControl } from "./use-aws-worker-control";

const STEP_LABEL: Record<AwsSetupStep["id"], AppText> = {
  "instance": "AWS instance",
  "tools": "Tools the agents use",
  "sign-in-codex": "Sign in to Codex",
  "sign-in-claude": "Sign in to Claude Code",
  "sign-in-grok": "Sign in to Grok",
  "program": "Cloud program",
  "sharing": "Copy instructions and tools",
  "projects": "Copy projects"
};
/** A start, setup or change the User can follow step by step. A size
 *  question has its own dialog and is not a step. */
export function setupOperation(control: AwsWorkerControl): AwsWorkerOperationSnapshot | undefined {
  const operation = control.currentOperation;
  return operation && operation.intent !== "check" && operation.phase !== "needs-decision" && operation.setupSteps?.length ? operation : undefined;
}

/**
 * Whether the setup dialog shows. Hiding it leaves the setup running; a new
 * sign-in brings it back, because the setup then waits on the User.
 */
export function useAwsSetupView(control: AwsWorkerControl) {
  const operation = setupOperation(control);
  const live = isLiveAwsPhase(operation?.phase);
  return { operation, live, ...useSetupWindow(operation, live) };
}

export type AwsSetupView = ReturnType<typeof useAwsSetupView>;

/** One line beside the instance while the setup runs with its dialog hidden. */
export function AwsSetupProgressLine(props: { view: AwsSetupView }): JSX.Element | null {
  useLocale();
  const { operation, live, open } = props.view;
  if (!operation || !live || open) return null;
  const current = operation.setupSteps?.find((step) => step.state === "current");
  return (
    <div className="gen-row-desc gen-aws-setup-line" data-testid="aws-setup-progress-line" role="status">
      <AwsWaiting>{current ? t("{step}: {detail}", { step: t(STEP_LABEL[current.id]), detail: tMessage(current.detail ?? operation.message) }) : tMessage(operation.message)}</AwsWaiting>
      <button type="button" className="gen-aws-setup-link" data-testid="aws-setup-progress-show" onClick={props.view.show}>{t("Show steps")}</button>
    </div>
  );
}

/**
 * Setting the AWS instance up, step by step: the instance, the tools, each
 * agent's sign-in (which can be skipped) and the cloud program. The step
 * that runs says what it is doing and for how long; one that waits on the
 * User shows what to do right in its row.
 */
export function AwsSetupProgressDialog(props: { control: AwsWorkerControl; view: AwsSetupView }): JSX.Element | null {
  useLocale();
  const { operation, live, open } = props.view;
  if (!operation) return null;
  const failed = operation.phase === "error";
  // A change of size is said as a change; everything else is the setup.
  const change = operation.intent === "resize";
  const title = live ? change ? t("Changing the AWS instance") : t("Setting up the AWS instance")
    : failed ? change ? t("The change stopped") : t("The setup stopped") : t("The AWS instance is ready");
  const description = live
    ? t("Each step shows here as it runs. Hiding this window does not stop the setup.")
    : tMessage(operation.message);
  const retry = failed && (operation.intent ?? "setup") === "setup";
  return (
    <AwsDialog
      open={open}
      title={title}
      testId="aws-setup-progress"
      dismissible={!live}
      onClose={props.view.hide}
      description={<span data-testid="aws-setup-progress-message">{description}</span>}
      actions={live ? (
        <Button type="button" variant="outline" size="sm" data-testid="aws-setup-progress-hide" onClick={props.view.hide}>{t("Hide")}</Button>
      ) : <>
        {retry ? <Button type="button" variant="outline" size="sm" onClick={props.view.hide}>{t("Close")}</Button> : null}
        <Button type="button" size="sm" data-testid={retry ? "aws-setup-progress-retry" : "aws-setup-progress-done"} disabled={props.control.locked}
          onClick={() => {
            if (!retry) { props.view.hide(); return; }
            void props.control.start(undefined, props.control.baseSpec, "setup");
          }}>
          {retry ? t("Try again") : t("Done")}
        </Button>
      </>}
    >
      <SetupSteps steps={operation.setupSteps ?? []} label={(id) => t(STEP_LABEL[id as AwsSetupStep["id"]])} signIn={operation}
        later={t("Sign in later from Accounts on the AWS page")} live={live} testId="aws-setup" />
    </AwsDialog>
  );
}
