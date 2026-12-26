import { createHash, randomUUID } from "node:crypto";
import { MACHINE_SIGN_IN_ALIVE_MS, type MachineMaintenanceOperation, type MachineOperationProgress } from "../../shared/machineMaintenance";
import type { CloudCliKind, CloudRunWorkerSetupProgress } from "../../shared/types";
import { claudeSignInCode } from "./cloudRunClaudeAuth";
import type { MachineOperationCall } from "./machineLink/machineOperations";

/** What a sign-in needs of the link to the User's machines. */
export interface MachineSignInLink {
  operateMachine(machineId: string, operation: MachineMaintenanceOperation, call?: MachineOperationCall): Promise<unknown>;
  machineOperationInput(machineId: string, requestId: string, value: string): Promise<void>;
}

export type MachineSignInOutcome = NonNullable<CloudRunWorkerSetupProgress["signInOutcome"]>;

const CLI_NAME: Record<CloudCliKind, string> = { "codex-cli": "Codex", "claude-code": "Claude Code", "grok-cli": "Grok" };
/** Each sign-in's stage, as the setup over SSH reports it. */
export const SIGN_IN_STAGE: Record<CloudCliKind, "codex-auth" | "claude-auth" | "grok-auth"> = {
  "codex-cli": "codex-auth",
  "claude-code": "claude-auth",
  "grok-cli": "grok-auth"
};

/** Longer than the CLI's own five minutes for approving a sign-in: while its
 *  page waits for the User the machine says nothing new, so the CLI's limit,
 *  not this computer's patience, ends a sign-in nobody approved (e2e,
 *  2026-12-20: the default three minutes ended them early). */
const SIGN_IN_SILENCE_MS = 6 * 60_000;

interface LiveSignIn {
  machineId: string;
  provider: CloudCliKind;
  abort: AbortController;
  requestId?: string;
  /** The OAuth state of the page Claude gave, which its code must carry. */
  state?: string;
  submittedHash?: string;
  /** What it last showed with its page, and last: for one who joins late. */
  page?: CloudRunWorkerSetupProgress;
  last?: CloudRunWorkerSetupProgress;
  joined: Set<(step: CloudRunWorkerSetupProgress) => void>;
  ended?: Promise<MachineSignInEnd>;
}

type Publish = (progress: CloudRunWorkerSetupProgress) => void | Promise<unknown>;
type MachineSignInEnd = { outcome: MachineSignInOutcome; message: string };

/**
 * A CLI's own sign-in on one of this computer's machines, through the User's
 * server (agreement «единый механизм…», 2.4): the machine runs it and sends
 * its page and code, this computer shows them as the setup over SSH did and
 * sends Claude's code back, sealed, to that sign-in only. Each sign-in has an
 * id of its own from its first step, so Skip works while it is starting.
 */
export class MachineSignIns {
  private readonly live = new Map<string, LiveSignIn>();

  constructor(private readonly link: () => MachineSignInLink | undefined,
    private readonly openExternal?: (url: string) => void) {}

  isActive(id: string): boolean { return this.live.has(id); }

  async submit(id: string, value: string): Promise<void> {
    const signIn = this.live.get(id);
    if (!signIn || signIn.abort.signal.aborted) throw new Error("This sign-in expired or was interrupted. Start sign-in again.");
    if (signIn.provider !== "claude-code") throw new Error("This sign-in takes no code here.");
    const code = claudeSignInCode(value, signIn.state);
    const hash = createHash("sha256").update(code).digest("hex");
    if (signIn.submittedHash === hash) return;
    if (signIn.submittedHash) throw new Error("Claude is already checking the submitted code. Wait for the result.");
    const link = this.link();
    if (!signIn.requestId || !link) throw new Error("The machine is not waiting for a code yet. Wait for the sign-in page.");
    await link.machineOperationInput(signIn.machineId, signIn.requestId, code);
    signIn.submittedHash = hash;
  }

  cancel(id: string): void { this.live.get(id)?.abort.abort(); }

  /**
   * Runs the sign-in to its end. Every step goes to `publish` as the setup
   * over SSH sends it (stage, message, page, code, id); the last one says how
   * it ended. Never throws for the sign-in itself: skipped, expired or failed
   * is an outcome; only `publish` failing ends it with that error.
   *
   * A CLI has one sign-in on a machine at a time: asked for again while it
   * runs (a member's turn, during a switch in Settings), the same one is
   * shown there too, since approving either would leave the other waiting.
   */
  run(machineId: string, provider: CloudCliKind, publish: Publish): Promise<MachineSignInEnd> {
    const running = [...this.live.values()].find((item) => item.machineId === machineId && item.provider === provider && !item.abort.signal.aborted);
    if (running?.ended) return this.join(running, running.ended, publish);
    const signIn: LiveSignIn = { machineId, provider, abort: new AbortController(), joined: new Set() };
    return signIn.ended = this.start(signIn, publish);
  }

  private async join(signIn: LiveSignIn, ended: Promise<MachineSignInEnd>, publish: Publish): Promise<MachineSignInEnd> {
    let published: Promise<unknown> = Promise.resolve();
    let failed = false;
    const show = (step: CloudRunWorkerSetupProgress): void => { published = published.then(() => publish(step)).catch(() => { failed = true; }); };
    if (signIn.page) show(signIn.page);
    if (signIn.last && signIn.last !== signIn.page) show(signIn.last);
    signIn.joined.add(show);
    const end = await ended;
    await published;
    if (failed) throw notSaved(CLI_NAME[signIn.provider]);
    return end;
  }

  private async start(signIn: LiveSignIn, publish: Publish): Promise<MachineSignInEnd> {
    const { machineId, provider } = signIn;
    const name = CLI_NAME[provider];
    const stage = SIGN_IN_STAGE[provider];
    const id = randomUUID();
    this.live.set(id, signIn);
    let published: Promise<unknown> = Promise.resolve();
    let publishError: unknown;
    let opened = false;
    let lastShown = "";
    const say = (message: string, extra: Partial<CloudRunWorkerSetupProgress> = {}): void => {
      const step: CloudRunWorkerSetupProgress = { stage, message, authProvider: provider, authRequestId: id, ...extra };
      signIn.last = step;
      if (step.authUrl) signIn.page = step;
      for (const show of signIn.joined) show(step);
      published = published.then(() => publish(step))
        .catch((error: unknown) => { publishError ??= error; signIn.abort.abort(); });
    };
    const finish = async (ended: MachineSignInEnd): Promise<MachineSignInEnd> => {
      say(ended.message, { signInOutcome: ended.outcome });
      await published;
      if (publishError) throw notSaved(name);
      return ended;
    };
    try {
      say(`Starting the ${name} sign-in…`);
      const link = this.link();
      if (!link) throw new Error("The connection to the server has not started yet. Try again in a minute.");
      await link.operateMachine(machineId, { op: "sign-in", provider }, {
        signal: signIn.abort.signal,
        aliveEveryMs: MACHINE_SIGN_IN_ALIVE_MS,
        silenceMs: SIGN_IN_SILENCE_MS,
        onRequest: (requestId) => { signIn.requestId = requestId; },
        onProgress: (progress) => {
          const page = signInPage(progress);
          if (!page) {
            if (progress.message) say(progress.message);
            return;
          }
          if (provider === "claude-code") signIn.state = page.searchParams.get("state") ?? undefined;
          const shown = `${page.href}\n${progress.interaction?.code ?? ""}\n${progress.message ?? ""}`;
          if (shown === lastShown) return;
          lastShown = shown;
          say(progress.message ?? `Approve the ${name} sign-in.`, {
            authUrl: page.href, ...(progress.interaction?.code ? { authCode: progress.interaction.code } : {})
          });
          // Opened here once it is on screen, as the setup over SSH did.
          if (!opened) {
            opened = true;
            published = published.then(() => {
              if (!signIn.abort.signal.aborted) { try { this.openExternal?.(page.href); } catch { /* the dialog can open it */ } }
            });
          }
        }
      });
      await published;
      if (publishError) throw publishError;
      return await finish({ outcome: "completed", message: `${name} sign-in completed.` });
    } catch (error) {
      await published;
      if (publishError) throw notSaved(name);
      const reason = error instanceof Error ? error.message : String(error);
      const outcome: MachineSignInOutcome = signIn.abort.signal.aborted ? "skipped"
        : /within 5 minutes|timed out/i.test(reason) ? "expired" : "failed";
      return await finish({
        outcome,
        message: outcome === "skipped" ? `${name} sign-in skipped.` : outcome === "expired" ? `${name} sign-in was not approved within 5 minutes.` : reason
      });
    } finally {
      this.live.delete(id);
    }
  }
}

function notSaved(name: string): Error {
  return new Error(`The app could not save the ${name} sign-in step. Start it again.`);
}

/** The page a step asks the User to open: https only, without credentials in
 *  it, since this computer opens it in her browser. */
function signInPage(progress: MachineOperationProgress): URL | undefined {
  const url = progress.interaction?.url;
  if (typeof url !== "string" || url.length > 4096) return undefined;
  try {
    const page = new URL(url);
    if (page.protocol !== "https:" || page.username || page.password) return undefined;
    return page;
  } catch {
    return undefined;
  }
}
