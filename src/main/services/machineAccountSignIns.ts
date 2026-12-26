import { randomUUID } from "node:crypto";
import { signInSignsOutFirst } from "../../shared/machineAccounts";
import type { CloudRunWorkerDoctorReport, MachineAccountSignIn, MachineAccountSignInRequest } from "../../shared/types";
import type { MachineSignIns } from "./machineSignIns";

export interface MachineAccountSignInsDeps {
  signIns: Pick<MachineSignIns, "run">;
  /** The machine's checks, which say the account each CLI is on. */
  checks: (machineId: string) => Promise<CloudRunWorkerDoctorReport>;
  publish: (signIn: MachineAccountSignIn) => void;
  /** Told once a machine's accounts may have changed. */
  onChanged?: (machineId: string) => void;
  now?: () => number;
}

/**
 * Signing a CLI on a machine in to another account, or to its first one,
 * from the machine's page: the CLI's own sign-in through the User's server
 * (machineSignIns.ts), then the machine's checks, since only they say which
 * account it is on now. One runs per machine; it goes on when its page is
 * closed, and its last state is kept for a page opened again.
 */
export class MachineAccountSignIns {
  private readonly last = new Map<string, MachineAccountSignIn>();

  constructor(private readonly deps: MachineAccountSignInsDeps) {}

  /** The last one of each machine in this run of the app. */
  list(): MachineAccountSignIn[] { return [...this.last.values()]; }

  /** Starts one; the one that runs on the machine already when there is one. */
  start(request: MachineAccountSignInRequest): MachineAccountSignIn {
    const current = this.last.get(request.machineId);
    if (current && current.phase !== "ended") return current;
    const signIn: MachineAccountSignIn = { ...request, id: randomUUID(), phase: "running", message: "Preparing the sign-in…" };
    this.save(signIn);
    void this.run(signIn);
    return signIn;
  }

  private async run(first: MachineAccountSignIn): Promise<void> {
    const { machineId, provider } = first;
    let signIn = first;
    const change = (next: Partial<MachineAccountSignIn>): void => { signIn = { ...signIn, ...next }; this.save(signIn); };
    const ended = await this.deps.signIns.run(machineId, provider, (step) => {
      change({
        message: step.message, authRequestId: step.authRequestId,
        // A step without the page (Claude's code being checked) keeps it on screen.
        ...(step.authUrl ? { authUrl: step.authUrl, authCode: step.authCode } : {})
      });
    }).catch((error: unknown) => ({ outcome: "failed" as const, message: errorText(error) }));
    const result = { outcome: ended.outcome, message: withoutSetupWords(ended.message) };
    const end = (checked: Pick<MachineAccountSignIn, "report" | "checkError"> = {}): void =>
      change({ ...result, ...checked, phase: "ended", endedAt: (this.deps.now ?? Date.now)() });
    // A cancelled sign-in leaves the account of Claude Code and Grok as it
    // was: nobody waits for the checks, which still say so when the CLI had
    // finished it just before.
    if (ended.outcome === "skipped" && !signInSignsOutFirst(provider)) end();
    else change({ phase: "checking", message: "Checking the account…" });
    this.deps.onChanged?.(machineId);
    const checked = await this.deps.checks(machineId).then((report) => ({ report }), (error: unknown) => ({ checkError: errorText(error) }));
    // Another one was started on the machine meanwhile: its own end says more.
    if (this.last.get(machineId)?.id === first.id) end(checked);
  }

  private save(signIn: MachineAccountSignIn): void {
    this.last.set(signIn.machineId, signIn);
    this.deps.publish(signIn);
  }
}

/** A setup's words for how a sign-in failed, in a window that names the CLI in
 *  its title and is no part of a setup, so "start setup again" is not what to do. */
function withoutSetupWords(message: string): string {
  return message.replace(/\s*Start setup again[^.]*\./i, "").replace(/^(Claude Code|Claude|Codex|Grok) sign-in /, "The sign-in ").trim() || message;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
