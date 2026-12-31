import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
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
  useLocale();
  const { ending, provider, place } = props;
  const done = ending.kind === "switched" || ending.kind === "finished";
  const { title, description } = resultText(ending, provider, place, props.switching);
  return (
    <AwsDialog open={props.open} title={title} description={description} testId="machine-account-result" onClose={props.onClose}
      actions={done ? <Button type="button" size="sm" data-testid="machine-account-done" onClick={props.onClose}>{t("Done")}</Button> : <>
        <Button type="button" variant="outline" size="sm" onClick={props.onClose}>{t("Close")}</Button>
        <Button type="button" size="sm" data-testid="machine-account-retry" onClick={props.onRetry}>{t("Try again")}</Button>
      </>}>
      {"reason" in ending ? <div className="gen-row-error" role="alert">{tMessage(ending.reason)}</div> : null}
    </AwsDialog>
  );
}

function resultText(ending: Exclude<MachineAccountEnding, { kind: "silent" }>, provider: CloudCliKind, place: MachinePlace, switching: boolean): { title: string; description: string } {
  const name = CLOUD_CLI_NAME[provider];
  const placeName = t(place);
  switch (ending.kind) {
    case "switched":
      return {
        title: t("{name} account switched", { name }),
        description: t("Signed in as {email}. {name} members on the {place} use it from their next turn.", { email: ending.email, name, place: placeName })
      };
    case "finished":
      return {
        title: t("{name} sign-in finished", { name }),
        description: ending.email
          ? t("Signed in as {email}. {name} members on the {place} use it from their next turn.", { email: ending.email, name, place: placeName })
          : t("{name} is signed in with the account approved in the browser. {name} members on the {place} use it from their next turn.", { name, place: placeName })
      };
    case "same":
      return {
        title: t("The account is the same"),
        description: t("The browser approved {email} again, the account it is signed in to. To choose another one, sign out on the {page} page first, or copy the link and open it in a private window.", {
          email: ending.email,
          page: PAGE_NAME[provider]
        })
      };
    case "kept":
      return {
        title: machineSignInTitle(provider, place, switching),
        description: t("{account} is still signed in.", { account: ending.email ?? t("The account from before") })
      };
    case "signed-out":
      return {
        title: machineSignInTitle(provider, place, switching),
        description: t("{name} is signed out on the {place}. {name} members there cannot work until it is signed in.", { name, place: placeName })
      };
    case "unknown":
      return {
        title: machineSignInTitle(provider, place, switching),
        description: t("The account on the {place} could not be checked.", { place: placeName })
      };
  }
}
