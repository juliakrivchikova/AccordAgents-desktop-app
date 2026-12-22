import { homedir } from "node:os";
import type { AgentContextUsage, ChatAgentMode, ChatUserQuestionSet, ConversationKind, ParticipantConfig } from "../../../../shared/types";
import { antigravityUserQuestionFromInput } from "../../../../shared/userQuestions";
import { ANTIGRAVITY_STEPS_TOOL, antigravityStepsPlanOp, type PlanOp } from "../../../../shared/taskPlan";
import type { ParticipantRunResult } from "../../providers";

/** agy's own question tool. */
const ANTIGRAVITY_ASK_QUESTION_TOOL = "ask_question";
const ANTIGRAVITY_TRANSCRIPT_POLL_MS = 3_000;
import { chatAgentModeForKind, effectiveChatAgentPermissionsForProvider, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { ANTIGRAVITY_PERMISSION_APPROVAL_METHOD } from "../../../../shared/codexApproval";
import { geminiModelId } from "../../../../shared/geminiModels";
import { GEMINI_APP_MCP_SERVER, geminiAgentMode, geminiAppMcpEnv, geminiTranscriptPathForConversation } from "../../geminiExec";
import { antigravityArgument, antigravityCommandLine, antigravityToolActivity, cliActivityDetail, cliActivityLabel, cliOneLine } from "../../cliToolActivity";
import { sitesOpenedByAntigravityCall } from "../../openedSiteCalls";
import { emitLiveOutput, errorText } from "../runs/outputText";
import { isAntigravitySessionMissingError } from "../runs/forkSource";
import { asRecord, stringField } from "../runs/records";
import { FORK_CUT_NOT_IN_SESSION, FORK_CUT_SESSION_GONE, isForkCutMissingError, readAntigravityForkCut } from "../../forkCut";
import type { CliAgentRunOptions, WarmAgentEntry } from "../types";
import {
  ACP_SESSION_TIMEOUT_MS, AcpAgentProcess, type AcpAgentNames, type AcpToolActivity, type AcpTurnTokens
} from "../acp/acpAgentProcess";
import type { AcpTurn } from "../acp/acpTypes";
import { antigravityCheckpointSince, buildAntigravityCompactPrompt, nextCompactionTokenState, type AntigravityTranscriptMark, type AntigravityTranscriptStep } from "./antigravityCompaction";
import { acpActivityStatus, acpContextUsage } from "../acp/acpProtocol";
import { acpSystemPromptWay, type AcpSessionInstructions } from "../acp/acpSystemPrompt";
import { acpAutoAnswer, acpPreauthorizedAppTools, type AcpAutoAnswer, type AcpPermissionPolicy, type AcpToolCallFacts } from "../acp/acpRights";
import type { AcpRunsProvider } from "../acp/acpRuns";

/** The app's tools as agy names them over ACP: `mcp_accord_agents_<tool>`. */
const ANTIGRAVITY_APP_TOOL_PREFIX = `mcp_${GEMINI_APP_MCP_SERVER}_`;

/** agy's modes (agy 1.5.21 `session/set_mode`): its Shift+Tab cycle. */
type AntigravityModeId = "default" | "accept-edits" | "auto" | "plan";

/**
 * Whether a member runs agy over ACP: every member on agy's own sign-in. A
 * member on a Gemini API key keeps print mode: `agy acp` has no `--settings`,
 * and its `authenticate` saves the chosen sign-in for every ACP client of agy
 * (`cache/acp-auth-state.json`), the User's own included (agy 1.5.21,
 * 2026-12-01).
 */
export function antigravityRunsOverAcp(participant: Pick<ParticipantConfig, "geminiSettings">): boolean {
  return Object.keys(participant.geminiSettings ?? {}).length === 0;
}

/**
 * How a member's agy session runs. In the sessions view's access
 * (`cliApprovals`) agy runs in its own mode and asks the User itself, as in
 * its terminal. With the classic controls the app's rights answer agy's
 * prompts (acpRights), and Auto-review skips every confirmation, as before
 * (agy's own Auto mode is not offered to every account). Skip permissions
 * (`full-access`) is agy's `--dangerously-skip-permissions` in either: its
 * session runs agy's Default mode and nothing asks. agy runs without
 * `--sandbox` in every mode, as its terminal does by default.
 */
export interface AntigravitySession {
  mode: AntigravityModeId;
  skipsConfirmations: boolean;
  policy: AcpPermissionPolicy;
}

export function antigravitySession(kind: ConversationKind, options: CliAgentRunOptions): AntigravitySession {
  const agentMode: ChatAgentMode = kind === "chat" ? chatAgentModeForKind("gemini-cli", options.agentMode) : "plan";
  const given = normalizeChatAgentPermissions(options.permissions);
  const permissions = effectiveChatAgentPermissionsForProvider("gemini-cli", agentMode, given);
  const ownMode = kind === "chat" && given.cliApprovals === true;
  const skipsConfirmations = agentMode === "full-access" || (!ownMode && agentMode === "auto");
  return {
    mode: ownMode ? geminiAgentMode(agentMode, permissions) ?? "default" : "default",
    skipsConfirmations,
    policy: {
      ownMode,
      rightsAnswer: !ownMode && !skipsConfirmations,
      permissions: ownMode ? given : permissions,
      appTools: new Set(acpPreauthorizedAppTools(options.appMcp, ownMode))
    }
  };
}

/** `agy acp` with the run's folders. */
export function antigravityLaunchArgs(repoPath: string | undefined, kind: ConversationKind, options: CliAgentRunOptions): string[] {
  const args = ["acp"];
  if (antigravitySession(kind, options).skipsConfirmations) args.push("--dangerously-skip-permissions");
  // Its skills from members' memory are in `.agents/skills` of the last one.
  const dirs = new Set([repoPath, ...(options.extraReadableDirs ?? []), options.memberSkillsDir].map((dir) => dir?.trim()).filter((dir): dir is string => Boolean(dir)));
  for (const dir of dirs) args.push("--add-dir", dir);
  return args;
}

export function antigravityLaunchKey(kind: ConversationKind, options: CliAgentRunOptions): string {
  const session = antigravitySession(kind, options);
  // In Antigravity's own modes (sessions view, cliApprovals), the process
  // launches identically for every mode and switches live via session/set_mode.
  // scheduleWithoutAsking is an app-side right, never an agy process flag.
  const { scheduleWithoutAsking: _appRight, ...permissionsBesideApp } = session.policy.permissions;
  const { workspaceWrite: _modeRight, ...permissionsBesideMode } = permissionsBesideApp;
  return JSON.stringify({
    ...(session.policy.ownMode ? {} : { mode: session.mode }),
    skipsConfirmations: session.skipsConfirmations,
    ownMode: session.policy.ownMode,
    permissions: session.policy.ownMode ? permissionsBesideMode : permissionsBesideApp,
    appTools: [...session.policy.appTools].sort()
  });
}

function antigravityTextArg(args: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = antigravityArgument(args, key);
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function antigravityCallMcpTool(args: Record<string, unknown> | undefined): { mcpName: string; appTool?: string } | undefined {
  const server = antigravityTextArg(args, "ServerName", "serverName", "server");
  const tool = antigravityTextArg(args, "ToolName", "toolName", "tool");
  if (!tool) return undefined;
  if (server === GEMINI_APP_MCP_SERVER) {
    return { mcpName: `${ANTIGRAVITY_APP_TOOL_PREFIX}${tool}`, appTool: tool };
  }
  return { mcpName: server ? `mcp_${server}_${tool}` : `mcp_${tool}` };
}

function isAntigravityModeId(value: string | undefined): value is AntigravityModeId {
  return value === "default" || value === "accept-edits" || value === "auto" || value === "plan";
}

/** What the rights read of one of agy's prompts: its tool by name (an MCP
 *  tool as `mcp_<server>_<tool>` or lazy `call_mcp_tool`), its command line, its title. */
export function antigravityToolCallFacts(params: Record<string, unknown>): AcpToolCallFacts {
  const toolCall = asRecord(params.toolCall) ?? {};
  const name = stringField(toolCall, "name") ?? "";
  const args = asRecord(toolCall.rawInput) ?? asRecord(toolCall.args);
  const command = antigravityCommandLine(args);
  const url = stringField(args ?? {}, "Url") ?? stringField(args ?? {}, "url");
  const title = stringField(toolCall, "title");
  const callMcp = name === "call_mcp_tool" ? antigravityCallMcpTool(args) : undefined;
  const mcpName = callMcp?.mcpName ?? (name.startsWith("mcp_") ? name : undefined);
  const appTool = callMcp?.appTool ?? (name.startsWith(ANTIGRAVITY_APP_TOOL_PREFIX) ? name.slice(ANTIGRAVITY_APP_TOOL_PREFIX.length) : undefined);
  return {
    kind: stringField(toolCall, "kind") ?? "",
    ...(mcpName ? { mcpName, ...(appTool ? { appTool } : {}) } : {}),
    ...(command ? { command } : {}),
    ...(title ? { title } : {}),
    ...(url ? { url } : {})
  };
}

export const ANTIGRAVITY_ACP: AcpRunsProvider = {
  runtime: "antigravity-acp",
  executable: "agy",
  display: "Antigravity",
  launchArgs: antigravityLaunchArgs,
  launchKey: antigravityLaunchKey,
  // agy reaches the app's tools through the `accord_agents` entry of its own
  // MCP config, a proxy that reads the member's address from this environment.
  launchEnv: (options) => geminiAppMcpEnv({ appMcp: options.appMcp }),
  create: (launch) => new AntigravityAcpProcess(launch)
};

const ANTIGRAVITY_NAMES: AcpAgentNames = {
  process: "agy acp",
  cli: "agy",
  display: "Antigravity",
  log: "cli.antigravity",
  permissionMethod: ANTIGRAVITY_PERMISSION_APPROVAL_METHOD
};

/** What agy recorded in a session's transcript since the chat's mark (`saved`; with none, from its end), with no
 *  process of the member alive. */
export function antigravityRecordsSince(sessionId: string, saved?: AntigravityTranscriptMark): { mark: AntigravityTranscriptMark | undefined; compactions: number } {
  const read = antigravityCheckpointSince(geminiTranscriptPathForConversation(homedir(), sessionId), sessionId, saved);
  return { mark: read.mark, compactions: read.steps.filter((step) => step.checkpoint).length };
}

/**
 * One live `agy acp` process (agy 1.5.22) on the shared ACP client. Its
 * session resumes with `session/resume`; one agy cannot read is looked up
 * with `session/load`, which says plainly when it does not exist. Its mode
 * is `session/set_mode` on every start (a resumed session keeps the mode it
 * was left in), its model `session/set_model` with the id `agy models` lists
 * (the effort is part of it). Sending a second `session/prompt` mid-turn
 * steers the running turn without cancelling active work (the running prompt
 * resolves `end_turn` and the new prompt receives the rest of the turn),
 * unless a permission prompt is pending (`after-turn`). The context comes
 * with agy's `usage_update`.
 */
export class AntigravityAcpProcess extends AcpAgentProcess {
  protected readonly names = ANTIGRAVITY_NAMES;
  /** agy takes a second `session/prompt` into the running turn (agy 1.5.22,
   *  probed 2026-12-02): the running prompt comes back at once (`end_turn`),
   *  a running command goes on, and the new prompt reads its result and
   *  goes on with the work. That is its own send-now (alt+m, Send Now, the
   *  Send Immediately setting): the message joins the current turn. */
  protected override readonly takesMessagesMidTurn = true;
  protected override readonly stopCompactionOnToolCall = true;
  private windowTokens?: number;
  private model?: string;
  /** agy's update_steps calls not completed yet, by id: the list each gives. */
  private readonly stepLists = new Map<string, PlanOp | undefined>();
  private currentMode?: AntigravityModeId;
  private supportsFork = false;

  /** "Can't add this prompt to session …: the running prompt is waiting for
   *  a permission or question answer; answer it or send session/cancel". */
  protected override refusedWhileAsking(error: unknown): boolean {
    return /waiting for a permission or question answer/i.test(errorText(error));
  }

  protected override onInitialized(result: Record<string, unknown> | undefined): void {
    this.instructionsWay = acpSystemPromptWay(result, "antigravity");
    const caps = asRecord(result?.agentCapabilities);
    const sessionCaps = asRecord(caps?.sessionCapabilities) ?? asRecord(caps?.session_capabilities);
    this.supportsFork = Boolean(sessionCaps?.fork);
  }

  protected override async forkSession(sourceSessionId: string, cwd: string): Promise<{ opened: Record<string, unknown> | undefined; cutMissed?: string; sourceSessionId?: string }> {
    if (!this.supportsFork) {
      throw Object.assign(new Error("This Antigravity CLI version does not support session fork. Run agy update."), { forkCopyFailed: true });
    }
    const cut = this.turnOptions.forkCut;
    let cutMissed: string | undefined = cut?.unknown;
    let messageId = cut?.at?.trim() || undefined;
    const replySessionId = messageId && cut?.sessionId?.trim() ? cut.sessionId.trim() : sourceSessionId;
    if (!cutMissed && !messageId && cut?.finishedBy) {
      const resolved = await readAntigravityForkCut(geminiTranscriptPathForConversation(homedir(), sourceSessionId), cut.finishedBy);
      void this.launch.debugLogs?.write(`${this.names.log}.fork-cut`, {
        decision: resolved.kind,
        ...(resolved.kind === "missed" ? { reason: resolved.reason } : {})
      });
      if (resolved.kind === "cut") messageId = resolved.at;
      else cutMissed = resolved.reason;
    }
    const sendFork = (sessionId: string, at?: string): Promise<Record<string, unknown> | undefined> =>
      this.request("session/fork", {
        sessionId,
        cwd,
        mcpServers: [],
        ...(at ? { _meta: { jetbrains: { air: { fork: { messageId: at } } } } } : {})
      }, ACP_SESSION_TIMEOUT_MS).then(asRecord);
    try {
      if (messageId) {
        try {
          return { opened: await sendFork(replySessionId, messageId), cutMissed, sourceSessionId: replySessionId };
        } catch (error) {
          const text = errorText(error);
          const earlierGone = replySessionId !== sourceSessionId && this.isSessionMissing(error);
          if (!earlierGone && !isForkCutMissingError(text)) throw error;
          void this.launch.debugLogs?.write(`${this.names.log}.fork-cut-refused`, { earlierGone, error: text });
          cutMissed = earlierGone ? FORK_CUT_SESSION_GONE : FORK_CUT_NOT_IN_SESSION;
        }
      }
      // Fork from here (forkCut.exact): no copy rather than a whole one.
      if (cut?.exact && cutMissed) throw Object.assign(new Error(`Antigravity could not end the copy there: ${cutMissed}`), { forkCutMissed: cutMissed });
      return { opened: await sendFork(sourceSessionId), cutMissed, sourceSessionId };
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { forkCopyFailed: true });
    }
  }

  protected newSession(cwd: string, instructions?: AcpSessionInstructions): Promise<Record<string, unknown> | undefined> {
    const meta = instructions?.meta ?? {};
    return this.request("session/new", { cwd, mcpServers: [], ...instructions?.params, ...(Object.keys(meta).length ? { _meta: meta } : {}) }, ACP_SESSION_TIMEOUT_MS).then(asRecord);
  }

  protected async resumeSession(sessionId: string, cwd: string): Promise<Record<string, unknown> | undefined> {
    try {
      return asRecord(await this.request("session/resume", { sessionId, cwd, mcpServers: [] }, ACP_SESSION_TIMEOUT_MS));
    } catch (resumeError) {
      // agy answers a resume it cannot read with "Failed to read session ...;
      // retry, or load it with session/load", missing or not: a load tells.
      try {
        return asRecord(await this.request("session/load", { sessionId, cwd, mcpServers: [] }, ACP_SESSION_TIMEOUT_MS));
      } catch (loadError) {
        throw this.isSessionMissing(loadError) ? loadError : resumeError;
      }
    }
  }

  protected isSessionMissing(error: unknown): boolean {
    return isAntigravitySessionMissingError(errorText(error));
  }

  protected override compactPrompt(instructions: string | undefined): string {
    return buildAntigravityCompactPrompt(instructions);
  }

  /** Where agy's transcript ended when last read: kept across turns (a
   *  message typed into a turn opens one before that turn ends), so every
   *  turn's end reads what was written since the end before. */
  private transcriptMark?: AntigravityTranscriptMark;

  /** When each turn opened (to the second, as agy times its steps); the turn that ended last. */
  private readonly openedAt = new WeakMap<AcpTurn, string>();
  private lastEnded?: AcpTurn;

  /** The compactions and messages written since the last read. */
  private readTranscript(sessionId: string): AntigravityTranscriptStep[] {
    const read = antigravityCheckpointSince(geminiTranscriptPathForConversation(homedir(), sessionId), sessionId, this.transcriptMark);
    this.transcriptMark = read.mark;
    return read.steps;
  }

  /** agy writes its automatic compaction as it ends: read while a turn runs, it shows then, not at the turn's end. */
  private transcriptPoll?: NodeJS.Timeout;

  protected override turnOpened(turn: AcpTurn): void {
    this.openedAt.set(turn, new Date().toISOString().slice(0, 19));
    this.transcriptPoll ??= setInterval(() => {
      const running = this.turn;
      if (running && !running.ended && !running.compaction) this.countTurnSteps(running);
      else if (!running) this.transcriptPoll = void clearInterval(this.transcriptPoll);
    }, ANTIGRAVITY_TRANSCRIPT_POLL_MS).unref();
    if (this.transcriptMark?.sessionId === turn.sessionId) return;
    // New to the session: it reads on from where the chat last read it (WarmAgents.readMemberRecords); one agy
    // recorded meanwhile is counted. With no such mark, from the transcript's end.
    const read = this.launch.cli.warmAgents.takeRecordsMark?.(this.launch.scopeKey);
    this.transcriptMark = read?.sessionId === turn.sessionId ? read : undefined;
    for (const step of this.readTranscript(turn.sessionId)) if (step.checkpoint) this.launch.cli.warmAgents.noteMemberCompaction(this.launch.scopeKey);
  }

  /** agy compacted in the turn (a CHECKPOINT after its message, the first USER_INPUT made since it opened; with none
   *  read, one made since it opened): a `/compact` did what it was asked; any other turn ran agy's automatic compaction.
   *  One before it is the turn before's, written after that ended: a `/compact` that did what it was asked counted it. */
  protected override turnEnding(turn: AcpTurn): void {
    this.countTurnSteps(turn);
    this.lastEnded = turn;
  }

  /** Turns whose message the transcript was read past (readRecords mid-turn): every compaction read later is theirs. */
  private readonly messageRead = new WeakSet<AcpTurn>();

  private countTurnSteps(turn: AcpTurn): void {
    const opened = this.openedAt.get(turn) ?? "", steps = this.readTranscript(turn.sessionId), past = this.messageRead.has(turn);
    const message = steps.findIndex((step) => !step.checkpoint && step.at >= opened);
    const own = steps.flatMap((step, index) => step.checkpoint ? [past || (message >= 0 ? index > message : !step.at || step.at >= opened)] : []);
    if (message >= 0) this.messageRead.add(turn);
    if (own.includes(false) && !this.lastEnded?.compaction) this.compacted(turn, true);
    if (!own.includes(true)) return;
    turn.compactionRecorded = turn.compaction;
    this.compacted(turn);
  }

  override start(): WarmAgentEntry {
    return Object.assign(super.start(), { readRecords: () => this.readRecords() });
  }

  /** Before a message is made: one agy recorded in a turn that runs on (Send now; not a `/compact`: it waits for that) is
   *  counted now; between turns (or its process gone), one recorded after the last turn ended is that turn's, counted once (a
   *  failed `/compact` closes the process; an automatic one written late). Returns how far the transcript was read. */
  private readRecords(): AntigravityTranscriptMark | undefined {
    if (this.turn && !this.turn.ended && !this.turn.compaction) this.countTurnSteps(this.turn);
    if (this.turn && !this.turn.ended) return this.transcriptMark;
    const turn = this.lastEnded;
    const late = !this.turn && turn && this.readTranscript(turn.sessionId).some((step) => step.checkpoint);
    if (late && (!turn.compaction || (turn.compactionFailed && !turn.compactionRecorded))) {
      turn.compactionRecorded = turn.compaction;
      this.compacted(turn, false);
    }
    return this.transcriptMark;
  }

  /** Counted once, told at once (memberCompactionReported); agy's automatic compaction is a row, as in its terminal. */
  private compacted(turn: AcpTurn, automatic = !turn.compaction): void {
    this.launch.cli.warmAgents.noteMemberCompaction(this.launch.scopeKey);
    this.compactedAfterFigures(turn);
    if (!automatic) return;
    if (!turn.compaction) emitLiveOutput(turn.onOutput, "tool", "Conversation compacted\n", undefined, { activityKind: "status", activityStatus: "completed", activityDetail: "Automatic" });
    void this.launch.debugLogs?.write(`${this.names.log}.auto-compacted`, { sessionId: turn.sessionId });
  }

  protected async prepareSession(sessionId: string, opened: Record<string, unknown> | undefined): Promise<void> {
    const models = asRecord(opened?.models);
    this.model = stringField(models ?? {}, "currentModelId") ?? this.model;
    const desiredMode = antigravitySession(this.launch.kind, this.turnOptions).mode;
    await this.request("session/set_mode", { sessionId, modeId: desiredMode }, ACP_SESSION_TIMEOUT_MS);
    this.currentMode = desiredMode;
    const model = geminiModelId(this.launch.participant.model);
    if (model && model !== this.model) {
      await this.request("session/set_model", { sessionId, modelId: model }, ACP_SESSION_TIMEOUT_MS);
      this.model = model;
    }
  }

  /** agy's own question (ask_question): it leaves the call pending and ends
   *  its turn; the questions go to the User on a card, and her answer is
   *  its next prompt (agy 1.5.21, probed 2026-12-01). */
  private askedQuestion?: { toolCallId: string; userQuestion: ChatUserQuestionSet };

  protected override noteTurnUpdate(turn: AcpTurnTokens, update: Record<string, unknown>): void {
    const kind = stringField(update, "sessionUpdate");
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const messageId = stringField(update, "messageId")?.trim();
      if (messageId) turn.sessionCut = messageId;
      return;
    }
    const id = stringField(update, "toolCallId");
    if ((kind !== "tool_call" && kind !== "tool_call_update") || !id) return;
    if (stringField(update, "name") !== ANTIGRAVITY_ASK_QUESTION_TOOL && this.askedQuestion?.toolCallId !== id) return;
    const status = stringField(update, "status");
    if (status === "pending") {
      try {
        this.askedQuestion = { toolCallId: id, userQuestion: antigravityUserQuestionFromInput(asRecord(update.rawInput) ?? asRecord(update.args)) };
      } catch {
        this.askedQuestion = undefined;
      }
    } else if (status === "completed" || status === "failed") {
      if (this.askedQuestion?.toolCallId === id) this.askedQuestion = undefined;
    }
  }

  protected override turnResultExtras(): Partial<ParticipantRunResult> {
    const asked = this.askedQuestion;
    this.askedQuestion = undefined;
    return asked ? { askedUserQuestion: { userQuestion: asked.userQuestion, toolCallId: asked.toolCallId } } : {};
  }

  protected override async beforeTurn(sessionId: string): Promise<void> {
    // A question left from a turn before is answered by this prompt.
    this.askedQuestion = undefined;
    const desiredMode = antigravitySession(this.launch.kind, this.turnOptions).mode;
    if (desiredMode !== this.currentMode) {
      await this.request("session/set_mode", { sessionId, modeId: desiredMode }, ACP_SESSION_TIMEOUT_MS);
      this.currentMode = desiredMode;
    }
  }

  /** agy's own updates: its context (`usage_update`) and what the chat does not show (its commands, title, config and mode). */
  protected override handleOwnNotification(method: string, params: Record<string, unknown>): boolean {
    const update = method === "session/update" ? asRecord(params.update) : undefined;
    const kind = update ? stringField(update, "sessionUpdate") : undefined;
    if (!update || !kind) return false;
    if (kind === "usage_update") {
      const turn = this.runningTurn();
      const updateSessionId = stringField(params, "sessionId");
      // Another session's figures change nothing of this member's.
      if (updateSessionId && updateSessionId !== (turn?.sessionId ?? this.sessionId)) return true;
      if (typeof update.size === "number" && update.size > 0) this.windowTokens = update.size;
      const used = typeof update.used === "number" && update.used > 0 ? update.used : undefined;
      if (used !== undefined) {
        if (turn?.compaction) {
          const next = nextCompactionTokenState(turn.beforeTokens, turn.compactedTokens, used);
          turn.beforeTokens = next.beforeTokens;
          turn.compactedTokens = next.compactedTokens;
        } else if (turn) {
          turn.usedTokens = used; turn.usedAt = new Date().toISOString();
        }
      }
      return true;
    }
    if (kind === "current_mode_update") {
      const mode = stringField(update, "currentModeId");
      if (isAntigravityModeId(mode)) this.currentMode = mode;
      return true;
    }
    return kind === "available_commands_update" || kind === "session_info_update" || kind === "config_option_update";
  }

  protected toolActivity(update: Record<string, unknown>, previous: AcpToolActivity | undefined): AcpToolActivity | undefined {
    const name = stringField(update, "name");
    const args = asRecord(update.args) ?? asRecord(update.rawInput);
    const status = acpActivityStatus(stringField(update, "status"));
    const cwd = this.launch.repoPath;
    const row: AcpToolActivity | undefined = name ? { ...antigravityToolActivity(name, args, cwd), opens: sitesOpenedByAntigravityCall(name, args) } : previous;
    if (!row) return undefined;
    const command = name === "run_command" ? antigravityCommandLine(args) : undefined;
    // A command that ran reads "Ran …", as in agy; a call that failed keeps agy's reason.
    const label = status === "completed" && command !== undefined ? cliActivityLabel(`Ran ${cliOneLine(command)}`) : row.label;
    const reason = status === "failed" ? antigravityFailure(update) : undefined;
    const detail = [row.detail, reason].filter(Boolean).join("\n");
    return { ...row, label, ...(detail ? { detail } : {}), ...(status ? { status } : {}) };
  }

  /** agy's own step list (`update_steps`; agy 1.5.25 sends a `tool_call`,
   *  then a `tool_call_update` that completes it, both with the whole list):
   *  never a row, as agy shows it as its checklist; the plan once the call
   *  completed, so a list agy did not take changes nothing. */
  protected override toolPlan(update: Record<string, unknown>): { op?: PlanOp } | undefined {
    const kind = stringField(update, "sessionUpdate");
    const id = stringField(update, "toolCallId") ?? "";
    if (kind !== "tool_call" && kind !== "tool_call_update") return undefined;
    if (stringField(update, "name") !== ANTIGRAVITY_STEPS_TOOL && !this.stepLists.has(id)) return undefined;
    const op = antigravityStepsPlanOp(ANTIGRAVITY_STEPS_TOOL, asRecord(update.rawInput) ?? asRecord(update.args)) ?? this.stepLists.get(id);
    const status = stringField(update, "status");
    if (status !== "completed" && status !== "failed") {
      this.stepLists.set(id, op);
      return {};
    }
    this.stepLists.delete(id);
    return status === "completed" && op ? { op } : {};
  }

  protected autoAnswer(params: Record<string, unknown>): AcpAutoAnswer | undefined {
    return acpAutoAnswer(antigravityToolCallFacts(params), antigravitySession(this.launch.kind, this.turnOptions).policy);
  }

  protected contextUsage(usedTokens: number | undefined): AgentContextUsage | undefined {
    return acpContextUsage("gemini-cli", usedTokens, this.windowTokens, this.model);
  }
}

/** Why agy says a call failed (its `rawOutput`, "file does not exist"), on one line. */
function antigravityFailure(update: Record<string, unknown>): string | undefined {
  const raw = typeof update.rawOutput === "string" ? update.rawOutput : undefined;
  const line = raw?.split("\n").map((part) => part.trim()).filter(Boolean).join(" ");
  return line ? cliActivityDetail(line) : undefined;
}
