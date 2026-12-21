import type { MachineLinkMessage, MachineScriptsOperation, MachineScriptsRequestBody } from "../../shared/machineLink";

/** How far the desktop's clock may be ahead of this machine's when it dates a request. */
const SCRIPTS_REQUEST_CLOCK_SKEW_MS = 30_000;

const changesScripts = (operation: MachineScriptsOperation): boolean => operation.op !== "list" && operation.op !== "revision" && operation.op !== "runs";

interface ScriptRequestsDeps {
  scripts?: { handle(operation: MachineScriptsOperation): Promise<unknown> };
  instanceId: string;
  now: () => Date;
  /** The machine is stopping after being idle: no change starts. */
  stopping: () => boolean;
  /** Why no change starts now otherwise: a release of its program on trial
   *  runs no task and keeps nothing a rollback would lose (2.6). */
  changeRefused?: () => string | undefined;
  send(reply: MachineLinkMessage, to?: string): Promise<void>;
}

/** The desktop's requests on this machine's scheduled scripts (MachineHostService). */
export class MachineScriptRequests {
  /** Script operations run one at a time, in order, off the inbound chain. */
  queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ScriptRequestsDeps) {}

  /** One desktop request on this machine's scripts, always answered. A
   *  request made for an earlier run of this runtime is refused, so a frame
   *  kept and replayed after a restart changes nothing. */
  answer(body: MachineScriptsRequestBody, replyTo: string | undefined): void {
    const fail = (error: string): MachineLinkMessage => ({ type: "machine.scripts.result", requestId: body.requestId, ok: false, error });
    const answer = async (): Promise<void> => {
      const scripts = this.deps.scripts;
      const expiresAt = typeof body.expiresAt === "string" ? Date.parse(body.expiresAt) : Number.NaN;
      let reply: MachineLinkMessage;
      const refused = changesScripts(body.operation) ? this.deps.changeRefused?.() : undefined;
      if (!scripts) {
        reply = fail("This machine runtime does not host scheduled tasks; upgrade it.");
      } else if (body.instanceId !== this.deps.instanceId) {
        reply = fail("The machine restarted since this was asked; try again.");
      } else if (!Number.isFinite(expiresAt) || this.deps.now().getTime() > expiresAt + SCRIPTS_REQUEST_CLOCK_SKEW_MS) {
        // The desktop has stopped waiting for it: doing it now would be a
        // change the User was told did not happen.
        reply = fail("This request is too old; nothing was changed.");
      } else if (changesScripts(body.operation) && this.deps.stopping()) {
        reply = fail("The machine is stopping after being idle; try again when it is awake.");
      } else if (refused) {
        reply = fail(refused);
      } else {
        try {
          reply = { type: "machine.scripts.result", requestId: body.requestId, ok: true, result: await scripts.handle(body.operation) };
        } catch (error) {
          reply = fail(error instanceof Error ? error.message : String(error));
        }
      }
      await this.deps.send(reply, replyTo).catch(() => undefined);
    };
    if (!changesScripts(body.operation)) {
      // Reads need no order.
      void answer().catch(() => undefined);
      return;
    }
    const run = this.queue.then(answer);
    this.queue = run.catch(() => undefined);
  }
}
