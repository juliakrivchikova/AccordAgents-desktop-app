import type { ConversationKind, ParticipantConfig } from "../../../../shared/types";
import type { ParticipantRunResult } from "../../providers";
import type { CliAgentCompactResult, CliAgentRunOptions } from "../types";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";
import { AcpRuns, type AcpRunsProvider } from "../acp/acpRuns";
import { GrokAcpProcess } from "./grokAcpProcess";
import { grokLaunchArgs, grokLaunchKey } from "./grokLaunch";

const GROK_ACP: AcpRunsProvider = {
  runtime: "grok-acp",
  executable: "grok",
  display: "Grok",
  launchArgs: (_repoPath, _kind, options) => grokLaunchArgs(options.memberSkillsDir),
  launchKey: grokLaunchKey,
  create: (launch) => new GrokAcpProcess(launch)
};

/** Grok Build turns and compactions: one live `grok agent stdio` process per
 *  member and chat (AcpRuns). */
export class GrokRuns {
  private readonly acp: AcpRuns;

  constructor(
    cli: Pick<CliModules, "cliRuns" | "warmAgentClose" | "warmAgents">,
    deps: Pick<CliDependencies, "debugLogs">
  ) {
    this.acp = new AcpRuns(cli, deps, GROK_ACP);
    this.cli = cli;
  }

  private readonly cli: Pick<CliModules, "cliRuns">;

  async runGrok(
    participant: ParticipantConfig,
    prompt: string,
    repoPath: string | undefined,
    kind: ConversationKind,
    signal?: AbortSignal,
    options: CliAgentRunOptions = {}
  ): Promise<ParticipantRunResult> {
    if (options.nativeGoal) {
      return this.cli.cliRuns.failed(participant, new Error("Grok's /goal is not available from the app yet."));
    }
    if (options.forkFromSessionId) {
      return { ...this.cli.cliRuns.failed(participant, new Error("Grok sessions cannot be copied from the app yet.")), forkCopyFailed: true };
    }
    return this.acp.run(participant, prompt, repoPath, kind, signal, options);
  }

  compactGrokSession(
    participant: ParticipantConfig,
    repoPath: string | undefined,
    kind: ConversationKind,
    signal: AbortSignal | undefined,
    options: CliAgentRunOptions
  ): Promise<CliAgentCompactResult> {
    return this.acp.compact(participant, repoPath, kind, signal, options);
  }
}
