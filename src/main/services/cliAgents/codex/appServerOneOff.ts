import { spawnCommand } from "../../command";
import { errorText } from "../runs/outputText";
import { lineSplitter, parseJsonRecord, stringField } from "../runs/records";
import { RpcRequests } from "../runs/rpcRequests";
import { codexAppServerMessageKind } from "./appServerErrors";

/** A short-lived `codex app-server` asked a few questions: its model list,
 *  the User's threads. Not a member's process: it runs no turn. */
export interface CodexAppServerOneOff {
  request: (method: string, params: unknown) => Promise<unknown>;
  /** What the server wrote to stderr, as ": …" for the end of an error (empty
   *  when it wrote nothing). */
  stderrNote: () => string;
}

export interface CodexAppServerOneOffLaunch {
  executable: string;
  env: NodeJS.ProcessEnv;
  /** Names it in its errors ("codex app-server model probe timed out"). */
  purpose: string;
  /** For the whole job, from the start of the process. */
  timeoutMs: number;
}

export interface CodexReadConnection extends CodexAppServerOneOff {
  readonly closed: boolean;
  close(cause?: Error): void;
}

/** Starts `codex app-server`, initializes it, runs `job` with it and stops it,
 *  whatever the job ends with. */
export async function withCodexAppServerOneOff<T>(
  launch: CodexAppServerOneOffLaunch,
  job: (server: CodexAppServerOneOff) => Promise<T>
): Promise<T> {
  const connection = openCodexReadConnection(launch);
  const timeout = setTimeout(() => connection.close(new Error(`codex app-server ${launch.purpose} timed out${connection.stderrNote()}`)), launch.timeoutMs);
  try {
    await connection.ready;
    return await job(connection);
  } finally {
    clearTimeout(timeout);
    connection.close();
  }
}

/** A control-only connection. The owner releases it on idle, sign-in change and shutdown.
 *  `accountUpdated`: Codex's `account/updated` outside an `account/read` (it
 *  may still be the same sign-in; the owner checks). */
export function openCodexReadConnection(launch: CodexAppServerOneOffLaunch, accountUpdated?: (params: unknown) => void): CodexReadConnection & { ready: Promise<void> } {
  const child = spawnCommand(launch.executable, ["app-server", "--listen", "stdio://"], {
    env: launch.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  let stderr = "";
  let closed = false;
  const writeServerMessage = (message: Record<string, unknown>): Promise<void> => closed || child.exitCode !== null || child.killed
    ? Promise.reject(new Error("codex app-server process is not running"))
    : new Promise<void>((resolve, reject) => child.stdin.write(`${JSON.stringify(message)}\n`, (error) => error ? reject(error) : resolve()));
  const requests = new RpcRequests(writeServerMessage, (error, method) => new Error(stringField(error, "message") ?? `${method} failed`));
  const stderrNote = (): string => stderr.trim() ? `: ${errorText(stderr)}` : "";

  const cleanup = (cause?: Error): void => {
    if (closed) {
      return;
    }
    closed = true;
    const error = cause ?? new Error(`codex app-server ${launch.purpose} ended before receiving a response${stderrNote()}`);
    requests.failAll(error);
    if (!child.killed && child.exitCode === null) {
      child.kill("SIGTERM");
    }
  };

  const request = (method: string, params: unknown): Promise<unknown> => requests.send(method, params, {
    timeoutMs: launch.timeoutMs,
    onTimeout: () => cleanup(new Error(`codex app-server ${method} timed out`))
  });

  // It asks the client back only for the time and, against its contract, for
  // ChatGPT tokens: never given, Codex signs in on its own.
  const answerServerRequest = (record: Record<string, unknown>): void => {
    const id = typeof record.id === "string" || typeof record.id === "number" ? record.id : undefined;
    const method = stringField(record, "method");
    if (id === undefined || !method) {
      return;
    }
    if (method === "currentTime/read") {
      void writeServerMessage({ id, result: { currentTimeAt: Math.floor(Date.now() / 1_000) } }).catch(cleanup);
      return;
    }
    const message = method === "account/chatgptAuthTokens/refresh"
      ? "AccordAgents uses Codex CLI-managed authentication here and never supplies external ChatGPT tokens. A refresh callback indicates an unsupported authentication contract."
      : `AccordAgents does not support the Codex client request ${method} here.`;
    void writeServerMessage({ id, error: { code: -32601, message } }).catch(cleanup);
  };

  child.stdout.on("data", lineSplitter((line) => {
    const record = parseJsonRecord(line);
    if (!record) return; // Non-JSON status output.
    const kind = codexAppServerMessageKind(record);
    if (kind === "server-request") {
      answerServerRequest(record);
    } else if (kind === "response") {
      requests.answer(record);
    } else if (record.method === "account/updated" && !requests.waitsFor("account/read")) {
      // An account/read in flight answers for itself.
      accountUpdated?.(record.params);
    }
  }));
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  child.once("exit", (code) => {
    cleanup(new Error(`codex app-server ${launch.purpose} exited with code ${code ?? "unknown"}${stderrNote()}`));
  });
  // A launch that fails (the file went away) ends the job instead of the app.
  child.once("error", (error) => cleanup(error));

  const ready = request("initialize", {
    clientInfo: { name: "accordagents", title: "AccordAgents", version: "0.1.0" },
    capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: [] }
  }).then(() => undefined, (error: Error) => {
    cleanup(error);
    throw error;
  });
  return { request, stderrNote, close: cleanup, get closed() { return closed; }, ready };
}
