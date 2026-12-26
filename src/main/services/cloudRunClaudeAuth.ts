import { randomUUID, createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import type { CloudRunWorkerSetupProgress } from "../../shared/types";
import type { CloudRunSshExecRequest } from "./cloudRunDoctor";
import { CommandError } from "./command";
import { shellQuotePosix } from "./cloudRunWorkers";

/** How the native login's own time limit ends it, as `timeout` does. */
const EXPIRED_EXIT_CODE = 124;

type Progress = (value: CloudRunWorkerSetupProgress) => void | Promise<unknown>;
interface PendingLogin {
  input: PassThrough;
  abort: AbortController;
  state?: string;
  submittedHash?: string;
}

/** The native CLI owns OAuth and credential storage. This only transports its
 * URL and the user's one-time reply, scoped to one live process and profile. */
export class CloudRunClaudeAuth {
  private readonly pending = new Map<string, PendingLogin>();
  private readonly workers = new Set<string>();

  constructor(private readonly exec: (request: CloudRunSshExecRequest) => Promise<string>,
    private readonly openExternal?: (url: string) => void) {}

  isActive(requestId: string): boolean { return this.pending.has(requestId); }

  submit(requestId: string, value: string): void {
    const login = this.pending.get(requestId);
    if (!login || login.abort.signal.aborted) throw new Error("This sign-in expired or was interrupted. Start sign-in again.");
    const code = claudeSignInCode(value, login.state);
    const hash = createHash("sha256").update(code).digest("hex");
    if (login.submittedHash === hash) return;
    if (login.submittedHash) throw new Error("Claude is already checking the submitted code. Wait for the result.");
    login.submittedHash = hash;
    login.input.write(`${code}\n`);
  }

  cancel(requestId: string): void { this.pending.get(requestId)?.abort.abort(); }

  async run(worker: CloudRunSshExecRequest["worker"], progress: Progress): Promise<void> {
    const key = JSON.stringify([worker.host, worker.port, worker.user, worker.profileHome]);
    if (this.workers.has(key)) throw new Error("Claude sign-in is already running for this environment. Complete or cancel it first.");
    const id = randomUUID();
    const login: PendingLogin = { input: new PassThrough(), abort: new AbortController() };
    this.workers.add(key);
    this.pending.set(id, login);
    let output = "";
    let opened = false;
    let unsupportedPage = false;
    let published: Promise<unknown> = Promise.resolve();
    let publishError: unknown;
    try {
      // The id goes out first, so the User can skip a sign-in still starting.
      await progress({ stage: "claude-auth", message: "Starting Claude sign-in…", authProvider: "claude-code", authRequestId: id });
      if (login.abort.signal.aborted) throw new Error("Claude sign-in was cancelled.");
      await this.exec({ worker, command: claudeAuthCommand(worker.claudePath || "claude"),
        timeoutMs: 5 * 60_000, retryAttempts: 1, inputStream: login.input, signal: login.abort.signal,
        onStdout: chunk => {
          // Bound output and wait for a complete URL (chunks may split state).
          output = (output + chunk).slice(-32_768);
          if (opened) return;
          const visible = output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
          const urls = [...visible.matchAll(/https:\/\/[^\s\u001b]+(?=[\s\u001b])/g)].flatMap(match => {
            try { return [new URL(match[0])]; } catch { return []; }
          });
          const url = urls.find(value => /\/(?:cai\/)?oauth\/authorize$/.test(value.pathname));
          if (!url) return;
          // Claude Code 2.1.352 prints a short page (`/oauth/authorize?<id>`)
          // without its state: that page is Claude's own as much as the long one.
          if (!["claude.ai", "claude.com", "console.anthropic.com", "platform.claude.com"].includes(url.hostname)
            || url.username || url.password || (url.port && url.port !== "443")) {
            unsupportedPage = true; login.abort.abort();
            return;
          }
          opened = true;
          login.state = url.searchParams.get("state") ?? undefined;
          published = Promise.resolve().then(() => progress({ stage: "claude-auth",
            message: "Sign in to Claude in the browser, then paste the code here if prompted.",
            authProvider: "claude-code", authUrl: url.href, authRequestId: id })).then(() => {
              // Do not open an authorization page before its interaction is saved and visible.
              if (!login.abort.signal.aborted) { try { this.openExternal?.(url.href); } catch { /* UI can retry opening. */ } }
            }).catch(error => { publishError = error; login.abort.abort(); });
        }
      });
      await published;
      if (publishError) throw publishError;
      if (login.abort.signal.aborted) throw new Error("Claude sign-in was cancelled. Start setup again when ready.");
      await progress({ stage: "claude-auth", message: "Checking Claude sign-in…" });
    } catch (error) {
      const expired = error instanceof CommandError && error.result.exitCode === EXPIRED_EXIT_CODE;
      // Never forward raw native output: OAuth replies may contain secrets.
      throw new Error(unsupportedPage ? "Claude returned an unsupported sign-in page. Update Claude Code and try again."
        : publishError ? "The app could not save the Claude sign-in step. Start setup again."
        : login.abort.signal.aborted ? "Claude sign-in was cancelled. Start setup again when ready."
        : expired ? "Claude sign-in was not approved within 5 minutes."
        : "Claude sign-in did not complete. Start setup again and use the new sign-in page.");
    } finally {
      await published;
      this.pending.delete(id);
      this.workers.delete(key);
      login.input.destroy();
    }
  }
}

/** The code Claude's page shows, trimmed; throws, with what to do, for
 *  anything else. A page that carried `state` takes only its own code; the
 *  short page of Claude Code 2.1.352 carries none, so only Claude itself can
 *  tell its code from another sign-in's (it refuses one, as in its terminal). */
export function claudeSignInCode(value: unknown, state: string | undefined): string {
  const code = typeof value === "string" ? value.trim() : "";
  const shape = state ? /^[A-Za-z0-9_-]+#[A-Za-z0-9_-]+$/ : /^[A-Za-z0-9_-]+(?:#[A-Za-z0-9_-]+)?$/;
  if (!shape.test(code) || code.length > 4096) {
    throw new Error("Paste the complete sign-in code from the Claude page, including the part after #.");
  }
  if (state && code.split("#")[1] !== state) throw new Error("This code belongs to another sign-in. Use the page opened for this request.");
  return code;
}

/** EOF on SSH input, cancellation and timeout all terminate the native login;
 * a lost desktop must not leave a live authorization process on the worker. */
export function claudeAuthCommand(executable: string, limitMs = 290_000): string {
  const script = `
const { spawn } = require("node:child_process");
const child = spawn(${JSON.stringify(executable)}, ["auth", "login"], {
  stdio: ["pipe", "inherit", "inherit"], detached: true, env: { ...process.env, BROWSER: "true" }
});
let stopping = false;
function stop(code) {
  if (stopping) return; stopping = true;
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} process.exit(code === ${EXPIRED_EXIT_CODE} ? code : 1); }, 1500);
}
process.stdin.pipe(child.stdin);
process.stdin.on("end", stop);
process.stdin.on("error", stop);
child.stdin.on("error", stop);
process.on("SIGTERM", stop); process.on("SIGHUP", stop); process.on("SIGINT", stop);
const timeout = setTimeout(stop, ${limitMs}, ${EXPIRED_EXIT_CODE});
child.on("error", () => { clearTimeout(timeout); process.exit(1); });
child.on("exit", code => { clearTimeout(timeout); if (!stopping) process.exit(code ?? 1); });
`;
  return `node -e ${shellQuotePosix(script)} 2>&1`;
}
