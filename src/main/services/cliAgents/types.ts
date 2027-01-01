import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ForkCutRequest } from "../forkCut";
import type { AgentToolSurface } from "../../../shared/agentToolSurface";
import type { McpServerStatus } from "../../../shared/connectorSignIn";
import type {
  AgentContextUsage, ChatAgentActivityEvent, ChatAgentActivityKind, ChatAgentMode, ChatAgentPermissions, CliTranscriptMark,
  ConversationKind, GitDiffMode, ParticipantConfig
} from "../../../shared/types";
import type { CapturedPosixProcess, PosixProcessRow } from "../processTermination";
import type { CodexInboundServerRequest } from "../codexApprovals";
import type { ParticipantRunResult } from "../providers";
import type { ClaudePermissionMode } from "./claude/permissionModes";
import type { ClaudeNotices } from "./claude/claudeNotices";

/** A picture sent with the message, given to the CLI as its own image input. */
export interface CliAgentImageInput {
  mimeType: string;
  /** The bytes, base64 (Claude Code's stream-json image block). */
  dataBase64: string;
  /** The file on this device (Codex app-server `localImage`). */
  path: string;
}

/** The pictures of the message a turn answers. A transport with image input (Claude Code's stream-json, Codex's
 *  app-server) gets them as images; any other gets `fallbackText` after the prompt, naming them for the app's
 *  attachment tools. */
export interface CliAgentTurnImages {
  items: CliAgentImageInput[];
  fallbackText: string;
}

/** One run of a member's CLI, as each CLI's runner takes it from CliRuns.run; `diffMode` is Codex's. */
export interface CliRun {
  participant: ParticipantConfig;
  prompt: string;
  repoPath: string | undefined;
  diffMode?: GitDiffMode;
  kind: ConversationKind;
  signal?: AbortSignal;
  options: CliAgentRunOptions;
}
/** A `/compact` of the member's session: a run without a message. */
export type CliCompaction = Omit<CliRun, "prompt">;

/** A member's run: the member, the folder it runs in, the chat's kind and the run's options. */
export type MemberRunArgs = [participant: ParticipantConfig, repoPath: string | undefined, kind: ConversationKind, options: CliAgentRunOptions];

export interface CliAgentRunOptions {
  persistSession?: boolean;
  sessionId?: string;
  /** A member made as a fork of another member's session (the main session delegating with start "fork"): with no
   *  sessionId of its own yet, its first turn starts from a copy of this session through the CLI's own fork (Claude
   *  `--resume <id> --fork-session`, Codex `thread/fork`) and reports the copy's new id. Both CLIs keep the source's
   *  system and developer instructions in the copy (verified on Claude Code 2.1.329 and Codex 0.155.1), so the caller
   *  tells the member who it is in the prompt. */
  forkFromSessionId?: string;
  /** Fork to new chat: the copy ends with the turn of the reply the User saw last (forkCut.ts). Claude Code reads the
   *  point from the source's transcript and forks with `--resume-session-at`; Codex forks with `lastTurnId`. When the
   *  point cannot be found the whole session is copied and the result says why (forkCutMissed). */
  forkCut?: ForkCutRequest;
  /** Claude Code: the assistant message the fork's copy ends at, read from forkCut (runClaude); not set by callers. */
  forkResumeAt?: string;
  /** Called as soon as a fork asked to end at a point (forkCut) is to copy the whole session instead, with why:
   *  before the turn runs, so the chat says it even if the app stops during the turn. */
  onForkCutMissed?: (reason: string) => void;
  compactInstructions?: string;
  /** Member's last persisted context token count before compaction (fallback baseline for cold ACP processes). */
  compactBeforeUsedTokens?: number;
  clearCompactPrompt?: boolean;
  extraReadableDirs?: string[];
  /** The member's skills from members' memory (MemberSkills: its runbooks
   *  and the `memory` skill), given to its CLI for this session only. */
  memberSkillsDir?: string;
  resumeFallbackPrompt?: string;
  /** The session must be resumed: a session the CLI cannot find is an error (resumeOnlyMissError), never a clean
   *  start (an imported thread before its first turn, whose history is only in that session). */
  resumeOnly?: boolean;
  images?: CliAgentTurnImages;
  role?: CliAgentRoleOptions;
  appMcp?: CliAgentAppMcpOptions;
  /** Claude: start the CLI with `--chrome` (decided once per run from the
   *  CLI's own setting; part of the warm process key). */
  claudeChrome?: boolean;
  /** Claude: the session's display name (`--name`), which other Claude Code sessions on this computer see it under
   *  (ListAgents) and write to (SendMessage): claudeMemberSessionName. Part of the warm process key, so a renamed
   *  member's next turn starts under its new name. */
  claudeSessionName?: string;
  agentEnv?: NodeJS.ProcessEnv;
  /** Only the values from Settings → Environment (no added-provider keys): Codex gets them through its own shell
   *  policy, which is what wins over the shell profile it reads again before each command. */
  settingsEnv?: NodeJS.ProcessEnv;
  /** Claude: what the app sets for its process unless this computer or `agentEnv` sets it (the silent-turn reminder
   *  every minute while the User's switch is on); part of `agentEnvKey`. */
  claudeEnvDefaults?: Readonly<Record<string, string>>;
  agentEnvKey?: string;
  /** The environment changes told before `agentEnv` was read (CliAgentRunner.environmentGeneration): a process
   *  started with it is judged by every change told after that read. */
  agentEnvGeneration?: number;
  warm?: CliAgentWarmOptions;
  onOutput?: CliAgentOutputCallback;
  onSessionId?: CliAgentSessionIdCallback;
  agentMode?: ChatAgentMode;
  permissions?: ChatAgentPermissions;
  timeoutMs?: number;
  allowEmptyContent?: boolean;
  /** The User's own message, or a notice the app woke the member with that it may have nothing to say to
   *  (isServerNotice): a turn that succeeds without a word is done, as in its CLI. One that fails is still a failure. */
  mayEndSilently?: boolean;
  nativeGoal?: NativeGoalRun;
  onProviderActivity?: () => void;
  onCodexServerRequest?: CliAgentCodexServerRequestCallback;
  /** Codex (`turn/steer`), Antigravity over ACP (a second `session/prompt`) and Grok (`_x.ai/interject`): a request
   *  delivered now or the User's Send now goes into the member's running turn (WarmAgentEntry.steer); told whether it
   *  did. */
  steerIntoRunningTurn?: (outcome: "steered" | "not-steered" | "after-turn") => void;
  /** This run's prompt went to the CLI (written to its process, taken as a turn): a cut from then on keeps it in the
   *  member's session. `takenLater`: only written; onPromptTaken says when the CLI took it (ACP). */
  onPromptSent?: (takenLater?: boolean) => void;
  /** ACP: the CLI began on the written prompt (an update, a card, its answer); Claude Code: its step for it started. */
  onPromptTaken?: () => void;
  /**
   * App-internal run that is not a participant turn: keep the user's MCP servers,
   * skills and subagents out of it. Used by the avatar studio.
   */
  isolated?: boolean;
}

export interface NativeGoalRun {
  name: "goal";
  objective: string;
}

export type CliAgentOutputKind = "tool" | "text";

export interface CliAgentOutputEvent {
  kind: CliAgentOutputKind;
  text: string;
  cumulative?: string;
  activityKind?: ChatAgentActivityKind;
  activityStatus?: ChatAgentActivityEvent["status"];
  activityDetail?: string;
  activityItemId?: string;
  /** The row `activityItemId` is taken away: it showed only while it lasted (Codex's thinking). */
  activityRemove?: true;
  /** The call `activityItemId` is still being written, its arguments not known yet: `text` stands for its row until
   *  the call itself comes (an event of the same id) or is taken back. Shown live only, never kept in the reply. */
  activityBegun?: true;
  /** A change of the member's own plan, as its CLI reports it (shared/taskPlan.ts). */
  planOp?: import("../../../shared/taskPlan").PlanOp;
  /** An edit of a file, as its CLI reports it (shared/fileChanges.ts): the
   *  reply's "files changed" card is made of them at the turn's end. */
  fileEdit?: import("../../../shared/fileChanges").ReportedFileEdit;
  /** A site its own browser tools opened (openedSiteCalls.ts). */
  openedSite?: import("../../../shared/types").ChatOpenedSite;
}

export type CliAgentOutputCallback = (event: CliAgentOutputEvent) => void;

/** `roleRuntime`: the session's first message carried the member's instructions. */
export type CliAgentSessionIdCallback = (sessionId: string, roleRuntime?: "prompt-fallback") => void;

export type CliAgentCodexServerRequest = CodexInboundServerRequest;

export type CliAgentCodexServerRequestCallback = (request: CliAgentCodexServerRequest) => Promise<unknown>;

/** A new report of what the CLI session `sessionId` can use. */
export type CliAgentToolSurfaceCallback = (surface: AgentToolSurface, sessionId: string) => void;

export interface CliAgentWarmOptions {
  conversationId: string;
  participantId: string;
  contextKey: string;
  idleTimeoutMs: number;
  /** Claude: where background work started by this run belongs. Returned with
   *  the reply the CLI starts on its own when that work finishes. */
  origin?: CliAgentReplyOrigin;
  /** Claude: the CLI started a reply on its own while no message was pending (a background task finished, as in the
   *  dedicated CLI). The caller attaches to it to show and settle that reply; without a handler it is dropped. */
  onSelfResumedTurn?: (turn: CliAgentSelfResumedTurn) => void;
  /** Claude: the member's live background tasks changed (one started or
   *  finished, or the process ended with them). Always the full current list. */
  onBackgroundTasksChanged?: CliAgentBackgroundTasksCallback;
  /** Claude: what the member's session can use changed while no reply was open (a slow MCP server connected). */
  onToolSurfaceChanged?: CliAgentToolSurfaceCallback;
  /** Claude: the CLI handed this run's message to a step (it starts now, or joins the step that is running). Until
   *  then the process may still be working on an earlier message. */
  onReplyStarted?: (start?: CliAgentReplyStart) => void;
  /** Claude: this run's message was written to the CLI (it is in the CLI's
   *  queue from now on, in the order messages were written). */
  onMessageWritten?: () => void;
  /** Claude: takes this run's message out of the CLI's queue while she edits it, or has the CLI take it now (her Send now). */ onWithdrawable?: (withdraw: () => Promise<boolean>, sendNow: () => void) => void;
  /** Claude: this run's message is the User's own (ClaudeWarmRunContext.byUser). */ byUser?: boolean;
  /** Claude: after this run's reply ended, the CLI predicted the User's next prompt (`--prompt-suggestions`, as the
   *  dedicated CLI offers one in its input). Given only when the caller shows suggestions; the process is started
   *  with the flag only then and only when the CLI supports it. */
  onPromptSuggestion?: (suggestion: string) => void;
  /** Claude, a member in its CLI's own mode: the permission mode the member is in as its message goes into the live
   *  process (a mode the User picked after this run read its settings wins over the run's). Without it, the run's own
   *  mode. */
  permissionMode?: () => ClaudePermissionMode | undefined;
  /** Claude, a member in its CLI's own mode: a permission mode the CLI moved to itself (a plan the User approved
   *  moves it to the mode she picked), as its `system/status` says; never a mode the app asked for. Given to the
   *  process at its start. */
  onCliPermissionMode?: (mode: ClaudePermissionMode) => void;
}

/** A member's live background tasks, the full current list. With `environmentPending` its process still runs with the
 *  environment variables it started with, while members get other values now: it is replaced (and resumes the same
 *  session) once these tasks have finished. */
/** `lost`: the list is empty because the CLI process went away with tasks
 *  still running (not because the CLI said they ended). */
export type CliAgentBackgroundTasksCallback = (tasks: CliAgentBackgroundTask[], environmentPending?: boolean, lost?: boolean) => void;

/** A background task the CLI reports as live, with the reply that started it. */
export interface CliAgentBackgroundTask {
  id: string;
  label: string;
  /** When the CLI first reported it (ISO): its events carry no time. */
  startedAt: string;
  origin?: CliAgentReplyOrigin;
}

/** Opaque to the runner: identifies the chat reply whose run started work. */
export interface CliAgentReplyOrigin {
  runId: string;
  messageId: string;
  threadId?: string;
  chatThreadRootId?: string;
}

/** How the CLI started a reply's message. */
export interface CliAgentReplyStart {
  /** It was handed to the step that was running (sent mid-step): the reply that step was answering until now, when a
   *  message of the chat started that step (not for a step the CLI started on its own: its origin is the older reply
   *  whose background work finished). */
  joinedReply?: CliAgentReplyOrigin;
  /** When that running step began (epoch ms): the turn it goes on in counts from it, as the CLI's one spinner does. */
  joinedStepStartedAt?: number;
}

export interface CliAgentSelfResumedTurn {
  /** The reply that started the work that finished, when known. */
  origin?: CliAgentReplyOrigin;
  /** Bind output and Stop to this reply. Output produced before the call is
   *  replayed first; the promise settles at the step's result. */
  attach(handlers: {
    signal?: AbortSignal;
    onOutput?: CliAgentOutputCallback;
    onSessionId?: CliAgentSessionIdCallback;
  }): Promise<ParticipantRunResult>;
}

export interface CliAgentRoleOptions {
  name: string;
  description: string;
  instructions: string;
  promptFallbackPrompt: string;
}

export interface CliAgentAppMcpOptions {
  url: string;
  token: string;
  toolNames: string[];
  // Explicit app-owned subset that may bypass a provider classifier in Auto.
  // The caller derives this from the app tool registry; absent means deny by default.
  autoPreauthorizedToolNames?: string[];
  clientGenerationId?: string;
  clientStatus?: (clientGenerationId: string) => CliAgentAppMcpClientStatus | undefined;
}

export interface CliAgentAppMcpClientStatus {
  initialized: boolean;
  listedTools: boolean;
  requiredToolsPresent: boolean;
  missingToolNames: string[];
  errored: boolean;
  errorMessage?: string;
}

export interface CliAgentCompactResult {
  participant: ParticipantConfig;
  ok: boolean;
  sessionId?: string;
  /** The CLI showed its context compacted (its own figure or event) though the command did not finish (`ok` false):
   *  the chat counts the compaction once and does not say the context is as it was. */
  contextCompacted?: boolean;
  contextUsage?: AgentContextUsage;
  providerNative?: boolean;
  content?: string;
  error?: string;
}

export interface CliAgentDebugLogger {
  write(event: string, payload: Record<string, unknown>): Promise<void>;
}

export type ClaudePermissionDenialLayer =
  | "provider-native-permission-or-classifier"
  | "provider-sandbox-settings-or-os"
  | "unknown-provider-runtime";

/** What a CLI's settings hold under a server's name. */
export interface SavedMcpServer {
  /** Its address, when it is reached by one. */
  url?: string;
  /** It has headers of its own (a key) or another transport: only the CLI
   *  itself connects it, as it starts. */
  onlyAtStart?: boolean;
}

/** The MCP servers of a member's CLI, for adding one by its address
 *  (chat/approvals/newMcpServers.ts): each CLI's own way to connect it in the
 *  live process and to keep it for later sessions. */
export interface MemberMcpServers {
  /** A server of this name in the CLI's settings; undefined when there is none. */
  saved(name: string): Promise<SavedMcpServer | undefined>;
  /** Connects it in the member's live process and says how it stands. */
  connect(name: string, url: string, signal?: AbortSignal): Promise<McpServerStatus>;
  /** Takes back what `connect` did; throws when it may still be in the CLI's settings. */
  disconnect(name: string): Promise<void>;
  /** Keeps it in the CLI's settings; the CLI refuses a name it has already. */
  save(name: string, url: string): Promise<void>;
}

/** Codex only: signing the member's live app-server in to one of its MCP
 *  servers, as the Codex app does (codex/appServer/appServerMcpSignIn.ts). */
export interface CodexMcpSignIn extends MemberMcpServers {
  /** The thread's MCP servers with their state; undefined before it started. */
  servers(): Promise<McpServerStatus[] | undefined>;
  /** One server by its exact name, also one the thread never started
   *  (turned off with `enabled = false`); undefined when Codex has none. */
  server(name: string): Promise<McpServerStatus | undefined>;
  /** Starts a sign-in: the address to open, Codex listening for its return. */
  login(name: string, timeoutSecs: number): Promise<{ authUrl: string; loginId?: string }>;
  /** How a sign-in started at or after `since` went, waiting up to `waitMs`. */
  loginResult(name: string, since: number, waitMs: number, signal?: AbortSignal): Promise<{ success: boolean; error?: string } | undefined>;
}

/** A live process's turn and a message typed into its running turn, as each CLI's process takes them. */
export type WarmRun = WarmAgentEntry["run"];
export type WarmSteer = NonNullable<WarmAgentEntry["steer"]>;

export interface WarmAgentEntry {
  key: string;
  scopeKey: string;
  providerKind: ParticipantConfig["kind"];
  process: ChildProcessWithoutNullStreams;
  run: (
    prompt: string,
    signal?: AbortSignal,
    onOutput?: CliAgentOutputCallback,
    onSessionId?: CliAgentSessionIdCallback,
    timeoutMs?: number,
    nativeGoal?: NativeGoalRun,
    onCodexServerRequest?: CliAgentCodexServerRequestCallback,
    claude?: ClaudeWarmRunContext,
    /** Codex only: the message's pictures, as `localImage` input. */
    images?: CliAgentImageInput[]
  ) => Promise<ParticipantRunResult>;
  /** Claude only: no reply is waiting or running and no background task is
   *  live, so closing the process loses nothing. */
  isIdle?: () => boolean;
  /** Claude only: settles once isIdle() holds (or the process is gone). */
  whenIdle?: (signal?: AbortSignal) => Promise<void>;
  /** Claude only: no reply is waiting, running or about to start on its own; background tasks may still be running. */
  isReplyIdle?: () => boolean;
  /** Claude only: whether the CLI ever started a step in this process (it
   *  loaded its session, or made a fork's copy). */
  everStartedStep?: () => boolean;
  /** Claude only: settles once no reply is waiting, running or about to start on its own (or the process is gone);
   *  background tasks may still be running. */
  whenReplyIdle?: (signal?: AbortSignal) => Promise<void>;
  /** Claude only: the idle timeout of the last run, re-armed when the process
   *  becomes idle after work it did on its own. */
  idleTimeoutMs?: number;
  compact?: (instructions?: string, signal?: AbortSignal, onSessionId?: CliAgentSessionIdCallback) => Promise<CliAgentCompactResult>;
  /** Antigravity: reads what its CLI recorded after its last turn ended (a compaction), between turns (before the
   *  next message is made, and once its process is closed); returns how far its record was read. */
  readRecords?: () => CliTranscriptMark | undefined;
  /** Codex and Antigravity over ACP: the process works on a message that
   *  was taken into a turn (steer), or one waits to join the running turn. */
  servesJoinedReply?: () => boolean;
  /** Settles once a process retired while it served a joined reply is closed
   *  (WarmAgents.retireWarmAgent): a new run waits for it, then starts anew. */
  retiring?: Promise<void>;
  /** Codex and Antigravity over ACP: a message typed into the running turn, as Codex's own steer (`turn/steer`, Enter
   *  mid-turn in its CLI) or agy's send-now (a second `session/prompt`, AcpAgentProcess.steer). The running reply
   *  ends there as a turn that goes on (`turnContinues`) and the rest of the turn is this message's reply, as Claude
   *  Code's transcript splits a step a message joined. `after-turn` while the turn waits on the User's approval (the
   *  CLI's prompt holds what is typed then): the message runs right after that turn. Undefined when there is no turn
   *  to steer (none runs, or Codex refused it): the caller runs the message as a turn of its own. Once taken, its
   *  `reply` is the message's reply, failed or not: it is never sent again. */
  steer?: (
    prompt: string,
    signal?: AbortSignal,
    onOutput?: CliAgentOutputCallback,
    onSessionId?: CliAgentSessionIdCallback,
    timeoutMs?: number,
    onCodexServerRequest?: CliAgentCodexServerRequestCallback,
    images?: CliAgentImageInput[],
    /** The CLI took the message (Codex's answer to `turn/steer`, agy's or
     *  Grok's hand-over): told at once, not when its reply ends. */
    onTaken?: () => void
  ) => Promise<{ reply: Promise<ParticipantRunResult> } | "after-turn" | undefined>;
  /** Codex: settles when a card's answer leaves its turn running without what it asked for (the Cancel of an MCP
   *  tool's call; a command's ends the turn). A message that came back `after-turn` is steered then. */
  turnFreed?: () => Promise<void>;
  /** Claude only: the context the live session holds now, as the CLI's own `/context` counts it
   *  (`get_context_usage`); after a `/compact`, the compacted figure. Undefined when the CLI does not answer it. */
  contextUsage?: (signal?: AbortSignal) => Promise<AgentContextUsage | undefined>;
  /** Claude only: one of the CLI's own control requests (`mcp_status`, `mcp_authenticate`, `mcp_reconnect`), answered
   *  while a reply runs too. Its response, or an error with the CLI's words. */
  control?: (request: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal) => Promise<Record<string, unknown>>;
  /** Claude only: the folder the process runs in (its project's MCP servers are that folder's). */
  cwd?: string;
  /** Claude only: the MCP servers the app adds to this process. */
  claudeMcp?: MemberMcpServers;
  /** Codex only: signs the member's thread in to one of its MCP servers (none until its thread is initialized). */
  codexMcp?: CodexMcpSignIn;
  /** Codex only: a reply of this process is in progress (its turn). */
  codexReplying?: () => boolean;
  /** Codex and Grok: the process takes this device's plugins as they are now (Codex `plugin/reconcile`, none until
   *  its thread is initialized; Grok `_x.ai/plugins/reload`, its member's skills folder too). Claude Code is asked
   *  through `control` (`reload_plugins`). */
  reloadPlugins?: (signal?: AbortSignal) => Promise<void>;
  /** The change of this device's plugins its CLI has loaded
   *  (WarmAgents.pluginsChanged); an older one loads them before its next turn. */
  pluginsGeneration?: number;
  /** The change of its member's skills folder its CLI has loaded (memberSkillsGeneration): Claude Code and Grok load
   *  an older one again before the next turn. */
  memberSkillsGeneration?: number;
  /** Codex only: asks the member's app-server for its account or its plan
   *  usage (none until its thread is initialized). */
  readCodexAccount?: (method: "account/read" | "account/rateLimits/read", params: object) => Promise<unknown>;
  /** Claude only: the capabilities the CLI announced on `system/init`. */
  cliCapabilities?: () => ReadonlySet<string>;
  /** Claude only: the member runs on the CLI's own sign-in (not an added
   *  provider), so the account's plan usage can be read through it. */
  ownSignIn?: boolean;
  /** Claude only: the permission mode the process is in, as far as the app knows: `--permission-mode` at its start,
   *  then each `set_permission_mode` it accepted and each mode the CLI reported itself (its `system` events). */
  permissionMode?: () => string | undefined;
  /** Claude only: the process ran in Claude Code's auto mode (the CLI said so itself), so the account has it. */
  autoModeSeen?: () => boolean;
  /** Claude only: the CLI's figures for the last compaction it ran. */
  lastCompactBoundary?: () => ClaudeCompactBoundary | undefined;
  /** ACP CLIs (Antigravity): updates the live process's turn options before the next turn starts so a mode switch
   *  reaches `session/set_mode` without replacing the process. */
  setTurnOptions?: (options: CliAgentRunOptions) => void;
  queue: Promise<void>;
  /** Runs admitted on this process and not yet settled (queued ones too). */
  activeRuns?: number;
  /** Claude only: tells its background tasks again, whether its environment
   *  is now outdated (WarmAgents.environmentChanged) included. */
  refreshBackgroundReport?: () => void;
  /** Turns routed into this process with the environment it started with (WarmAgents.withBusyMemberEnvironment) and
   *  not yet over: it is not replaced for a changed environment under them. */
  environmentHolds?: number;
  /** The environment change (WarmEnvironment.currentGeneration) its process
   *  started after: only a later change can find it outdated. */
  environmentGeneration?: number;
  /** The change of a CLI's account (WarmEnvironment.signInChanged) its process started after. */
  signInGeneration?: number;
  idleTimer?: NodeJS.Timeout;
  closed: boolean;
  /** Set when the process can no longer carry another turn cleanly (an error result with nothing else running, or a
   *  Stop the CLI never acknowledged). The next run replaces the process. */
  unusable?: boolean;
  /** Claude only: true while the CLI reports background tasks running, so shutdown ends stdin first and lets the CLI
   *  kill them itself (SIGTERM alone leaves their shells running in their own process group). */
  hasLiveBackgroundWork?: () => boolean;
  /** Claude only: stable identities captured while background tasks were live, retained across an unexpected provider
   *  exit so reparented work can still be terminated without risking a recycled PID. */
  capturedBackgroundProcesses?: () => CapturedPosixProcess[];
  refreshCapturedBackgroundProcesses?: (rows: Map<number, PosixProcessRow>) => void;
  /** Claude only: a step is running or a task event just arrived, so new
   *  descendants may be appearing and the tree is sampled at full rate. */
  captureUrgent?: () => boolean;
  processIdentity?: () => CapturedPosixProcess | undefined;
}

export interface ClaudeWarmRunContext {
  origin?: CliAgentReplyOrigin;
  onSelfResumedTurn?: (turn: CliAgentSelfResumedTurn) => void;
  onBackgroundTasksChanged?: CliAgentBackgroundTasksCallback;
  onToolSurfaceChanged?: CliAgentToolSurfaceCallback;
  onReplyStarted?: (start?: CliAgentReplyStart) => void;
  /** This run's message went to the CLI (Claude: written to its queue; Codex: started as its turn). */
  onMessageWritten?: () => void;
  onWithdrawable?: (withdraw: () => Promise<boolean>, sendNow: () => void) => void;
  onPromptSuggestion?: (suggestion: string) => void;
  allowEmptyContent?: boolean;
  roleRuntime?: ParticipantRunResult["roleRuntime"];
  /** The message's pictures, as image blocks of the user message. */
  images?: CliAgentImageInput[];
  /** The message is the User's own (not a member's request or the app's): written as a person's (claudeWarmUserMessage). */ byUser?: boolean;
  /** The reply answers a slash command (`/compact`): it reports no usage of its own and none is read from the session
   *  log (the caller asks the CLI), and what the CLI printed counts as its text although the result is empty. */
  localCommand?: boolean;
}

/** One reply of a warm Claude process: the model output of the step that consumed one message, or of a step the CLI
 *  started on its own, up to its `result`. Background work a reply starts belongs to the process, not to the reply,
 *  exactly as in the dedicated CLI: the reply ends at its result and the work keeps running. */
export interface ClaudeWarmReply {
  /** Its status rows (an API retry) and thinking (claude/apiRetry.ts, claude/claudeNotices.ts). */
  notices?: ClaudeNotices;
  /** The uuid stamped on the user message this reply answers; the CLI reports
   *  its queue state under this id (`command_lifecycle`). Undefined for a step
   *  the CLI started itself (a background task finished while it was idle). */
  commandUuid?: string;
  prompt?: string;
  /** The message's pictures, sent as image blocks with its text. */
  images?: CliAgentImageInput[];
  byUser?: boolean;
  /** Written to the CLI's stdin. Only an older CLI that reports no command
   *  lifecycle keeps later messages here until the current one has finished. */
  written: boolean;
  /** The model step carrying this reply is running. */
  started: boolean;
  settled: boolean;
  /** Stop was requested: an interrupt (running) or a queue removal (waiting). */
  stopRequested: boolean;
  /** Taken out of the queue for her edit (withdrawClaudeWarmReply): told whether the CLI dropped it. */ withdrawn?: (dropped: boolean) => void;
  startedAt: number;
  messages: string[];
  streamedText: string;
  nextTextBlockStartsBlock: boolean;
  /** See ClaudeStreamedWords (claude/streamText.ts). */
  lastNarration?: string;
  paragraphBeforeNextText?: boolean;
  resultEvents: unknown[];
  /** The uuid of the reply's last assistant message in the session (not a
   *  subagent's): where its session stood when it ended (sessionCut). */
  lastAssistantUuid?: string;
  sessionId?: string;
  model?: string;
  /** The context of the reply's latest main-thread model call, the model
   *  that made it, and the CLI's window for that model (cliContextUsage). */
  usedTokens?: number;
  contextModel?: string;
  contextWindowTokens?: number;
  /** Where background work started by this reply belongs (see CliAgentReplyOrigin). */
  origin?: CliAgentReplyOrigin;
  roleRuntime?: ParticipantRunResult["roleRuntime"];
  allowEmptyContent: boolean;
  localCommand?: boolean;
  timer?: NodeJS.Timeout;
  stopTimer?: NodeJS.Timeout;
  detachSignal?: () => void;
  /** Output of a self-started reply produced before the app attached to it. */
  buffered?: CliAgentOutputEvent[];
  /** A self-started reply the app has not been told of yet: tells it. */
  offer?: () => void;
  /** When the CLI step this reply is answering began (epoch ms): when the CLI
   *  started its message, or, for one handed to a running step, that step's. */
  stepStartedAt?: number;
  onStarted?: (start?: CliAgentReplyStart) => void;
  onWritten?: () => void;
  /** Receives the CLI's next-prompt suggestion if this reply ends well. */
  onPromptSuggestion?: (suggestion: string) => void;
  onOutput?: CliAgentOutputCallback;
  onSessionId?: CliAgentSessionIdCallback;
  resolve: (result: ParticipantRunResult) => void;
  reject: (error: Error) => void;
}

export interface ClaudeCompactBoundary {
  /** How many compactions this process has reported. */
  count: number;
  postTokens?: number;
}

export interface CliAgentRunnerOptions {
  codexExecutable?: string;
  electronAppPath?: string;
  nativeProcessDbPath?: string;
  claudeModelProbeDir?: string;
}
