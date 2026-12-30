import { Button } from "@/components/ui/button";
import { t, useLocale, type AppText, tMessage } from "@/renderer/lib/i18n";
import type { RemoteVmSetupStepId } from "../../../shared/types";
import { AwsDialog } from "./aws-dialog";
import { SetupSteps } from "./setup-steps";
import type { RemoteVmSetupControl } from "./use-remote-vm-setup";

export const STEP_LABEL: Record<RemoteVmSetupStepId, AppText> = {
  "connection": "Connected to the server",
  "program": "Cloud program",
  "sharing": "Copy instructions and tools",
  "projects": "Copy projects",
  "tools": "Tools the agents use",
  "sign-in-codex": "Sign in to Codex",
  "sign-in-claude": "Sign in to Claude Code",
  "sign-in-grok": "Sign in to Grok"
};

/**
 * Finish setup of a remote VM (mockup B5): its connection and program, the
 * tools when some are missing, then each agent's sign-in, skippable, as the
 * AWS instance's setup does them.
 */
export function RemoteVmSetupDialog(props: { setup: RemoteVmSetupControl["dialog"] }): JSX.Element | null {
  useLocale();
  const { operation, live, open } = props.setup;
  if (!operation) return null;
  const failed = operation.phase === "error";
  const title = live ? t("Setting up the remote VM") : failed ? t("The setup stopped") : t("The remote VM is ready");
  return (
    <AwsDialog
      open={open}
      title={title}
      testId="remote-vm-setup"
      dismissible={!live}
      onClose={props.setup.hide}
      description={<span data-testid="remote-vm-setup-message">{live ? t("Each step shows here as it runs. Hiding this window does not stop the setup.") : tMessage(operation.message)}</span>}
      actions={live ? (
        <Button type="button" variant="outline" size="sm" data-testid="remote-vm-setup-hide" onClick={props.setup.hide}>{t("Hide")}</Button>
      ) : <>
        {failed ? <Button type="button" variant="outline" size="sm" onClick={props.setup.hide}>{t("Close")}</Button> : null}
        <Button type="button" size="sm" data-testid={failed ? "remote-vm-setup-retry" : "remote-vm-setup-done"}
          onClick={failed ? props.setup.retry : props.setup.hide}>
          {failed ? t("Try again") : t("Done")}
        </Button>
      </>}
    >
      <SetupSteps steps={operation.steps} label={(id) => t(STEP_LABEL[id as RemoteVmSetupStepId])} signIn={operation}
        later={t("Sign in later with Finish setup in Machines")} live={live} testId="remote-vm-setup" />
    </AwsDialog>
  );
}
