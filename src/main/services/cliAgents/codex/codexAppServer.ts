import type { ConversationKind, GitDiffMode, ParticipantConfig } from "../../../../shared/types";
import { commandEnvironment, runCommand } from "../../command";
import { CodexAppServerProcess } from "./codexAppServerProcess";
import { agentRunEnv } from "../runs/runEnvironment";
import { codexLaunchConfigOverrides } from "../../codexBrowserSockets";
import type { CliAgentRunOptions, WarmAgentEntry } from "../types";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";

type CodexWarmArgs = [participant: ParticipantConfig, repoPath: string | undefined, diffMode: GitDiffMode | undefined, kind: ConversationKind, options: CliAgentRunOptions,
  codexExecutable: string];

/** A member's live codex app-server process. */
export class CodexAppServer {
  constructor(
    private readonly cli: Pick<
      CliModules,
      | "cliRuns" | "codexAppServerNotifications" | "codexRuns" | "planUsage" | "sessionLogs" | "warmAgentClose" | "warmAgents"
    >,
    private readonly deps: Pick<CliDependencies, "debugLogs">
  ) {}

  async createCodexAppServerWarmAgent(key: string, scopeKey: string, ...args: CodexWarmArgs): Promise<WarmAgentEntry> {
    return this.cli.warmAgents.createTrackedWarmAgent(key, () => this.constructCodexAppServerWarmAgent(key, scopeKey, ...args), args[4].agentEnvGeneration);
  }

  private async constructCodexAppServerWarmAgent(key: string, scopeKey: string, ...[participant, repoPath, diffMode, kind, options, codexExecutable]: CodexWarmArgs): Promise<WarmAgentEntry> {
    // `-c` overrides are global codex options; the app-server honors them for
    // every thread it hosts, which is how a member on an added provider reaches
    // that provider's Responses endpoint, and its node_repl reaches Chrome.
    const configArgs = [...(participant.codexConfigOverrides ?? []), ...await codexLaunchConfigOverrides(agentRunEnv(options))].flatMap((override) => ["-c", override]);
    const env = commandEnvironment(agentRunEnv(options));
    const child = await this.cli.warmAgents.spawnResidentProcess(scopeKey, codexExecutable, ["app-server", ...configArgs, "--listen", "stdio://"], {
      cwd: repoPath,
      env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });
    return new CodexAppServerProcess({
      cli: this.cli, debugLogs: this.deps.debugLogs, child, key, scopeKey, participant, repoPath, diffMode, kind, options,
      runCodex: (args, timeoutMs) => runCommand(codexExecutable, args, { cwd: repoPath, env, exactEnv: true, timeoutMs })
    }).start();
  }
}
