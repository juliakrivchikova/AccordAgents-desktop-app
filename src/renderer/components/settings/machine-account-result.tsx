import { Button } from "@/components/ui/button";
import { CLOUD_CLI_NAME, type MachineAccountEnding } from "../../../shared/machineAccounts";
import type { CloudCliKind } from "../../../shared/types";
import { AwsDialog } from "./aws-dialog";
import { machineSignInTitle, type MachinePlace } from "./machine-sign-in-dialog";

/** The provider as its own sign-in page calls itself. */
const PAGE_NAME: Record<CloudCliKind, string> = { "claude-code": "Claude", "codex-cli": "Codex", "grok-cli": "Grok" };

/** How a sign-in on a machine ended: which account it is on now, or why
 *  nothing changed, with another try. */
export function MachineAccountResultDialog(props: {
  open: boolean;
  provider: CloudCliKind;
  place: MachinePlace;
  /** There was an account to switch from. */
  switching: boolean;
  ending: Exclude<MachineAccountEnding, { kind: "silent" }>;
  onRetry: () => void;
  onClose: () => void;
}): JSX.Element {
  const { ending, provider, place } = props;
  const done = ending.kind === "switched" || ending.kind === "finished";
  const { title, description } = resultText(ending, provider, place, props.switching);
  return (
    <AwsDialog open={props.open} title={title} description={description} testId="machine-account-result" onClose={props.onClose}
      actions={done ? <Button type="button" size="sm" data-testid="machine-account-done" onClick={props.onClose}>Done</Button> : <>
        <Button type="button" variant="outline" size="sm" onClick={props.onClose}>Close</Button>
        <Button type="button" size="sm" data-testid="machine-account-retry" onClick={props.onRetry}>Try again</Button>
      </>}>
      {"reason" in ending ? <div className="gen-row-error" role="alert">{ending.reason}</div> : null}
    </AwsDialog>
  );
}

function resultText(ending: Exclude<MachineAccountEnding, { kind: "silent" }>, provider: CloudCliKind, place: MachinePlace, switching: boolean): { title: string; description: string } {
  const name = CLOUD_CLI_NAME[provider];
  const used = `${name} members on the ${place} use it from their next turn.`;
  switch (ending.kind) {
    case "switched": return { title: `${name} account switched`, description: `Signed in as ${ending.email}. ${used}` };
    case "finished": return { title: `${name} sign-in finished`,
      description: `${ending.email ? `Signed in as ${ending.email}.` : `${name} is signed in with the account approved in the browser.`} ${used}` };
    case "same": return { title: "The account is the same",
      description: `The browser approved ${ending.email} again, the account it is signed in to. To choose another one, sign out on the ${PAGE_NAME[provider]} page first, or copy the link and open it in a private window.` };
    case "kept": return { title: machineSignInTitle(provider, place, switching), description: `${ending.email ?? "The account from before"} is still signed in.` };
    case "signed-out": return { title: machineSignInTitle(provider, place, switching),
      description: `${name} is signed out on the ${place}. ${name} members there cannot work until it is signed in.` };
    case "unknown": return { title: machineSignInTitle(provider, place, switching), description: `The account on the ${place} could not be checked.` };
  }
}
