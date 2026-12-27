import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { runCommand } from "../../command";
import { acpErrorText } from "../acp/acpProtocol";
import { asRecord, lineSplitter, parseJsonRecord } from "../runs/records";
import { GROK_INITIALIZE_META } from "./grokAcpEvents";
import { grokLaunchArgs } from "./grokLaunch";

/** Grok answered the request with an error, in its own words. */
export class GrokBillingError extends Error {}

/** The account's plan usage as Grok's own `/usage` reads it. */
export function readGrokBilling(executable: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<unknown> {
  return askGrok("_x.ai/billing", executable, env, timeoutMs);
}

/** The account Grok is signed in to (`{ methodId, email, … }`, all null when
 *  it is signed out; grok 1.0.116). */
export function readGrokAccount(executable: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<unknown> {
  return askGrok("_x.ai/auth/info", executable, env, timeoutMs);
}

/**
 * One question about the account, asked of a short-lived `grok agent stdio`
 * (initialize, then the request; no session, no model call; about a second
 * on grok 1.0.104). Resolves with Grok's answer; rejects with its error as a
 * GrokBillingError, or when the process ends or the time runs out first. The
 * process (and whatever it started) is stopped once the answer is in. `env`
 * is its whole environment.
 */
async function askGrok(question: "_x.ai/billing" | "_x.ai/auth/info", executable: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<unknown> {
  const input = new PassThrough();
  const stop = new AbortController();
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const onStdout = lineSplitter((line) => {
    const message = parseJsonRecord(line);
    const waiting = typeof message?.id === "number" ? pending.get(message.id) : undefined;
    if (!message || !waiting || typeof message.method === "string") return;
    pending.delete(message.id as number);
    const error = asRecord(message.error);
    if (error) waiting.reject(new GrokBillingError(acpErrorText(error) ?? "Grok refused the request."));
    else waiting.resolve(message.result);
  });
  const run = runCommand(executable, grokLaunchArgs(), {
    cwd: tmpdir(), env, exactEnv: true, inputStream: input, onStdout, signal: stop.signal, timeoutMs, killProcessGroup: true, killGroupOnExit: true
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
    return await request(question, {});
  } finally {
    input.end();
    stop.abort();
  }
}
