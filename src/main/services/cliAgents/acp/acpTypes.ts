import type { ChatAgentActivityKind, ConversationKind, ParticipantConfig } from "../../../../shared/types";
import type { CliAgentRunOptions } from "../types";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";

/** What one ACP agent process is started with. */
export interface AcpProcessLaunch {
  readonly cli: Pick<CliModules, "cliRuns" | "warmAgentClose">;
  readonly debugLogs: CliDependencies["debugLogs"];
  readonly child: Awaited<ReturnType<CliModules["warmAgents"]["spawnResidentProcess"]>>;
  readonly key: string;
  readonly scopeKey: string;
  readonly participant: ParticipantConfig;
  readonly repoPath: string | undefined;
  readonly kind: ConversationKind;
  readonly options: CliAgentRunOptions;
}

/** How a CLI is named in what the app says and logs. */
export interface AcpAgentNames {
  /** The process in errors: "grok agent". */
  readonly process: string;
  /** The CLI in short errors: "grok". */
  readonly cli: string;
  /** The CLI as the User reads it: "Grok". */
  readonly display: string;
  /** The debug-log event prefix: "cli.grok". */
  readonly log: string;
  /** The approval method its permission prompts reach the chat with. */
  readonly permissionMethod: string;
}

export interface AcpToolActivity {
  label: string;
  kind: ChatAgentActivityKind;
  detail?: string;
  status?: "started" | "completed" | "failed";
}

/** What a CLI's own updates may note on the running turn. */
export interface AcpTurnTokens {
  readonly compaction: boolean;
  /** The context the session holds now. */
  usedTokens?: number;
  /** A compaction's figure after it. */
  compactedTokens?: number;
}
