import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { runCommand } from "../../command";
import { acpErrorText } from "../acp/acpProtocol";
import { asRecord } from "../runs/records";
import { GROK_INITIALIZE_META } from "./grokAcpEvents";
import { grokLaunchArgs } from "./grokLaunch";

/** Grok answered the request with an error, in its own words. */
export class GrokBillingError extends Error {}

/**
 * The account's plan usage as Grok's own `/usage` reads it: `x.ai/billing`
 * asked of a short-lived `grok agent stdio` (initialize, then the request;
 * no session, no model call; about a second on grok 1.0.104). Resolves with
 * Grok's answer; rejects with its error as a GrokBillingError, or when the
 * process ends or the time runs out first. The process (and whatever it
 * started) is stopped once the answer is in.
 */
export async function readGrokBilling(executable: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<unknown> {
  const input = new PassThrough();
  const stop = new AbortController();
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let buffer = "";
  const onStdout = (chunk: string): void => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let message: Record<string, unknown> | undefined;
      try { message = asRecord(JSON.parse(line)); } catch { continue; }
      const waiting = typeof message?.id === "number" ? pending.get(message.id) : undefined;
      if (!message || !waiting || typeof message.method === "string") continue;
      pending.delete(message.id as number);
      const error = asRecord(message.error);
      if (error) waiting.reject(new GrokBillingError(acpErrorText(error) ?? "Grok refused the request."));
      else waiting.resolve(message.result);
    }
  };
  const run = runCommand(executable, grokLaunchArgs(), {
    cwd: tmpdir(), env, inputStream: input, onStdout, signal: stop.signal, timeoutMs, killProcessGroup: true, killGroupOnExit: true
  });
  const ended = run.then(
    () => { throw new Error("Grok ended before it answered."); },
    (error: unknown) => { throw error instanceof Error ? error : new Error(String(error)); }
  );
  ended.catch(() => undefined);
  let nextId = 0;
  const request = (method: string, params: object): Promise<unknown> => {
    const id = ++nextId;
    const answer = new Promise<unknown>((resolve, reject) => pending.set(id, { resolve, reject }));
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return Promise.race([answer, ended]);
  };
  try {
    await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "AccordAgents", version: "1" },
      _meta: GROK_INITIALIZE_META
    });
    return await request("_x.ai/billing", {});
  } finally {
    input.end();
    stop.abort();
  }
}
