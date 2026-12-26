import { userInfo } from "node:os";
import { withCodexAppServerOneOff } from "../main/services/cliAgents/codex/appServerOneOff";
import { readGrokAccount } from "../main/services/cliAgents/grok/grokBilling";
import { grokCommandEnv } from "../main/services/cliAgents/grok/grokExecutable";
import { commandEnvironment, ensureLoginShellEnvPrimed, runCommand } from "../main/services/command";
import { SIGN_IN_STAGE } from "../main/services/machineSignIns";
import { isCloudCliKind } from "../shared/cloudRunPreparation";
import { machineProfileVariables } from "../shared/machineInstall";
import type { ChatProviderKind, CloudCliKind, CloudRunWorkerDoctorReport } from "../shared/types";

/** For one CLI's answer. A CLI that does not say in time is shown as signed
 *  in, without its account. */
const ACCOUNT_TIMEOUT_MS = 8_000;

/** Each CLI asked, its own way, which account it is signed in to: Claude
 *  Code's `auth status`, Codex's `account/read`, Grok's `auth/info`. */
const READ_ACCOUNT: Record<CloudCliKind, (env: NodeJS.ProcessEnv) => Promise<unknown>> = {
  "claude-code": async (env) => {
    const status = await runCommand("claude", ["auth", "status"], { env, exactEnv: true, timeoutMs: ACCOUNT_TIMEOUT_MS });
    return (JSON.parse(status.stdout) as { email?: unknown }).email;
  },
  "codex-cli": async (env) => {
    const read = await withCodexAppServerOneOff({ executable: "codex", env, purpose: "account", timeoutMs: ACCOUNT_TIMEOUT_MS },
      (server) => server.request("account/read", { refreshToken: false }));
    return (read as { account?: { email?: unknown } | null }).account?.email;
  },
  "grok-cli": async (env) => {
    const grokEnv = grokCommandEnv({ ...env, GROK_DISABLE_AUTOUPDATER: "1" });
    const account = await readGrokAccount("grok", grokEnv, ACCOUNT_TIMEOUT_MS);
    return (account as { email?: unknown }).email;
  }
};

/**
 * The machine's checks with the account each signed-in CLI is on, asked in
 * the members' own profile once the checks are in, so it takes nothing from
 * their time. `providers`: the CLIs the checks are for.
 */
export async function withSignedInAccounts(report: CloudRunWorkerDoctorReport, providers: readonly ChatProviderKind[] | undefined,
  profile: { home?: string; pathFirst?: string }): Promise<CloudRunWorkerDoctorReport> {
  const asked = (providers ?? ["codex-cli", "claude-code"]).filter(isCloudCliKind)
    .filter((kind) => report.checks.some((check) => check.id === SIGN_IN_STAGE[kind] && check.status === "pass"));
  if (!asked.length) return report;
  const env = await profileEnvironment(profile);
  const accounts = new Map(await Promise.all(asked.map(async (kind) =>
    [SIGN_IN_STAGE[kind], await READ_ACCOUNT[kind](env).then(emailOf, () => undefined)] as const)));
  return {
    ...report,
    checks: report.checks.map((check) => {
      const account = accounts.get(check.id as (typeof SIGN_IN_STAGE)[CloudCliKind]);
      return account ? { ...check, account } : check;
    })
  };
}

/** What `remoteProfileCommand` runs the checks with, for a CLI started
 *  directly. */
async function profileEnvironment(profile: { home?: string; pathFirst?: string }): Promise<NodeJS.ProcessEnv> {
  await ensureLoginShellEnvPrimed();
  const own = commandEnvironment();
  const PATH = [profile.pathFirst, own.PATH].filter(Boolean).join(":");
  if (!profile.home) return { ...own, PATH };
  const user = userInfo().username;
  return { PATH, USER: user, LOGNAME: user, SHELL: "/bin/bash", ...machineProfileVariables(profile.home) };
}

function emailOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value) ? value : undefined;
}
