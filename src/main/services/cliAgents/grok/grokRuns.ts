import type { ParticipantRunResult } from "../../providers";
import type { CliAgentCompactResult, CliCompaction, CliRun } from "../types";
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

  async runGrok(run: CliRun): Promise<ParticipantRunResult> {
    const { participant, prompt, repoPath, kind, signal, options } = run;
    if (options.nativeGoal) {
      return this.cli.cliRuns.failed(participant, new Error("Grok's /goal is not available from the app yet."));
    }
    if (options.forkFromSessionId) {
      return { ...this.cli.cliRuns.failed(participant, new Error("Grok sessions cannot be copied from the app yet.")), forkCopyFailed: true };
    }
    return this.acp.run({ participant, prompt, repoPath, kind, signal, options });
  }

  compactGrokSession(run: CliCompaction): Promise<CliAgentCompactResult> {
    const { participant, repoPath, kind, signal, options } = run;
    return this.acp.compact({ participant, repoPath, kind, signal, options });
  }
}
