import type { AgentContextUsage, ChatAgentActivityKind, ChatOpenedSite, ConversationKind, ParticipantConfig } from "../../../../shared/types";
import type { CliAgentCodexServerRequestCallback, CliAgentOutputCallback, CliAgentRunOptions } from "../types";
import type { CliModules } from "../modules";
import type { CliDependencies } from "../dependencies";
import type { CliThought } from "../runs/outputText";

/** What one ACP agent process is started with. */
export interface AcpProcessLaunch {
  readonly cli: Pick<CliModules, "cliRuns" | "warmAgentClose"> & { readonly warmAgents: Pick<CliModules["warmAgents"], "noteMemberCompaction"> & Partial<Pick<CliModules["warmAgents"], "takeRecordsMark">> };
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
  /** Sites the call opens in a browser, opened once it completes. */
  opens?: ChatOpenedSite[];
}

/** What a CLI's own updates may note on the running turn. */
export interface AcpTurnTokens {
  readonly sessionId: string;
  readonly compaction: boolean;
  /** The context the session holds now, and when its CLI said it (a figure said before a compaction is older than it). */
  usedTokens?: number;
  usedAt?: string;
  /** Token count observed before a compaction shrank the context. */
  beforeTokens?: number;
  /** A compaction's figure after it. */
  compactedTokens?: number;
  /** One read after its figures came (agy's CHECKPOINT at the turn's end): they are no /compact's start. */
  compactedAfterFigures?: boolean;
  /** The CLI recorded a compaction during this turn (agy's transcript, Grok's auto_compact_completed). */
  compactionRecorded?: boolean;
  /** A compaction that failed (AcpAgentProcess.compactionOutcome): a record its CLI writes as it exits counts it (agy's). */
  compactionFailed?: boolean;
  /** The CLI's cut point for this turn (Antigravity `step-<N>` `messageId`). */
  sessionCut?: string;
}

export interface AcpTurn extends AcpTurnTokens {
  sessionId: string;
  text: string;
  /** The next text chunk starts a new block (a tool ran since the last). */
  breakBeforeText: boolean;
  activity: Map<string, AcpToolActivity>;
  /** Requests from the CLI waiting on the User (a card each). */
  asks: Map<string, AbortController>;
  cancelled: boolean;
  /** Set when a compaction turn attempted a tool call and was cancelled by the app. */
  compactionRunawayStopped?: boolean;
  /** Name or title of the tool that triggered runaway compaction stop. */
  compactionRunawayTool?: string;
  /** Grace timer waiting for `session/cancel` to settle a runaway compaction. */
  cancelGraceTimer?: NodeJS.Timeout;
  /** What the app refused by itself (the member's rights), said with the reply. */
  warnings: string[];
  /** What the CLI thinks now (agent_thought_chunk), folded once it answers or acts. */
  thought?: CliThought;
  onOutput?: CliAgentOutputCallback;
  onRequest?: CliAgentCodexServerRequestCallback;
  /** The CLI answered this turn (its first update): its session holds the message. */
  onTaken?: () => void;
  context?: AgentContextUsage;
  timer?: NodeJS.Timeout;
  timeoutMs: number;
  timeoutDeadline?: number;
  timeoutRemainingMs?: number;
  resolve: (stopReason: string) => void;
  reject: (error: Error) => void;
  /** Starts its clock and its Stop once it is the turn the CLI works on. */
  activate: () => void;
  /** Settled (its reply came back, or it failed). */
  ended: boolean;
  /** A message typed into this turn (steer), its prompt sent: the CLI goes on as its turn once this prompt is back. */
  handover?: AcpTurn;
  /** This turn is a message typed into another (steer). */
  steered?: boolean;
  /** The id of its `session/prompt`. */
  promptRequestId?: number;
  /** A message stopped while it waited to join: the CLI goes on with its prompt after this one, cancelled then. */
  dropJoined?: boolean;
  /** Runs once the turn's last card is answered (joinedWithoutPrompt). */
  afterAsks?: () => void;
  /** Its `_x.ai/interject` is on its way (Grok): the turn it joins may end meanwhile, not failing it nor handing over. */
  joining?: boolean;
  /** A message that joined without a prompt of its own took it over: this prompt ends its turn (promptOwner). */
  takenOverBy?: AcpTurn;
  /** It ends with the CLI's own prompt for it (endOwnPrompt), not a `session/prompt` of the app's. */
  ownPrompt?: boolean;
  /** Its prompt's answer was read (it ends with it). */
  promptAnswered?: boolean;
}

/** What a turn reports to, and how long it may take. */
export interface AcpTurnInput {
  signal?: AbortSignal;
  onOutput?: CliAgentOutputCallback;
  onRequest?: CliAgentCodexServerRequestCallback;
  timeoutMs: number;
  compaction: boolean;
}

export interface AcpForkSessionResult {
  opened: Record<string, unknown> | undefined;
  cutMissed?: string;
  sourceSessionId?: string;
}

/** What one `session/prompt` came back with. */
export interface AcpPromptDone {
  text: string;
  stopReason: string;
  warnings: string[];
  context?: AgentContextUsage;
  /** A message typed into the turn took it over (steer): the turn goes on in that message's reply. */
  handedOver: boolean;
  /** The CLI's cut point for this turn (Antigravity `step-<N>` `messageId`). */
  sessionCut?: string;
}
