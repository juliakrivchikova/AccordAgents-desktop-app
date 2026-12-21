import { Button } from "@/components/ui/button";
import type { RemoteVmSetupStepId } from "../../../shared/types";
import { AwsDialog } from "./aws-dialog";
import { SetupSteps } from "./setup-steps";
import type { RemoteVmSetupControl } from "./use-remote-vm-setup";

export const STEP_LABEL: Record<RemoteVmSetupStepId, string> = {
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
  const { operation, live, open } = props.setup;
  if (!operation) return null;
  const failed = operation.phase === "error";
  const title = live ? "Setting up the remote VM" : failed ? "The setup stopped" : "The remote VM is ready";
  return (
    <AwsDialog
      open={open}
      title={title}
      testId="remote-vm-setup"
      dismissible={!live}
      onClose={props.setup.hide}
      description={<span data-testid="remote-vm-setup-message">{live ? "Each step shows here as it runs. Hiding this window does not stop the setup." : operation.message}</span>}
      actions={live ? (
        <Button type="button" variant="outline" size="sm" data-testid="remote-vm-setup-hide" onClick={props.setup.hide}>Hide</Button>
      ) : <>
        {failed ? <Button type="button" variant="outline" size="sm" onClick={props.setup.hide}>Close</Button> : null}
        <Button type="button" size="sm" data-testid={failed ? "remote-vm-setup-retry" : "remote-vm-setup-done"}
          onClick={failed ? props.setup.retry : props.setup.hide}>
          {failed ? "Try again" : "Done"}
        </Button>
      </>}
    >
      <SetupSteps steps={operation.steps} label={(id) => STEP_LABEL[id as RemoteVmSetupStepId]} signIn={operation}
        later="Sign in later with Finish setup in Machines" live={live} testId="remote-vm-setup" />
    </AwsDialog>
  );
}
