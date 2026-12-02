import type { AgentContextUsage } from "../../../../shared/types";
import { asRecord, stringField } from "../runs/records";
import { ACP_SESSION_TIMEOUT_MS, AcpAgentProcess, type AcpAgentNames, type AcpToolActivity, type AcpTurnTokens } from "../acp/acpAgentProcess";
import type { AcpAutoAnswer } from "../acp/acpRights";
import { grokAutoAnswer, grokMcpServers, grokPermissionPolicy, grokSessionMeta, grokSessionMode } from "./grokLaunch";
import {
  GROK_CANCEL_META, GROK_INITIALIZE_META, GROK_PERMISSION_METHOD, GROK_PLAN_APPROVAL_METHOD, grokContextUsage, grokModelState,
  grokToolActivity, isGrokSessionMissing
} from "./grokAcpEvents";
import { errorText } from "../runs/outputText";
import { GROK_USER_QUESTION_METHOD } from "../../../../shared/codexApproval";
import { GROK_ASK_USER_QUESTION_CANCELLED } from "../../../../shared/userQuestions";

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
export class GrokAcpProcess extends AcpAgentProcess {
  protected readonly names = GROK_NAMES;
  private model?: string;
  private windowTokens?: number;
  private inPlan = false;

  protected override initializeMeta(): Record<string, unknown> {
    return GROK_INITIALIZE_META;
  }

  protected override onInitialized(result: Record<string, unknown> | undefined): void {
    this.noteModelState(asRecord(result?._meta)?.modelState);
  }

  protected newSession(cwd: string): Promise<Record<string, unknown> | undefined> {
    return this.request("session/new", { cwd, mcpServers: grokMcpServers(this.launch.options), _meta: this.sessionMeta() }, ACP_SESSION_TIMEOUT_MS).then(asRecord);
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
    if (method === "_x.ai/session_notification") {
      const update = asRecord(params.update);
      const after = update?.tokens_after;
      const turn = this.runningTurn();
      if (turn?.compaction && stringField(update ?? {}, "sessionUpdate") === "auto_compact_completed" && typeof after === "number") {
        turn.compactedTokens = after;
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
