import { asRecord } from "./records";

/** How a JSON-RPC process answered a request (or why it never will). */
export type RpcAnswer = { ok: true; result: unknown } | { ok: false; error: Error };

export interface RpcSendOptions {
  timeoutMs?: number;
  /** Instead of failing the request alone when `timeoutMs` passes (a one-off server closes). */
  onTimeout?: () => void;
  /** Told the outcome before the caller, as the answer is read and before what the process sends after it. */
  onAnswer?: (answer: RpcAnswer) => void;
  /** The request reached the process (a broken pipe, its process gone, never does). */
  onWritten?: () => void;
}

/** The requests a CLI's JSON-RPC process (Codex app-server, an ACP agent) has not answered yet. */
export class RpcRequests {
  private nextId = 1;
  private readonly waiting = new Map<number, { method: string; settle: (answer: RpcAnswer) => void }>();

  constructor(
    /** Writes one message line; fails when the process cannot take it. */
    private readonly write: (message: Record<string, unknown>) => Promise<void>,
    /** The error an answer carrying `error` fails with; `timeoutPrefix` starts the timeout's. */
    private readonly failure: (error: Record<string, unknown>, method: string) => Error,
    private readonly timeoutPrefix = (): string => ""
  ) {}

  /** The id the next request gets. */
  get nextRequestId(): number {
    return this.nextId;
  }

  send(method: string, params: unknown, options: RpcSendOptions = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const settle = (answer: RpcAnswer): void => {
        if (!this.waiting.delete(id)) return;
        clearTimeout(timer);
        options.onAnswer?.(answer);
        if (answer.ok) resolve(answer.result);
        else reject(answer.error);
      };
      this.waiting.set(id, { method, settle });
      if (options.timeoutMs && options.timeoutMs > 0) {
        const timeoutMs = options.timeoutMs;
        timer = setTimeout(() => options.onTimeout ? options.onTimeout() : settle({ ok: false, error: new Error(`${this.timeoutPrefix()}${method} timed out after ${timeoutMs}ms`) }), timeoutMs);
        timer.unref();
      }
      this.write({ method, id, params }).then(() => options.onWritten?.(), (error: unknown) => {
        settle({ ok: false, error: error instanceof Error ? error : new Error(String(error)) });
      });
    });
  }

  /** The process's answer `record` settles its request; false when no request waits for it. */
  answer(record: Record<string, unknown>): boolean {
    const id = typeof record.id === "number" ? record.id : Number(record.id);
    const request = this.waiting.get(id);
    if (!request) return false;
    const error = asRecord(record.error);
    request.settle(error ? { ok: false, error: this.failure(error, request.method) } : { ok: true, result: record.result });
    return true;
  }

  /** Whether request `id` still waits. */
  waits(id: number): boolean {
    return this.waiting.has(id);
  }

  /** Whether a `method` request waits for its answer. */
  waitsFor(method: string): boolean {
    return [...this.waiting.values()].some((request) => request.method === method);
  }

  /** The process can no longer answer: every waiting request fails with `error`. */
  failAll(error: Error): void {
    for (const request of this.waiting.values()) request.settle({ ok: false, error });
  }
}
