import { Fragment, useState } from "react";
import { Delayed } from "@/components/ui/delayed";
import { CLOUD_CLI_NAME, machineAccountEnding, machineAccounts, signInSignsOutFirst, type MachineAccount } from "../../../shared/machineAccounts";
import type { CloudCliKind, CloudRunWorkerDoctorReport, MachineAccountSignIn, MachineAccountState } from "../../../shared/types";
import { AwsConfirmDialog, AwsWaiting } from "./aws-dialog";
import { Card, Row } from "./aws-row";
import { MachineAccountResultDialog } from "./machine-account-result";
import { MachineSignInDialog, machineSignInTitle, type MachinePlace } from "./machine-sign-in-dialog";
import { useMachineAccountSignIn } from "./use-machine-account-sign-in";

/**
 * Settings → Machines → a machine → Accounts: the account of each CLI
 * installed there, and its own sign-in to switch it. The rows follow the
 * machine's checks, which every sign-in ends with.
 */
export function MachineAccountsSection(props: {
  machineId: string | undefined;
  place: MachinePlace;
  report: CloudRunWorkerDoctorReport | undefined;
  /** Why there are no checks, when they failed. */
  error?: string;
  /** The machine is connected. */
  connected: boolean;
  /** A setup there installs and signs in by itself. */
  locked?: boolean;
}): JSX.Element | null {
  const { report, place } = props;
  const control = useMachineAccountSignIn(props.machineId);
  const [confirming, setConfirming] = useState<MachineAccount>();
  const { signIn } = control;
  const accounts = report ? machineAccounts(report) : [];
  const problem = accounts.length ? undefined : props.error ?? report?.checks.find((check) => check.id === "connect" && check.status === "fail")?.detail;
  // Nothing to show: no agent is installed there, or it is not connected.
  if (!accounts.length && !problem && (report || !props.connected)) return null;
  const start = (provider: CloudCliKind, from: MachineAccountState): void => {
    setConfirming(undefined);
    void control.start(provider, from);
  };
  const ending = signIn?.phase === "ended" ? machineAccountEnding(signIn) : undefined;
  const disabled = !props.connected || !props.machineId || Boolean(props.locked) || Boolean(signIn && signIn.phase !== "ended");
  return (
    <>
      <Card title="Accounts" testId="machine-accounts">
        {accounts.length ? accounts.map((item, index) => {
          const account = duringSignIn(item, signIn);
          const name = CLOUD_CLI_NAME[account.provider];
          return (
            <Fragment key={account.provider}>
              {index ? <div className="gen-card-divider" /> : null}
              <Row testId={`machine-account-${account.provider}`} title={name}
                desc={account.signedIn ? account.byKey ?? (account.email ? `Signed in as ${account.email}` : "Signed in") : undefined}
                error={control.error?.provider === account.provider ? control.error.message
                  : account.signedIn ? undefined : `Not signed in: ${name} members cannot run on the ${place}.`}
                action={account.byKey ? undefined : {
                  label: account.signedIn ? "Switch account…" : "Sign in…",
                  ariaLabel: account.signedIn ? `Switch account for ${name}` : `Sign in to ${name}`,
                  testId: `machine-account-${account.provider}-action`, disabled,
                  onClick: () => {
                    if (account.signedIn && signInSignsOutFirst(account.provider)) setConfirming(account);
                    else start(account.provider, stateOf(account));
                  }
                }} />
            </Fragment>
          );
        }) : <Row title={problem ? "Checks" : <Delayed><AwsWaiting>Checking the accounts…</AwsWaiting></Delayed>} error={problem} />}
      </Card>
      {confirming ? <AwsConfirmDialog open title={`${machineSignInTitle(confirming.provider, place, true)}?`} testId="machine-account-confirm"
        description={`As with codex login, ${confirming.email ?? "the account signed in now"} is signed out as soon as the new sign-in starts. ${CLOUD_CLI_NAME[confirming.provider]} members on the ${place} cannot work until it is finished.`}
        confirmLabel="Sign out and continue" onConfirm={() => start(confirming.provider, stateOf(confirming))} onClose={() => setConfirming(undefined)} /> : null}
      {signIn && signIn.phase !== "ended" ? <MachineSignInDialog key={signIn.id} open={control.open} provider={signIn.provider} place={place}
        switchingFrom={signIn.from.signedIn ? signIn.from : undefined} prompt={signIn} checking={signIn.phase === "checking"}
        onClose={signIn.phase === "checking" ? control.close : undefined} /> : null}
      {signIn && ending && ending.kind !== "silent" ? <MachineAccountResultDialog open={control.open} provider={signIn.provider} place={place}
        switching={signIn.from.signedIn} ending={ending} onRetry={() => start(signIn.provider, signIn.from)} onClose={control.close} /> : null}
    </>
  );
}

/** A CLI that signs out first is signed out from the moment its page is there. */
function duringSignIn(account: MachineAccount, signIn: MachineAccountSignIn | undefined): MachineAccount {
  const out = signIn && signIn.phase !== "ended" && signIn.provider === account.provider && signIn.authUrl && signInSignsOutFirst(account.provider);
  return out ? { provider: account.provider, signedIn: false } : account;
}

function stateOf(account: MachineAccount): MachineAccountState {
  return { signedIn: account.signedIn, ...(account.email ? { email: account.email } : {}) };
}
