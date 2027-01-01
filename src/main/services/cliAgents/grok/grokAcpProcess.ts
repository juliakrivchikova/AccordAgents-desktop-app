import type { AgentContextUsage } from "../../../../shared/types";
import type { WarmAgentEntry } from "../types";
import { asRecord, stringField } from "../runs/records";
import { ACP_SESSION_TIMEOUT_MS, AcpAgentProcess, type AcpAgentNames, type AcpToolActivity, type AcpTurn, type AcpTurnTokens } from "../acp/acpAgentProcess";
import type { AcpAutoAnswer } from "../acp/acpRights";
import { acpSystemPromptWay, type AcpSessionInstructions } from "../acp/acpSystemPrompt";
import { grokAutoAnswer, grokMcpServers, grokPermissionPolicy, grokSessionMeta, grokSessionMode } from "./grokLaunch";
import {
  GROK_CANCEL_META, GROK_INITIALIZE_META, GROK_PERMISSION_METHOD, GROK_PLAN_APPROVAL_METHOD, grokContextUsage, grokModelState,
  grokToolActivity, isGrokSessionMissing, noteGrokBegunCalls, type GrokBegunCalls
} from "./grokAcpEvents";
import { endCliStatusRow, errorText, type CliStatusRows } from "../runs/outputText";
import { handleGrokNotice } from "./grokNotices";
import { GROK_USER_QUESTION_METHOD } from "../../../../shared/codexApproval";
import { sessionsCompactionLineText } from "../../../../shared/mainSession";
import { GROK_ASK_USER_QUESTION_CANCELLED } from "../../../../shared/userQuestions";

/** How long Grok has to say it took a message into its turn (it answers at
 *  once): with no answer by then the message is not taken and runs on its own. */
const GROK_INTERJECT_TIMEOUT_MS = 30_000;
/** The prompts of the app's own `session/prompt` Grok named, kept this long. */
const GROK_APP_PROMPT_IDS_KEPT = 20;

const GROK_NAMES: AcpAgentNames = {
  process: "grok agent",
  cli: "grok",
  display: "Grok",
  log: "cli.grok",
  permissionMethod: GROK_PERMISSION_METHOD
};

/**
 * One live `grok agent stdio` process (grok 1.0.92), on the shared ACP
 * client (AcpAgentProcess). Its session resumes with `session/resume` (Grok
 * answers it without replaying the history); its mode comes with the session
 * (grokSessionMeta, Plan as `session/set_mode`); its plan approval
 * (`_x.ai/exit_plan_mode`) is a card of its own; its model and context window
 * come with its `_x.ai` updates. The protocol details follow T3 Code's Grok
 * provider (MIT).
 */
/** How long Grok may take to read its plugins again. */
const GROK_PLUGINS_RELOAD_TIMEOUT_MS = 30_000;

export class GrokAcpProcess extends AcpAgentProcess {
  protected readonly names = GROK_NAMES;
  private model?: string;
  private windowTokens?: number;
  private inPlan = false;
  /** GROK_INTERJECT_TIMEOUT_MS; tests shorten it. */
  static interjectTimeoutMs = GROK_INTERJECT_TIMEOUT_MS;
  /** Grok's ids of the prompts the app sent (`_x.ai/queue/changed`). */
  private readonly appPromptIds = new Set<string>();
  /** Its status lines (grokNotices.ts): they end with the turn. */
  private readonly rows: CliStatusRows = {};
  /** The calls its model is writing now (noteGrokBegunCalls). */
  private readonly begunCalls: GrokBegunCalls = { ids: new Set() };

  /** A message sent now joins the running turn, as Grok's own Send now in
   *  its agents window does ("delivered at the next tool call", the turn not
   *  cut): `_x.ai/interject` (probed on grok 1.0.98, 2026-12-02). */
  protected override readonly takesMessagesMidTurn = true;

  protected override initializeMeta(): Record<string, unknown> {
    return GROK_INITIALIZE_META;
  }

  /** Its plugins and its member's skills folder read again from disk, as
   *  `/plugins reload` does, the session kept: `_x.ai/plugins/reload`
   *  (probed on grok 1.0.106, 2026-12-09; a skill added to a `--plugin-dir`
   *  is not seen before it; grok 1.0.92 has it and `--plugin-dir` too). A
   *  process with no session yet reads them as it opens one. */
  override start(): WarmAgentEntry {
    const entry = super.start();
    entry.reloadPlugins = async (signal) => {
      if (!this.sessionId) return;
      const reloading = this.request("_x.ai/plugins/reload", { sessionId: this.sessionId }, GROK_PLUGINS_RELOAD_TIMEOUT_MS);
      // Stop does not wait for it (the turn it comes before ends).
      await new Promise<void>((resolve, reject) => {
        const stop = () => reject(new Error("Stopped before Grok read its plugins again."));
        if (signal?.aborted) return stop();
        signal?.addEventListener("abort", stop, { once: true });
        reloading.then(() => resolve(), reject).finally(() => signal?.removeEventListener("abort", stop));
      });
    };
    return entry;
  }

  /** `_x.ai/interject` with the message's text and pictures: Grok answers
   *  `queued` at once and reads it in the same turn, at its next tool result
   *  or after the reply it is writing; with no turn running any more, it runs
   *  it as a prompt of its own (`interject-fallback-…`), which ends with
   *  `_x.ai/session/prompt_complete`. */
  protected override sendIntoTurn(running: AcpTurn, next: AcpTurn, blocks: Array<Record<string, unknown>>, refused: (error: Error) => boolean): void {
    const text = blocks.filter((block) => block.type === "text").map((block) => String(block.text ?? "")).join("\n\n");
    const pictures = blocks.filter((block) => block.type !== "text");
    let settled = false;
    const refuse = (failure: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const handled = refused(failure);
      next.joining = false;
      if (!handled) next.reject(failure);
    };
    const take = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.joinedWithoutPrompt(running, next);
    };
    next.joining = true;
    const waitMs = GrokAcpProcess.interjectTimeoutMs;
    // No answer in time: Grok is stuck or never got it. Not taken: the
    // message runs on its own (a late answer is not heard), never lost.
    const timer = setTimeout(() => {
      void this.launch.debugLogs?.write("cli.grok.interject-unanswered", { sessionId: next.sessionId, waitedMs: waitMs });
      if (next.joining) refuse(new Error(`Grok did not answer the message in ${waitMs} ms.`));
    }, waitMs);
    timer.unref();
    // Taken over as Grok's answer is read: what it sends after it (in the same
    // read too) is the message's.
    this.request("_x.ai/interject", { sessionId: next.sessionId, text, ...(pictures.length > 0 ? { content: pictures } : {}) }, undefined, (result) => {
      const answer = asRecord(result);
      const status = stringField(asRecord(answer?.result) ?? answer ?? {}, "status");
      if (status && status !== "queued") refuse(new Error(`Grok did not take the message (${status}).`));
      else take();
    }).catch((error) => {
      if (next.joining) refuse(error instanceof Error ? error : new Error(String(error)));
    });
  }

  protected override onInitialized(result: Record<string, unknown> | undefined): void {
    this.noteModelState(asRecord(result?._meta)?.modelState);
    this.instructionsWay = acpSystemPromptWay(result, "grok");
  }

  protected newSession(cwd: string, instructions?: AcpSessionInstructions): Promise<Record<string, unknown> | undefined> {
    return this.request("session/new", {
      cwd, mcpServers: grokMcpServers(this.launch.options), ...instructions?.params, _meta: { ...this.sessionMeta(), ...instructions?.meta }
    }, ACP_SESSION_TIMEOUT_MS).then(asRecord);
  }

  protected resumeSession(sessionId: string, cwd: string): Promise<Record<string, unknown> | undefined> {
    return this.request("session/resume", { sessionId, cwd, mcpServers: grokMcpServers(this.launch.options), _meta: this.sessionMeta() }, ACP_SESSION_TIMEOUT_MS).then(asRecord);
  }

  protected isSessionMissing(error: unknown): boolean {
    return isGrokSessionMissing(errorText(error));
  }

  private sessionMeta(): Record<string, boolean> {
    return grokSessionMeta(grokSessionMode(this.launch.kind, this.launch.options));
  }

  protected async prepareSession(sessionId: string, opened: Record<string, unknown> | undefined, resumed: boolean): Promise<void> {
    this.noteModelState(opened?.models);
    // Plan is Grok's conversation mode (its Shift+Tab cycle's Plan); a session
    // resumed out of Plan is put back in its ordinary mode.
    const mode = grokSessionMode(this.launch.kind, this.launch.options);
    if (mode.plan || resumed) {
      await this.request("session/set_mode", { sessionId, modeId: mode.plan ? "plan" : "default" }, ACP_SESSION_TIMEOUT_MS);
      this.inPlan = mode.plan;
    }
    await this.applyModelChoice(sessionId, opened);
  }

  /** The member's model and effort, as Grok's own config options (its
   *  `/model` and `/effort`); none set, the session keeps Grok's own. An
   *  effort the model does not take (Extra High on grok-4.5) Grok refuses
   *  ("unknown reasoning_effort value"): it is not sent, and the model keeps
   *  its own effort, as when the model is switched in Grok's terminal. */
  private async applyModelChoice(sessionId: string, setup: Record<string, unknown> | undefined): Promise<void> {
    let options = grokConfigOptions(setup);
    const model = this.launch.participant.model?.trim();
    if (model && model !== grokConfigValue(options, "model")) {
      const changed = await this.request("session/set_config_option", { sessionId, configId: "model", value: model }, ACP_SESSION_TIMEOUT_MS);
      this.model = model;
      const after = grokConfigOptions(asRecord(changed));
      if (after.length > 0) options = after;
    }
    const effort = this.launch.participant.reasoningEffort;
    if (!effort || effort === grokConfigValue(options, "reasoning_effort")) return;
    const offered = grokConfigChoices(options, "reasoning_effort");
    if (offered.length > 0 && !offered.includes(effort)) {
      void this.launch.debugLogs?.write("cli.grok.effort-not-offered", { model: model ?? grokConfigValue(options, "model"), effort, offered });
      return;
    }
    await this.request("session/set_config_option", { sessionId, configId: "reasoning_effort", value: effort }, ACP_SESSION_TIMEOUT_MS);
  }

  protected override handleOwnNotification(method: string, params: Record<string, unknown>): boolean {
    if (method === "_x.ai/models/update") {
      this.noteModelState(params);
      return true;
    }
    if (method === "_x.ai/queue/changed") {
      // The prompt Grok runs for the app's own `session/prompt` (its answer
      // not read yet): its prompt_complete never ends a prompt of Grok's own.
      const id = stringField(params, "runningPromptId");
      if (id && stringField(params, "sessionId") === this.sessionId && this.appPromptRunning()) {
        this.appPromptIds.add(id);
        for (const old of this.appPromptIds) {
          if (this.appPromptIds.size <= GROK_APP_PROMPT_IDS_KEPT) break;
          this.appPromptIds.delete(old);
        }
      }
      return false;
    }
    if (method === "_x.ai/session/prompt_complete") {
      const promptId = stringField(params, "promptId");
      // A late end of the app's own prompt is not the end of Grok's own one.
      if (promptId && this.appPromptIds.delete(promptId)) return true;
      if (stringField(params, "sessionId") === this.sessionId) this.endOwnPrompt(stringField(params, "stopReason") ?? "end_turn");
      return true;
    }
    const turn = this.turn, sid = stringField(params, "sessionId");
    // Another session's (a subagent's) changes nothing of this member's.
    const mine = turn?.sessionId ?? this.sessionId;
    if (sid && mine && sid !== mine && (method === "_x.ai/session_notification" || method.startsWith("_x.ai/mcp"))) return true;
    const out = turn ? (turn.compaction ? undefined : turn.onOutput) : this.startOutput;
    if (method === "_x.ai/session_notification" || (method === "session/update" && sid === mine)) noteGrokBegunCalls(this.begunCalls, asRecord(params.update) ?? {}, out);
    if (handleGrokNotice(method, params, this.rows, out, (what, data) => void this.launch.debugLogs?.write(`cli.grok.${what}`, data))) return true;
    if (method === "_x.ai/session_notification") {
      const update = asRecord(params.update);
      const after = update?.tokens_after;
      if (stringField(update ?? {}, "sessionUpdate") === "auto_compact_completed") {
        if (turn?.compaction) {
          // Grok's own record that it compacted: counted even if the command then
          // fails, and told at once (memberCompactionReported, for a restart).
          turn.compactionRecorded = true;
          this.launch.cli.warmAgents.noteMemberCompaction(this.launch.scopeKey);
          if (typeof after === "number") turn.compactedTokens = after;
        } else {
          // Its own compaction, a line in the turn as in its terminal (Grok 1.0.112): the one it started, ended.
          this.launch.cli.warmAgents.noteMemberCompaction(this.launch.scopeKey);
          if (this.rows.compactionRow) endCliStatusRow(this.rows, out, "completed", "compactionRow", sessionsCompactionLineText("grok-cli"));
          else this.emitStatusActivity(sessionsCompactionLineText("grok-cli"));
        }
      }
      return true;
    }
    const modeUpdate = method === "session/update" ? asRecord(params.update) : undefined;
    if (modeUpdate && stringField(modeUpdate, "sessionUpdate") === "current_mode_update" && stringField(params, "sessionId") === this.sessionId) {
      if (stringField(modeUpdate, "currentModeId") === "plan") this.inPlan = true;
      else this.leftPlan();
      return true;
    }
    return false;
  }

  protected override turnEnding(turn: AcpTurn, failed: boolean): void {
    this.begunCalls.ids.clear();
    endCliStatusRow(this.rows, turn.onOutput, failed ? "failed" : "completed");
    endCliStatusRow(this.rows, turn.onOutput, "failed", "compactionRow");
    endCliStatusRow(this.rows, turn.onOutput, "remove", "mcpRow");
  }

  protected override noteTurnUpdate(turn: AcpTurnTokens, _update: Record<string, unknown>, params: Record<string, unknown>): void {
    const totalTokens = asRecord(params._meta)?.totalTokens;
    if (typeof totalTokens === "number" && totalTokens > 0) turn.usedTokens = totalTokens;
  }

  protected override notePromptResult(turn: AcpTurnTokens, result: Record<string, unknown>): void {
    const total = asRecord(result._meta)?.totalTokens;
    if (typeof total === "number" && total > 0 && !turn.compaction) turn.usedTokens = total;
  }

  protected toolActivity(update: Record<string, unknown>, previous: AcpToolActivity | undefined): AcpToolActivity | undefined {
    return grokToolActivity(update, previous);
  }

  protected autoAnswer(params: Record<string, unknown>): AcpAutoAnswer | undefined {
    return grokAutoAnswer(params, grokPermissionPolicy(this.launch.kind, this.launch.options));
  }

  /** Grok's plan approval and its question tool go to the chat as cards of
   *  their own. */
  protected override handleOwnRequest(id: number | string, method: string, params: Record<string, unknown>): boolean {
    if (method === "_x.ai/ask_user_question" || method === "x.ai/ask_user_question") {
      void this.askUser(id, GROK_USER_QUESTION_METHOD, params, () => GROK_ASK_USER_QUESTION_CANCELLED, () => GROK_ASK_USER_QUESTION_CANCELLED);
      return true;
    }
    if (method !== "_x.ai/exit_plan_mode" && method !== "x.ai/exit_plan_mode") return false;
    void this.askUser(id, GROK_PLAN_APPROVAL_METHOD, params, () => ({ outcome: "request_changes" }));
    return true;
  }

  /** Grok leaves Plan on an approved or quit plan, as its dialog does: the
   *  member's saved mode follows (CliAgentWarmOptions.onCliPermissionMode). */
  protected override onAnswerDelivered(method: string, result: unknown): void {
    if (method !== GROK_PLAN_APPROVAL_METHOD) return;
    const outcome = stringField(asRecord(result) ?? {}, "outcome");
    if (outcome === "approved" || outcome === "abandoned") this.leftPlan();
  }

  private leftPlan(): void {
    if (!this.inPlan) return;
    this.inPlan = false;
    try {
      this.launch.options.warm?.onCliPermissionMode?.("default");
    } catch {
      // The member's saved mode is the chat's to keep; the process goes on.
    }
  }

  protected override cancelMeta(): Record<string, unknown> {
    return GROK_CANCEL_META;
  }

  protected contextUsage(usedTokens: number | undefined): AgentContextUsage | undefined {
    return grokContextUsage(usedTokens, this.windowTokens, this.model);
  }

  private noteModelState(value: unknown): void {
    const state = grokModelState(value);
    if (state.model) this.model = state.model;
    if (state.windowTokens) this.windowTokens = state.windowTokens;
  }
}

/** Grok's session config options (`configOptions` of session/new, load and
 *  set_config_option). */
function grokConfigOptions(result: Record<string, unknown> | undefined): Record<string, unknown>[] {
  return Array.isArray(result?.configOptions) ? result.configOptions.map(asRecord).filter((option): option is Record<string, unknown> => Boolean(option)) : [];
}

function grokConfigValue(options: Record<string, unknown>[], id: string): string | undefined {
  const option = options.find((item) => stringField(item, "id") === id);
  return option ? stringField(option, "currentValue") : undefined;
}

/** The values a config option offers now (`options: [{ value, name }]`). */
function grokConfigChoices(options: Record<string, unknown>[], id: string): string[] {
  const option = options.find((item) => stringField(item, "id") === id);
  const choices = Array.isArray(option?.options) ? option.options : [];
  return choices.map((choice) => {
    const record = asRecord(choice);
    return record ? stringField(record, "value") ?? stringField(record, "id") : undefined;
  }).filter((value): value is string => Boolean(value));
}
