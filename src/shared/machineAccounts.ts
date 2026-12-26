import type { CloudCliKind, CloudRunWorkerCheckId, CloudRunWorkerDoctorReport, MachineAccountSignIn, MachineAccountState } from "./types";

export const CLOUD_CLI_NAME: Record<CloudCliKind, string> = { "claude-code": "Claude Code", "codex-cli": "Codex", "grok-cli": "Grok" };

const CLI_CHECKS: ReadonlyArray<{ provider: CloudCliKind; installed: CloudRunWorkerCheckId; signedIn: CloudRunWorkerCheckId }> = [
  { provider: "claude-code", installed: "claude", signedIn: "claude-auth" },
  { provider: "codex-cli", installed: "codex", signedIn: "codex-auth" },
  { provider: "grok-cli", installed: "grok", signedIn: "grok-auth" }
];

export interface MachineAccount extends MachineAccountState {
  provider: CloudCliKind;
  /** Signed in by a key among the members' variables, said in words: there is
   *  no account to switch. */
  byKey?: string;
}

/** The accounts of the CLIs installed on a machine, from its checks. */
export function machineAccounts(report: CloudRunWorkerDoctorReport): MachineAccount[] {
  const check = (id: CloudRunWorkerCheckId) => report.checks.find((item) => item.id === id);
  return CLI_CHECKS.flatMap(({ provider, installed, signedIn }) => {
    const auth = check(signedIn);
    if (!auth || check(installed)?.status !== "pass") return [];
    const passed = auth.status === "pass";
    return [{
      provider, signedIn: passed,
      ...(passed && auth.account ? { email: auth.account } : {}),
      ...(passed && auth.detail ? { byKey: auth.detail } : {})
    }];
  });
}

/** `codex login` signs the account out as it starts; Claude Code and Grok
 *  keep theirs until the new sign-in is finished. */
export function signInSignsOutFirst(provider: CloudCliKind): boolean {
  return provider === "codex-cli";
}

/** What a sign-in's end leaves to say about the machine's account. */
export type MachineAccountEnding =
  /** Nothing: its row says it all. */
  | { kind: "silent" }
  | { kind: "switched"; email: string }
  /** Signed in, but not known whether to another account. */
  | { kind: "finished"; email?: string }
  | { kind: "same"; email: string }
  | { kind: "kept"; email?: string; reason: string }
  | { kind: "signed-out"; reason: string }
  | { kind: "unknown"; reason: string };

export function machineAccountEnding(signIn: MachineAccountSignIn): MachineAccountEnding {
  const { from, outcome, provider, report } = signIn;
  const cancelled = outcome === "skipped";
  const after = report ? machineAccounts(report).find((account) => account.provider === provider) : undefined;
  if (outcome === "completed") {
    if (after && !after.signedIn) return { kind: "signed-out", reason: `The sign-in finished, but ${CLOUD_CLI_NAME[provider]} on the machine says it is not signed in.` };
    // The first account of a CLI: there was nothing to switch from.
    if (!from.signedIn) return { kind: "silent" };
    if (!after?.email || !from.email) return { kind: "finished", ...(after?.email ? { email: after.email } : {}) };
    return sameEmail(after.email, from.email) ? { kind: "same", email: after.email } : { kind: "switched", email: after.email };
  }
  // Cancelled, but the CLI had finished it just before.
  if (cancelled && after?.email && from.email && !sameEmail(after.email, from.email)) return { kind: "switched", email: after.email };
  const reason = cancelled ? "The sign-in was cancelled." : signIn.message;
  if (!after) {
    if (cancelled && !(from.signedIn && signInSignsOutFirst(provider))) return { kind: "silent" };
    return { kind: "unknown", reason: signIn.checkError && signIn.checkError !== reason ? `${reason} ${signIn.checkError}` : reason };
  }
  if (after.signedIn) return cancelled || !from.signedIn ? { kind: "silent" } : { kind: "kept", reason, ...(after.email ? { email: after.email } : {}) };
  return cancelled && !from.signedIn ? { kind: "silent" } : { kind: "signed-out", reason };
}

/** The machine's checks once a sign-in ended: its own, or, when they failed,
 *  the ones before with what its end says by itself. Nothing when it changed
 *  nothing. */
export function reportAfterSignIn(before: CloudRunWorkerDoctorReport | undefined, signIn: MachineAccountSignIn): CloudRunWorkerDoctorReport | undefined {
  if (signIn.report) return signIn.report;
  const signedIn = signIn.outcome === "completed" ? true : signInSignsOutFirst(signIn.provider) && signIn.authUrl ? false : undefined;
  if (!before || signedIn === undefined) return undefined;
  const id = CLI_CHECKS.find((cli) => cli.provider === signIn.provider)?.signedIn;
  return { ...before, checks: before.checks.map((check) => check.id === id ? { id: check.id, label: check.label, status: signedIn ? "pass" : "warn", fixable: check.fixable } : check) };
}

function sameEmail(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
