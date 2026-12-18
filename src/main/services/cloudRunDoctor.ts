import type { MachineHelperAptPackage, MachineRootAction } from "./machineRootHelper";
import type {
  ChatProviderKind,
  CloudCliKind,
  ProviderSettings,
  CloudRunWorkerCheck,
  CloudRunWorkerCheckId,
  CloudRunWorkerDoctorReport,
  CloudRunWorkerSettings,
  CloudRunWorkerSetupProgress
} from "../../shared/types";
import {
  buildCloudRunSshTarget,
  cloudRunSshOptionArgs,
  normalizeCloudRunWorkerSettings,
  shellQuotePosix
} from "./cloudRunWorkers";
import { CommandError, runCommand } from "./command";
import { isTransientSshError, runWithSshRetries } from "./sshRetry";
import type { RemoteRunWorkerTarget } from "./remoteWorkerTarget";
import { remoteProfileCommand } from "./remoteWorkerTarget";
import { machineMaintenanceCommand, type MachineMaintenanceTarget } from "./machineMaintenanceCommand";
import { CloudRunClaudeAuth } from "./cloudRunClaudeAuth";
import { isCloudCliKind } from "../../shared/cloudRunPreparation";
import type { Readable } from "node:stream";
import { randomUUID } from "node:crypto";

const PROBE_TIMEOUT_MS = 25_000;
const FIX_TIMEOUT_MS = 5 * 60_000;
const DEVICE_AUTH_TIMEOUT_MS = 5 * 60_000;

// Checks whose failure blocks remote runs outright. The rest degrade a
// specific capability (gh → no PR flow, build-essential → no native builds,
// sudo → no auto-fix, git identity → commits fail) and surface as warnings.
const BASE_REQUIRED_CHECKS: ReadonlySet<CloudRunWorkerCheckId> = new Set([
  "connect", "rsync", "git", "node", "persistent-storage", "userns"
]);

const CHECK_LABELS: Record<CloudRunWorkerCheckId, string> = {
  "connect": "SSH connection",
  "sudo": "Passwordless sudo",
  "rsync": "rsync",
  "git": "git",
  "gh": "GitHub CLI",
  "java": "Java/JDK",
  "node": "Node.js",
  "build-essential": "Build tools",
  "codex": "Codex CLI",
  "codex-auth": "Codex signed in",
  "claude": "Claude Code CLI",
  "claude-auth": "Claude Code signed in",
  "grok": "Grok CLI",
  "grok-auth": "Grok signed in",
  "git-identity": "Git identity",
  "persistent-storage": "Persistent session storage",
  "userns": "Sandbox kernel setting",
  "browser": "Headless browser",
  "headless-display": "Virtual display (Xvfb)",
  "sqlite3": "sqlite3 CLI"
};

export interface CloudRunDoctorOptions {
  requirePersistentStorage?: boolean;
  requiredProviderKind?: ChatProviderKind;
  requiredProviderKinds?: ChatProviderKind[];
  /**
   * "required" (the default): the providers in `requiredProviderKinds` must be
   * installed and signed in. "optional": their CLIs are still installed, but a
   * sign-in is only offered, to the providers in `offerSignIn`; one the User
   * skips, or that does not finish, leaves the setup going.
   */
  signIn?: "required" | "optional";
  offerSignIn?: ChatProviderKind[];
  /** CLIs a key among the variables members get signs in on the machine
   *  (Grok's own XAI_API_KEY, `providersSignedInByKey`), as it does on this
   *  computer: their sign-in counts as done and is never asked for. */
  signedInByKey?: CloudCliKind[];
  maintenance?: MachineMaintenanceTarget;
  profileHome?: string;
}

export interface CloudRunSshExecRequest {
  worker: RemoteRunWorkerTarget & { maintenance?: MachineMaintenanceTarget };
  command: string;
  timeoutMs: number;
  onStdout?: (chunk: string) => void;
  retryAttempts?: number;
  keepAlive?: "default" | "none";
  inputStream?: Readable;
  signal?: AbortSignal;
}

export interface CloudRunDoctorServiceOptions {
  // Injectable for tests. Returns stdout; throws on non-zero exit/timeouts.
  sshExec?: (request: CloudRunSshExecRequest) => Promise<string>;
  localGitIdentity?: () => Promise<{ name?: string; email?: string }>;
  openExternal?: (url: string) => void;
  logger?: (event: string, payload: Record<string, unknown>) => void;
  /** Covers AWS Start/Check/Set up as well as the participant picker. */
  environmentForWorker?: (worker: RemoteRunWorkerTarget, readOnly: boolean) => Promise<{ profileHome?: string; workerRoot?: string }>;
  /** On the machine itself: what it does as root goes through its root
   *  helper (machineRootHelper.ts) instead of sudo over SSH. */
  rootCommand?: (request: MachineRootAction) => string;
}

export class CloudRunDoctorService {
  private readonly sshExec: (request: CloudRunSshExecRequest) => Promise<string>;
  private readonly localGitIdentity: () => Promise<{ name?: string; email?: string }>;
  private readonly openExternal?: (url: string) => void;
  private readonly logger?: (event: string, payload: Record<string, unknown>) => void;
  private readonly environmentForWorker?: CloudRunDoctorServiceOptions["environmentForWorker"];
  private readonly rootCommand?: CloudRunDoctorServiceOptions["rootCommand"];
  private readonly claudeAuth: CloudRunClaudeAuth;
  /** Codex and Grok sign-ins waiting on the User, by request id, so Skip ends them. */
  private readonly deviceLogins = new Map<string, AbortController>();

  constructor(options: CloudRunDoctorServiceOptions = {}) {
    this.sshExec = options.sshExec ?? defaultSshExec;
    this.localGitIdentity = options.localGitIdentity ?? defaultLocalGitIdentity;
    this.openExternal = options.openExternal;
    this.logger = options.logger;
    this.environmentForWorker = options.environmentForWorker;
    this.rootCommand = options.rootCommand;
    this.claudeAuth = new CloudRunClaudeAuth(this.sshExec, this.openExternal);
  }

  submitAuthCode(requestId: string, code: string): void { this.claudeAuth.submit(requestId, code); }
  cancelAuth(requestId: string): void {
    this.claudeAuth.cancel(requestId);
    this.deviceLogins.get(requestId)?.abort();
  }
  isAuthActive(requestId: string): boolean { return this.claudeAuth.isActive(requestId) || this.deviceLogins.has(requestId); }

  private async resolveWorker(settings: CloudRunWorkerSettings, options: CloudRunDoctorOptions, readOnly = false): Promise<(RemoteRunWorkerTarget & { maintenance?: MachineMaintenanceTarget }) | undefined> {
    const worker = workerTarget(settings, options.maintenance, options.profileHome);
    if (worker && !Object.hasOwn(options, "profileHome") && this.environmentForWorker) {
      Object.assign(worker, await this.environmentForWorker(worker, readOnly));
    }
    return worker;
  }

  async diagnose(
    settings: CloudRunWorkerSettings,
    options: CloudRunDoctorOptions = {}
  ): Promise<CloudRunWorkerDoctorReport> {
    const worker = await this.resolveWorker(settings, options, true);
    if (!worker) {
      return failedReport("connect", "Worker host is not configured.");
    }
    let output: string;
    try {
      output = await this.sshExec({
        worker,
        command: probeScript(worker, grokWanted(options)),
        timeoutMs: PROBE_TIMEOUT_MS,
        retryAttempts: 1
      });
    } catch (error) {
      return failedReport("connect", sshConnectionFailureDetail(errorMessage(error)));
    }
    const checks = parseProbeOutput(output, options);
    const failing = checks.filter((check) => check.status === "fail");
    const warning = checks.filter((check) => check.status === "warn");
    const ok = failing.length === 0;
    const message = ok
      ? warning.length
        ? `Worker ready (${warning.length} warning${warning.length === 1 ? "" : "s"}).`
        : "Worker ready."
      : `${failing.length} check${failing.length === 1 ? "" : "s"} failing.`;
    return { ok, message, checks };
  }

  async setup(
    settings: CloudRunWorkerSettings,
    onProgress?: (progress: CloudRunWorkerSetupProgress) => void | Promise<unknown>,
    options: CloudRunDoctorOptions = {}
  ): Promise<CloudRunWorkerDoctorReport> {
    const worker = await this.resolveWorker(settings, options);
    if (!worker) {
      return failedReport("connect", "Worker host is not configured.");
    }
    const progress = (stage: string, message: string, extra: Partial<CloudRunWorkerSetupProgress> = {}): void | Promise<unknown> => {
      this.logger?.("cloud-runs.setup.progress", { stage, message });
      return onProgress?.({ stage, message, ...extra });
    };

    await progress("diagnose", "Checking the instance…");
    const scopedSettings = { ...settings, workerRoot: worker.workerRoot };
    const scopedOptions = { ...options, profileHome: worker.profileHome };
    const before = await this.diagnose(scopedSettings, scopedOptions);
    if (!before.checks.some((check) => check.status !== "pass")) {
      return before;
    }
    const status = new Map(before.checks.map((check) => [check.id, check.status] as const));
    const failing = (id: CloudRunWorkerCheckId): boolean => status.get(id) !== "pass" && status.get(id) !== undefined;
    const blocking = (id: CloudRunWorkerCheckId): boolean => status.get(id) === "fail";
    if (failing("connect")) {
      return before;
    }
    const hasSudo = !failing("sudo");

    const aptPackages: MachineHelperAptPackage[] = [];
    if (failing("rsync")) aptPackages.push("rsync");
    if (failing("git")) aptPackages.push("git");
    if (failing("gh")) aptPackages.push("gh");
    if (failing("java")) aptPackages.push("openjdk-21-jdk");
    if (failing("build-essential")) aptPackages.push("build-essential");
    if (failing("headless-display")) aptPackages.push("xvfb");
    if (failing("sqlite3")) aptPackages.push("sqlite3");

    if ((aptPackages.length > 0 || failing("node") || blocking("codex") || blocking("claude") || failing("userns")) && !hasSudo) {
      await progress("sudo", "Missing tools need passwordless sudo to install; ask whoever owns the box to install the failing items.");
    }

    if (hasSudo) {
      if (aptPackages.length > 0) {
        await progress("apt", `Installing ${aptPackages.join(", ")}…`);
        await this.fix(worker, this.root({ action: "apt", packages: aptPackages },
          `sudo -n DEBIAN_FRONTEND=noninteractive apt-get update -qq && sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${aptPackages.join(" ")}`));
      }
      if (failing("node")) {
        // Distro nodejs is too old for the codex npm wrapper; use NodeSource 22
        // to match the proven worker provisioning.
        await progress("node", "Installing Node.js 22 (NodeSource)…");
        await this.fix(worker, this.root({ action: "node22" }, "curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -nE bash - && sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs"));
      }
      if (failing("browser")) {
        // Ubuntu's `chromium` is snap-backed and unreliable on a headless EC2
        // box, so install Google's .deb. It also pulls the GTK/NSS/ALSA stack
        // Electron needs, which is why this runs before any Electron QA.
        await progress("browser", "Installing Google Chrome (headless browser QA)…");
        await this.fix(worker, this.root({ action: "chrome" }, "tmp=\"$(mktemp -d)\" && curl -fsSL -o \"$tmp/chrome.deb\" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \"$tmp/chrome.deb\" && rm -rf \"$tmp\""));
      }
      if (blocking("codex")) {
        await progress("codex", "Installing the Codex CLI…");
        await this.fix(worker, this.root({ action: "npm-global", package: "@openai/codex" }, "sudo -n npm install -g @openai/codex"));
      }
      if (blocking("claude")) {
        await progress("claude", "Installing the Claude Code CLI…");
        await this.fix(worker, this.root({ action: "npm-global", package: "@anthropic-ai/claude-code" }, "sudo -n npm install -g @anthropic-ai/claude-code"));
      }
      if (failing("userns")) {
        await progress("userns", "Allowing unprivileged user namespaces (required by the Codex sandbox)…");
        await this.fix(worker, this.root({ action: "userns" }, "sudo -n sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 && printf 'kernel.apparmor_restrict_unprivileged_userns=0\\n' | sudo -n tee /etc/sysctl.d/99-accordagents-userns.conf > /dev/null"));
      }
    }
    // Grok's own installer needs no sudo: it puts grok in ~/.grok/bin of the
    // profile it runs in, beside the sign-in it keeps in ~/.grok.
    if (blocking("grok")) {
      await progress("grok", "Installing the Grok CLI…");
      await this.fix(worker, GROK_INSTALL_COMMAND);
    }

    if (failing("git-identity")) {
      await progress("git-identity", "Copying your git identity to the instance…");
      const identity = await this.localGitIdentity();
      const name = identity.name?.trim() || "AccordAgents Remote Agent";
      const email = identity.email?.trim() || "accordagents-remote@users.noreply.github.com";
      await this.fix(worker, `git config --global user.name ${shellQuotePosix(name)} && git config --global user.email ${shellQuotePosix(email)}`);
    }

    // A required sign-in runs whenever it is missing; an optional one only
    // for the providers it is offered to.
    const optionalSignIn = options.signIn === "optional";
    const signInWanted = (provider: ChatProviderKind, id: CloudRunWorkerCheckId): boolean => optionalSignIn
      ? failing(id) && (options.offerSignIn ?? []).includes(provider)
      : blocking(id);
    if (signInWanted("codex-cli", "codex-auth") && (!failing("codex") || hasSudo)) {
      await this.runDeviceAuth(worker, progress, "codex-cli");
    }
    if (signInWanted("claude-code", "claude-auth") && (!failing("claude") || hasSudo)) {
      try {
        await this.claudeAuth.run(worker, value => progress(value.stage, value.message, value));
        await progress("claude-auth", "Claude Code sign-in completed.", { signInOutcome: "completed" });
      } catch (error) {
        const detail = errorMessage(error);
        if (!optionalSignIn) {
          await progress("claude-auth", detail, { signInOutcome: "failed" });
          return failedReport("claude-auth", detail);
        }
        const skipped = /cancelled/i.test(detail);
        // The setup goes on, so "start setup again" is not what to do here.
        const reason = detail.replace(/\s*Start setup again[^.]*\./i, "").trim();
        await progress("claude-auth", skipped ? "Claude Code sign-in skipped." : reason || "Claude Code sign-in did not complete.", { signInOutcome: skipped ? "skipped" : "failed" });
      }
    }
    // In the order the AWS setup lists its sign-ins: Codex, Claude Code, Grok.
    if (signInWanted("grok-cli", "grok-auth") && (!failing("grok") || blocking("grok"))) {
      await this.runDeviceAuth(worker, progress, "grok-cli");
    }

    await progress("diagnose", "Checking the instance again…");
    return this.diagnose(scopedSettings, scopedOptions);
  }

  /**
   * One CLI's own sign-in and nothing else, as the setup runs it: a machine
   * runs this for the computer that asked, through the server (agreement
   * «единый механизм…», 2.4). Its steps carry the sign-in page and code as
   * the setup's do. Throws when the sign-in did not complete.
   */
  async signIn(
    settings: CloudRunWorkerSettings,
    provider: CloudCliKind,
    onProgress: (progress: CloudRunWorkerSetupProgress) => void | Promise<unknown>,
    options: CloudRunDoctorOptions = {}
  ): Promise<void> {
    const worker = await this.resolveWorker(settings, options);
    if (!worker) throw new Error("Worker host is not configured.");
    if (provider === "claude-code") {
      await this.claudeAuth.run(worker, onProgress);
      return;
    }
    let ended: { outcome: NonNullable<CloudRunWorkerSetupProgress["signInOutcome"]>; message: string } | undefined;
    await this.runDeviceAuth(worker, (stage, message, extra = {}) => {
      if (extra.signInOutcome) ended = { outcome: extra.signInOutcome, message };
      return onProgress({ stage, message, ...extra });
    }, provider);
    if (ended?.outcome !== "completed") throw new Error(ended?.message ?? "The sign-in did not complete.");
  }

  async waitForCloudInit(
    settings: CloudRunWorkerSettings,
    onProgress?: (progress: CloudRunWorkerSetupProgress) => void | Promise<unknown>
  ): Promise<void> {
    const worker = workerTarget(settings);
    if (!worker) throw new Error("Worker host is not configured.");
    await onProgress?.({ stage: "cloud-init", message: "The new instance is installing its base packages (a few minutes on the first start)…" });
    await this.sshExec({
      worker,
      command: "command -v cloud-init >/dev/null 2>&1 && sudo -n cloud-init status --wait >/dev/null || true",
      timeoutMs: 10 * 60_000
    });
  }

  private root(request: MachineRootAction, overSsh: string): string {
    return this.rootCommand ? this.rootCommand(request) : overSsh;
  }

  private async fix(worker: RemoteRunWorkerTarget, command: string): Promise<void> {
    await this.sshExec({ worker, command, timeoutMs: FIX_TIMEOUT_MS });
  }

  // Runs `codex login --device-auth` (or `grok login --device-auth`) on the
  // box, surfaces the verification URL and code the moment the CLI prints them
  // (and opens the URL locally), then blocks until the CLI reports the login
  // finished or the timeout hits.
  private async runDeviceAuth(
    worker: RemoteRunWorkerTarget,
    progress: (stage: string, message: string, extra?: Partial<CloudRunWorkerSetupProgress>) => void | Promise<unknown>,
    provider: "codex-cli" | "grok-cli"
  ): Promise<void> {
    const name = provider === "grok-cli" ? "Grok" : "Codex";
    const stage = provider === "grok-cli" ? "grok-auth" : "codex-auth";
    // The request id is known before the CLI prints anything, so the User can
    // skip a sign-in that is still starting.
    const requestId = randomUUID();
    const skip = new AbortController();
    this.deviceLogins.set(requestId, skip);
    try {
      await progress(stage, `Starting ${name} sign-in on the instance…`, { authProvider: provider, authRequestId: requestId });
    } catch (error) {
      this.deviceLogins.delete(requestId);
      throw error;
    }
    let buffered = "";
    let authUrl: string | undefined;
    let authCode: string | undefined;
    let opened = false;
    let lastProgressKey = "";
    let published: Promise<unknown> = Promise.resolve();
    let publishError: unknown;
    const abort = new AbortController();
    // Skip may have come while the first step was being saved.
    if (skip.signal.aborted) abort.abort();
    else skip.signal.addEventListener("abort", () => abort.abort(), { once: true });
    // The login on the instance does not end when this connection does, so it
    // carries this sign-in's id on its command line: a skipped or expired one
    // is ended there by that id, and it never outlives the wait for it.
    const marker = `ACCORDAGENTS_LOGIN=${requestId}`;
    const loginSeconds = Math.max(30, Math.floor(DEVICE_AUTH_TIMEOUT_MS / 1000) - 10);
    let completed = false;
    const login = provider === "grok-cli"
      ? `${GROK_BIN_SHELL}; exec timeout -k 5 ${loginSeconds} env ${marker} GROK_DISABLE_AUTOUPDATER=1 "$grok_bin" login --device-auth < /dev/null 2>&1`
      : `exec timeout -k 5 ${loginSeconds} env ${marker} ${shellQuotePosix(worker.codexPath?.trim() || "codex")} login --device-auth < /dev/null 2>&1`;
    try {
      if (abort.signal.aborted) throw new Error(`${name} sign-in skipped.`);
      await this.sshExec({
        worker,
        command: login,
        timeoutMs: DEVICE_AUTH_TIMEOUT_MS,
        keepAlive: "none",
        signal: abort.signal,
        onStdout: (chunk) => {
          buffered += chunk;
          const visible = stripAnsi(buffered);
          authUrl ??= visible.match(/https:\/\/\S+/)?.[0];
          authCode ??= visible.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,8})\b/)?.[1];
          if (!authUrl) {
            return;
          }
          const progressKey = `${authUrl}:${authCode ?? ""}`;
          if (progressKey !== lastProgressKey) {
            lastProgressKey = progressKey;
            const challenge = { authUrl, authCode, authProvider: provider, authRequestId: requestId };
            published = published.then(async () => {
              if (publishError) return;
              await progress(stage, challenge.authCode
                ? `Approve the ${name} sign-in with the device code.`
                : `Approve the ${name} sign-in; waiting for the device code…`, challenge);
              if (!opened && !abort.signal.aborted) {
                opened = true;
                this.openExternal?.(challenge.authUrl);
              }
            }).catch(error => { publishError = error; abort.abort(); });
          }
        }
      });
      await published;
      if (publishError) throw publishError;
      completed = true;
      await progress(stage, `${name} sign-in completed.`, { signInOutcome: "completed" });
    } catch (error) {
      await published;
      if (publishError) throw new Error(`The app could not save the ${name} sign-in step. Start setup again.`);
      const reason = errorMessage(error);
      // The wait here or the bound on the instance (timeout exits 124) ran out.
      const expired = /timed out/i.test(reason) || (error instanceof CommandError && error.result.exitCode === 124);
      const outcome = skip.signal.aborted ? "skipped" as const : expired ? "expired" as const : "failed" as const;
      await progress(stage, outcome === "skipped" ? `${name} sign-in skipped.`
        : outcome === "expired" ? `${name} sign-in was not approved within 5 minutes.`
          : `${name} sign-in did not complete: ${reason}`, { signInOutcome: outcome });
    } finally {
      this.deviceLogins.delete(requestId);
      // `timeout` keeps the marker in its own command line and passes the
      // signal on to the login. The bracket keeps pkill from matching the
      // shell that runs it.
      if (!completed) {
        await this.sshExec({ worker, command: `pkill -TERM -f ${shellQuotePosix(`[A]${marker.slice(1)}`)} || true`, timeoutMs: PROBE_TIMEOUT_MS, retryAttempts: 1 })
          .catch(() => undefined);
      }
    }
  }
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function workerTarget(settings: CloudRunWorkerSettings, maintenance?: MachineMaintenanceTarget, profileHome?: string): (RemoteRunWorkerTarget & { maintenance?: MachineMaintenanceTarget }) | undefined {
  const normalized = normalizeCloudRunWorkerSettings(settings);
  return normalized.host ? { ...normalized, host: normalized.host, maintenance, profileHome } : undefined;
}

// One SSH round-trip probing everything; each line is `key=value`. Grok is
// probed only where a Grok member needs it or its sign-in is offered, beside
// the rest rather than after it: `grok models` asks x.ai, as the Codex probe
// asks OpenAI, and the two waits must not add up against PROBE_TIMEOUT_MS.
function probeScript(worker: RemoteRunWorkerTarget, includeGrok = false): string {
  const codexPath = worker.codexPath?.trim() || "codex";
  const claudePath = worker.claudePath?.trim() || "claude";
  const workerRoot = worker.workerRoot?.trim() || "~/.accordagents/remote-runs";
  const workerRootExpression = workerRoot.startsWith("/")
    ? shellQuotePosix(workerRoot)
    : workerRoot === "~"
      ? '"$HOME"'
      : `"$HOME"/${shellQuotePosix(workerRoot.replace(/^~\//, ""))}`;
  return [
    ...(includeGrok ? [`grok_probe="$(mktemp 2>/dev/null)" && { ( ${grokProbeShell()} ) > "$grok_probe" 2>/dev/null & grok_probe_pid=$!; }`] : []),
    "have() { command -v \"$2\" >/dev/null 2>&1 && printf '%s=ok\\n' \"$1\" || printf '%s=missing\\n' \"$1\"; }",
    "have rsync rsync",
    "have git git",
    "have gh gh",
    "have java java",
    "have node node",
    `have codex ${shellQuotePosix(codexPath)}`,
    `have claude ${shellQuotePosix(claudePath)}`,
    "dpkg -s build-essential >/dev/null 2>&1 && printf 'build-essential=ok\\n' || printf 'build-essential=missing\\n'",
    // Browser and virtual display back cloud-side UI QA. Both are warn-level:
    // a worker without them still runs every non-UI task.
    "(command -v google-chrome >/dev/null 2>&1 || command -v google-chrome-stable >/dev/null 2>&1 || command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1) && printf 'browser=ok\\n' || printf 'browser=missing\\n'",
    "have headless-display xvfb-run",
    // Only needed when the worker runs the Electron app itself for QA:
    // storage.ts shells out to the sqlite3 CLI, and Ubuntu server does not
    // ship it, so the app dies at boot with `spawn sqlite3 ENOENT`.
    "have sqlite3 sqlite3",
    "sudo -n true 2>/dev/null && printf 'sudo=ok\\n' || printf 'sudo=missing\\n'",
    "printf 'userns=%s\\n' \"$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || printf unknown)\"",
    "printf 'git-name=%s\\n' \"$(git config --global user.name 2>/dev/null | head -c 80)\"",
    "printf 'git-email=%s\\n' \"$(git config --global user.email 2>/dev/null | head -c 80)\"",
    `is_ebs_path() { source="$(findmnt -n -o SOURCE -T "$1" 2>/dev/null)"; [ -n "$source" ] || return 1; device="$(readlink -f "$source" 2>/dev/null || printf '%s' "$source")"; lsblk -s -n -o SERIAL "$device" 2>/dev/null | tr -d '-' | grep -Eq '^vol[0-9a-fA-F]+'; }; worker_root=${workerRootExpression}; codex_home="\${CODEX_HOME:-$HOME/.codex}"; mkdir -p "$worker_root" "$codex_home"; worker_mount="$(findmnt -n -o SOURCE,FSTYPE -T "$worker_root" 2>/dev/null | head -c 200)"; codex_mount="$(findmnt -n -o SOURCE,FSTYPE -T "$codex_home" 2>/dev/null | head -c 200)"; if is_ebs_path "$worker_root" && is_ebs_path "$codex_home"; then printf 'persistent-storage=ok\\n'; else printf 'persistent-storage=missing\\n'; fi; printf 'storage-detail=%s | %s\\n' "$worker_mount" "$codex_mount"`,
    codexAuthProbeShell(codexPath),
    `${shellQuotePosix(claudePath)} auth status 2>/dev/null | grep -Eq '"loggedIn"[[:space:]]*:[[:space:]]*true' && printf 'claude-auth=ok\\n' || printf 'claude-auth=missing\\n'`,
    ...(includeGrok ? [`if [ -n "\${grok_probe_pid:-}" ]; then wait "$grok_probe_pid" 2>/dev/null; cat "$grok_probe" 2>/dev/null; fi; rm -f "\${grok_probe:-}"`] : [])
  ].join("; ");
}

/** Whether these checks are for a Grok member, or offer Grok's sign-in. */
function grokWanted(options: CloudRunDoctorOptions): boolean {
  return requiredChecksForOptions(options).has("grok") || Boolean(options.offerSignIn?.includes("grok-cli"));
}

/** The CLIs the members' variables sign in on a machine: Grok with its own
 *  XAI_API_KEY (`classifyGrokAuth` counts it on this computer too). */
export function providersSignedInByKey(variables: ReadonlyArray<{ key: string; enabled: boolean }>): CloudCliKind[] {
  return variables.some((variable) => variable.key === "XAI_API_KEY" && variable.enabled) ? ["grok-cli"] : [];
}

/** Grok's own installer (x.ai/cli/install.sh), the way its docs install it.
 *  Run from a file so a failed download fails the step. */
const GROK_INSTALL_COMMAND = "tmp=\"$(mktemp)\" && { curl -fsSL -o \"$tmp\" https://x.ai/cli/install.sh && bash \"$tmp\" < /dev/null; rc=$?; rm -f \"$tmp\"; exit \"$rc\"; }";

/** Sets `grok_bin` to grok on PATH, else where its installer puts it
 *  (~/.grok/bin, which it adds only to the shell's startup files). */
const GROK_BIN_SHELL = "grok_bin=\"$(command -v grok 2>/dev/null || { [ -x \"$HOME/.grok/bin/grok\" ] && printf '%s' \"$HOME/.grok/bin/grok\"; } || true)\"";

/**
 * `grok=ok` when grok is there; `grok-auth=ok` when `grok models` says it is
 * signed in (grok 1.0.92 exits 0 either way: "You are logged in with
 * grok.com." or "You are not authenticated."), as the local readiness reads
 * it (`classifyGrokAuth`). The output is read whole, so the check holds
 * under `pipefail` too.
 */
export function grokProbeShell(): string {
  return [
    GROK_BIN_SHELL,
    "if [ -n \"$grok_bin\" ]; then printf 'grok=ok\\n'; else printf 'grok=missing\\n'; fi",
    "grok_models=\"$([ -n \"$grok_bin\" ] && GROK_DISABLE_AUTOUPDATER=1 timeout -k 2 10 \"$grok_bin\" models < /dev/null 2>&1 || true)\"",
    "if printf '%s\\n' \"$grok_models\" | grep -qi 'you are logged in'; then printf 'grok-auth=ok\\n'; else printf 'grok-auth=missing\\n'; fi"
  ].join("; ");
}

/** Same budget as the local readiness probe (READINESS_PROBE_TIMEOUT_MS on main); the request writer polls every 100 ms. */
const CODEX_ACCOUNT_PROBE_TIMEOUT_MS = 8_000;
const CODEX_PROBE_INITIALIZE = {
  method: "initialize",
  id: 1,
  params: {
    clientInfo: { name: "accordagents", title: "AccordAgents", version: "0.1.0" },
    capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: [] }
  }
};
const CODEX_PROBE_ACCOUNT_READ = { method: "account/read", id: 2, params: { refreshToken: false } };

/**
 * Prints `codex-auth=ok` when Codex on the worker can run without a sign-in
 * prompt, by the same rule as the local readiness probe (`classifyCodexAuth`
 * and `isCodexAccountReady` on main): `codex login status` exits 0 and prints
 * "Logged in", or it exits 1 saying exactly "Not logged in" and the app-server
 * `account/read` result reports an account or `requiresOpenaiAuth: false` (a
 * third-party provider with its own API key). Any other login-status outcome
 * stays `missing`, as it stays "could not verify" locally.
 *
 * The exchange follows the local probe: `initialize`, wait for its reply,
 * then `account/read`, with one shared budget. The app-server exits as soon as
 * stdin closes, so the writer keeps the pipe open until the reader has settled;
 * `timeout` ends a server that never answers, SIGKILL after SIGTERM like the
 * local probe. The reader relies on Codex's compact JSON with results id-first
 * (`{"id":2,"result":…}`) and errors error-first (`{"error":…,"id":2}`); server
 * requests carry a `"method"` key and never match. Only a `result` line can
 * report ok, so an error payload cannot forge readiness. The snippet also
 * behaves the same under `set -e -u -o pipefail`.
 */
export function codexAuthProbeShell(codexPath: string): string {
  const codex = shellQuotePosix(codexPath);
  const ticks = CODEX_ACCOUNT_PROBE_TIMEOUT_MS / 100;
  const serverTimeout = `timeout -k 2 ${Math.ceil(CODEX_ACCOUNT_PROBE_TIMEOUT_MS / 1000) + 2}`;
  const initialize = shellQuotePosix(JSON.stringify(CODEX_PROBE_INITIALIZE));
  const accountRead = shellQuotePosix(JSON.stringify(CODEX_PROBE_ACCOUNT_READ));
  const wait = (until: string) => `while [ ! -e "$d/done" ]${until} && [ "$n" -lt ${ticks} ]; do sleep 0.1; n=$((n+1)); done`;
  const writer = `{ printf '%s\\n' ${initialize}; n=0; ${wait(' && [ ! -e "$d/init" ]')}; if [ -e "$d/init" ]; then printf '%s\\n' ${accountRead}; ${wait("")}; fi; }`;
  const server = `${serverTimeout} ${codex} app-server --listen stdio:// 2>/dev/null`;
  const reader = "{ while IFS= read -r line; do case \"$line\" in"
    + " '{\"id\":1,\"result\":'*) touch \"$d/init\";;"
    + " '{\"id\":2,\"result\":'*'\"requiresOpenaiAuth\":false'*|'{\"id\":2,\"result\":'*'\"account\":{'*) touch \"$d/ready\"; break;;"
    + " '{\"id\":1,\"error\":'*|'{\"error\":'*',\"id\":1}'|'{\"id\":2,\"result\":'*|'{\"id\":2,\"error\":'*|'{\"error\":'*',\"id\":2}') break;;"
    + " esac; done; touch \"$d/done\"; }";
  return [
    `codex_account_ready() { d="$(mktemp -d)" || return 1; trap 'rm -rf "$d"' EXIT HUP TERM`,
    `${writer} | ${server} | ${reader}`,
    `[ -e "$d/ready" ]; r=$?; rm -rf "$d"; return "$r"; }`,
    `if codex_login="$(${serverTimeout} ${codex} login status 2>&1)"; then codex_login_rc=0; else codex_login_rc=$?; fi`,
    `if { [ "$codex_login_rc" -eq 0 ] && printf '%s\\n' "$codex_login" | grep -q '^Logged in'; } || { [ "$codex_login_rc" -eq 1 ] && [ "$codex_login" = "Not logged in" ] && codex_account_ready; }; then printf 'codex-auth=ok\\n'; else printf 'codex-auth=missing\\n'; fi`
  ].join("; ");
}

function parseProbeOutput(output: string, options: CloudRunDoctorOptions): CloudRunWorkerCheck[] {
  const values = new Map<string, string>();
  for (const line of output.split("\n")) {
    const separator = line.indexOf("=");
    if (separator > 0) {
      values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    }
  }
  const requiredChecks = requiredChecksForOptions(options);
  const tool = (id: CloudRunWorkerCheckId, fixable: boolean, missingDetail: string): CloudRunWorkerCheck => ({
    id,
    label: CHECK_LABELS[id],
    status: values.get(id) === "ok" ? "pass" : requiredChecks.has(id) ? "fail" : "warn",
    detail: values.get(id) === "ok" ? undefined : missingDetail,
    fixable
  });

  const checks: CloudRunWorkerCheck[] = [
    { id: "connect", label: CHECK_LABELS.connect, status: "pass" }
  ];
  checks.push(tool("sudo", false, "Automatic fixes need passwordless sudo."));
  checks.push(tool("rsync", true, "Needed to sync your project to the worker."));
  checks.push(tool("git", true, "Needed for the agent to commit and push."));
  checks.push(tool("gh", true, "Needed for the agent to open pull requests."));
  checks.push(tool("java", true, "Needed to verify Java, Maven, and Gradle projects."));
  checks.push(tool("node", true, "Needed to run the detached worker."));
  checks.push(tool("build-essential", true, "Needed to build native npm dependencies."));
  checks.push(tool("browser", true, "Needed for cloud-side browser QA (headless Chrome over CDP)."));
  checks.push(tool("headless-display", true, "Needed for cloud-side Electron QA; Electron cannot start without a display."));
  checks.push(tool("sqlite3", true, "Needed for cloud-side Electron QA; the app fails to start without the sqlite3 CLI."));
  checks.push(tool("codex", true, "The remote agent runtime."));
  checks.push(tool("claude", true, "Needed to run Claude Code participants on the worker."));
  const grok = grokWanted(options);
  if (grok) checks.push(tool("grok", true, "Needed to run Grok participants on the worker."));
  checks.push({
    id: "persistent-storage",
    label: CHECK_LABELS["persistent-storage"],
    status: values.get("persistent-storage") === "ok" ? "pass" : options.requirePersistentStorage === true ? "fail" : "warn",
    detail: values.get("persistent-storage") === "ok"
      ? values.get("storage-detail") || "Worker and Codex session paths use persistent storage."
      : "workerRoot and the Codex session store must not use tmpfs, overlay, instance-store, or another volatile filesystem.",
    fixable: false
  });

  const userns = values.get("userns");
  checks.push({
    id: "userns",
    label: CHECK_LABELS.userns,
    status: userns === "0" ? "pass" : "fail",
    detail: userns === "0"
      ? undefined
      : "kernel.apparmor_restrict_unprivileged_userns must be 0 for the Codex sandbox.",
    fixable: true
  });

  const hasIdentity = Boolean(values.get("git-name")) && Boolean(values.get("git-email"));
  checks.push({
    id: "git-identity",
    label: CHECK_LABELS["git-identity"],
    status: hasIdentity ? "pass" : "warn",
    detail: hasIdentity ? values.get("git-name") : "Commits on the worker need a git user.name/email.",
    fixable: true
  });

  checks.push({
    id: "codex-auth",
    label: CHECK_LABELS["codex-auth"],
    status: values.get("codex-auth") === "ok" ? "pass" : requiredChecks.has("codex-auth") ? "fail" : "warn",
    detail: values.get("codex-auth") === "ok" ? undefined : "Codex is not signed in on the worker.",
    fixable: true
  });
  checks.push({
    id: "claude-auth",
    label: CHECK_LABELS["claude-auth"],
    status: values.get("claude-auth") === "ok" ? "pass" : requiredChecks.has("claude-auth") ? "fail" : "warn",
    detail: values.get("claude-auth") === "ok"
      ? undefined
      : "Claude Code is not signed in. Set up the worker to sign in through your browser.",
    fixable: true
  });
  const grokKeyed = Boolean(options.signedInByKey?.includes("grok-cli"));
  if (grok) checks.push({
    id: "grok-auth",
    label: CHECK_LABELS["grok-auth"],
    status: values.get("grok-auth") === "ok" || grokKeyed ? "pass" : requiredChecks.has("grok-auth") ? "fail" : "warn",
    detail: values.get("grok-auth") === "ok" ? undefined : grokKeyed ? "Signed in with XAI_API_KEY from the members' variables." : "Grok is not signed in on the worker.",
    fixable: true
  });
  return checks;
}

export function enabledCloudProviders(providers: ProviderSettings[]): CloudCliKind[] {
  return providers.flatMap(provider => provider.enabled && isCloudCliKind(provider.kind) ? [provider.kind] : []);
}

function requiredChecksForOptions(options: CloudRunDoctorOptions): ReadonlySet<CloudRunWorkerCheckId> {
  const required = new Set(BASE_REQUIRED_CHECKS);
  for (const provider of options.requiredProviderKinds ?? [options.requiredProviderKind ?? "codex-cli"]) {
    if (!isCloudCliKind(provider)) continue;
    const check = provider === "claude-code" ? "claude" : provider === "grok-cli" ? "grok" : "codex";
    required.add(check);
    if (options.signIn !== "optional") required.add(`${check}-auth`);
  }
  return required;
}

function failedReport(id: CloudRunWorkerCheckId, detail: string): CloudRunWorkerDoctorReport {
  return {
    ok: false,
    message: detail,
    checks: [{ id, label: CHECK_LABELS[id], status: "fail", detail }]
  };
}

async function defaultSshExec(request: CloudRunSshExecRequest): Promise<string> {
  const target = buildCloudRunSshTarget(request.worker);
  // Some networks (e.g. a client behind a lossy VPN to a distant region) drop
  // packets during SSH's multi-round-trip key exchange, so a single attempt
  // fails at "banner exchange" ~half the time even though a fresh attempt
  // usually succeeds. Retry transient connection failures. For streaming /
  // interactive commands (device-auth) it is only safe to retry if nothing was
  // emitted yet — a drop before the login prints its URL is just a failed
  // connect, but re-running after output would double-prompt.
  let producedOutput = false;
  const onStdout = request.onStdout
    ? (chunk: string) => {
        producedOutput = true;
        request.onStdout?.(chunk);
      }
    : undefined;
  const sshArgs = request.keepAlive === "none"
    ? withoutServerAliveOptions(cloudRunSshOptionArgs(request.worker))
    : cloudRunSshOptionArgs(request.worker);
  const result = await runWithSshRetries(
    () => runCommand("ssh", [
      ...sshArgs,
      target,
      remoteProfileCommand(request.worker.profileHome, request.worker.maintenance
        ? machineMaintenanceCommand(request.worker.maintenance, `bash -c ${shellQuotePosix(request.command)}`)
        : request.command)
    ], {
      timeoutMs: request.timeoutMs,
      onStdout,
      inputStream: request.inputStream,
      signal: request.signal
    }),
    {
      attempts: request.worker.maintenance ? 1 : request.retryAttempts,
      signal: request.signal,
      isTransient: (error) => !producedOutput && isTransientSshError(error)
    }
  );
  return result.stdout;
}

function withoutServerAliveOptions(args: string[]): string[] {
  const next: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (
      args[index] === "-o" &&
      (args[index + 1]?.startsWith("ServerAliveInterval=") ||
        args[index + 1]?.startsWith("ServerAliveCountMax="))
    ) {
      index += 1;
      continue;
    }
    next.push(args[index]);
  }
  return next;
}

/** This computer's git identity (`git config --global`). */
export async function defaultLocalGitIdentity(): Promise<{ name?: string; email?: string }> {
  const read = async (key: string): Promise<string | undefined> => {
    try {
      const result = await runCommand("git", ["config", "--global", key], { timeoutMs: 10_000 });
      return result.stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  };
  return { name: await read("user.name"), email: await read("user.email") };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sshConnectionFailureDetail(message: string): string {
  if (isLikelyAwsKeyMismatch(message)) {
    return `SSH connection failed: ${message} This looks like the local AWS worker private key is missing or does not match the EC2 key pair. Delete and recreate the AWS worker; EC2 key pairs are only applied when an instance is launched.`;
  }
  return `SSH connection failed: ${message}`;
}

function isLikelyAwsKeyMismatch(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("permission denied (publickey)")
    || lower.includes("identity file") && lower.includes("not accessible")
    || lower.includes(".pem") && lower.includes("no such file");
}
