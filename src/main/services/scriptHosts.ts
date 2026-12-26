import type { ChatScriptsElsewhereOperation } from "../../shared/machineLink";
import { USER_COMPUTER_NAME } from "../../shared/memberSessionMove";
import {
  SCRIPT_DESKTOP_HOST_ID, type ChatScriptChangeRequest, type ScheduledScriptSummary, type ScriptChangeToolRequest, type ScriptRunRow
} from "../../shared/scripts";
import type { ScriptHub } from "./scriptHub";
import type { ScriptService } from "./scripts";
import { belongsToChat } from "./scripts/records/scriptRules";
import { REASON_MAX_CHARS } from "./scripts/constants";
import { trimmedString } from "./scripts/scriptText";
import type { ProposeScriptChangeInput, ProposeScriptChangeResult } from "./scripts/types";

/** A chat's tasks on the User's other computers, and what could not be read. */
export interface ScriptsElsewhereList {
  scripts: ScheduledScriptSummary[];
  /** Computers that did not answer and said nothing before. */
  unread: string[];
}

/** The scheduled tasks of a chat that run on another computer than the
 *  member asking about them. */
export type ScriptsElsewhere = (conversationId: string, operation: ChatScriptsElsewhereOperation) => Promise<unknown>;

/** The desktop's answer about tasks elsewhere than on `except` (itself, or
 *  the machine that asks): only this chat's, asked of the computer that has
 *  the task. */
export async function scriptsElsewhere(hub: ScriptHub, except: string, conversationId: string, operation: ChatScriptsElsewhereOperation): Promise<unknown> {
  const { scripts, unread } = await hub.elsewhere(except);
  const elsewhere = scripts.filter((item) => belongsToChat(item, conversationId));
  if (operation.op === "list") return { scripts: elsewhere, unread } satisfies ScriptsElsewhereList;
  const script = elsewhere.find((item) => item.id === operation.scriptId);
  if (!script) throw new Error(`That scheduled task is not in this chat${unread.length > 0 ? `, or runs on a computer that is not connected (${unread.join(", ")})` : ""}.`);
  if (script.hostReachable === false) throw new Error(`${script.hostLabel} is not connected right now; the task runs there.`);
  switch (operation.op) {
    case "runs": return hub.runs(script.hostId, script.id);
    case "setEnabled": return hub.setEnabled(script.hostId, script.id, operation.enabled);
    case "runNow": return hub.control(script.hostId, "runNow", script.id);
    case "delete": return hub.control(script.hostId, "delete", script.id);
  }
}

/** One task as a member reads it: no code, no key values. */
function scriptForAgent(item: ScheduledScriptSummary, elsewhere: boolean): Record<string, unknown> {
  return {
    scriptId: item.id,
    name: item.name,
    description: item.description,
    host: hostName(item, elsewhere),
    ...(elsewhere ? { runsElsewhere: true } : {}),
    ...(item.hostReachable === false ? { hostConnected: false } : {}),
    ...(item.moving ? { moving: true } : {}),
    schedule: item.scheduleText,
    status: item.health,
    enabled: item.enabled,
    approved: item.approved,
    lastRunAt: item.lastRunAt,
    lastRunStatus: item.lastRunStatus,
    nextRunAt: item.nextRunAt,
    lastError: item.lastError,
    keys: [
      ...item.secretNames.map((name) => ({ name, saved: item.savedSecretNames.includes(name) })),
      ...(item.environmentNames ?? []).map((name) => ({ name, fromEnvironment: true, saved: !(item.missingEnvironmentNames ?? []).includes(name) }))
    ],
    chats: item.permissions.chatIds.map((chatId) => ({ chatId, title: item.chatLabels[chatId] })),
    members: item.permissions.participantIds.map((pid) => item.participantLabels[pid] ?? pid),
    maxWakeupsPerHour: item.permissions.maxWakeupsPerHour,
    heldMessages: item.heldMessageCount
  };
}

/** "This Mac" is the User's computer to a member on a machine. */
const hostName = (item: ScheduledScriptSummary, elsewhere: boolean): string =>
  elsewhere && item.hostId === SCRIPT_DESKTOP_HOST_ID ? USER_COMPUTER_NAME : item.hostLabel;

/** Scheduled tasks as a chat's members work with them: those on this
 *  computer, and this chat's tasks on the User's other ones (the User,
 *  2026-12-26: a member that moved could not switch off its own task on the
 *  computer it left). */
export class ChatScripts {
  constructor(private readonly own: ScriptService, private readonly elsewhere: ScriptsElsewhere, private readonly onCreated?: () => void) {}

  // --- reading --------------------------------------------------------------

  async listForAgent(conversationId: string): Promise<{ scripts: Array<Record<string, unknown>>; note?: string }> {
    const own = (await this.own.list()).filter((item) => belongsToChat(item, conversationId));
    let others: ScriptsElsewhereList = { scripts: [], unread: [] };
    let note: string | undefined;
    try {
      others = await this.elsewhere(conversationId, { op: "list" }) as ScriptsElsewhereList;
      if (others.unread.length > 0) note = `Not listed: tasks on ${others.unread.join(", ")}, not connected right now.`;
    } catch (error) {
      note = `Only the tasks on this computer are listed: ${messageOf(error)}`;
    }
    return {
      scripts: [...own.map((item) => scriptForAgent(item, false)), ...others.scripts.map((item) => scriptForAgent(item, true))],
      ...(note ? { note } : {})
    };
  }

  async runs(id: string, conversationId: string, limit?: number): Promise<ScriptRunRow[]> {
    if (await this.own.has(id)) return this.own.runs(id, conversationId, limit);
    const rows = await this.elsewhere(conversationId, { op: "runs", scriptId: id }) as ScriptRunRow[];
    return rows.slice(0, Math.min(Math.max(limit ?? 20, 1), 100));
  }

  /** Whether a task of this chat is switched on now; undefined when unknown. */
  async isOn(id: string, conversationId: string): Promise<boolean | undefined> {
    const task = this.own.has(id).then((here) => here ? this.own.summary(id) : this.taskElsewhere(id, conversationId));
    return (await task.catch(() => undefined))?.enabled;
  }

  // --- changing -------------------------------------------------------------

  async proposeChange(input: ProposeScriptChangeInput): Promise<ProposeScriptChangeResult> {
    const { op, reason, scriptId } = (input.request ?? {}) as Partial<ScriptChangeToolRequest>;
    if (op === undefined || op === "create" || !scriptId || await this.own.has(scriptId)) return this.own.proposeChange(input);
    const script = await this.taskElsewhere(scriptId, input.conversationId);
    if (op === "update") {
      throw new Error(`"${script.name}" runs on ${hostName(script, true)}, and only a member there changes its code. You can switch it off or on, run it once, read its runs or delete it; to have it here, delete it there and create it on this computer.`);
    }
    if (op === "run_now") {
      if (!script.enabled) throw new Error("The task is switched off; ask the User to switch it on first.");
      await this.elsewhere(input.conversationId, { op: "runNow", scriptId });
      return { kind: "ran", scriptId, name: script.name };
    }
    if (op !== "enable" && op !== "disable" && op !== "delete") return this.own.proposeChange(input);
    if (!script.approved && op !== "delete") throw new Error("The task has not been approved yet.");
    const missingSecretNames = op === "enable" ? script.secretNames.filter((name) => !script.savedSecretNames.includes(name)) : [];
    const verb = op === "delete" ? "Delete" : op === "enable" ? "Switch on" : "Switch off";
    const why = trimmedString(reason, "reason", REASON_MAX_CHARS, false);
    return {
      kind: "approval",
      request: {
        kind: "script-change", op, scriptId, name: script.name, description: script.description,
        hostId: script.hostId, hostLabel: script.hostLabel, hostPhrase: script.hostPhrase, runtime: script.runtime, entry: script.entry,
        schedule: script.schedule, scheduleText: script.scheduleText, timeoutSeconds: script.timeoutSeconds, secretNames: script.secretNames,
        ...(script.environmentNames?.length ? { environmentNames: script.environmentNames } : {}),
        permissions: script.permissions, chatLabels: script.chatLabels, participantLabels: script.participantLabels,
        fileCount: 0, totalBytes: 0,
        ...(why ? { reason: why } : {}),
        ...(missingSecretNames.length > 0 ? { keysToEnter: missingSecretNames } : {})
      },
      summary: `${verb} the scheduled task "${script.name}" on ${script.hostPhrase}${missingSecretNames.length > 0 ? `; needs keys ${missingSecretNames.join(", ")}` : ""}`,
      missingSecretNames
    };
  }

  async assertApprovable(request: ChatScriptChangeRequest, conversationId: string): Promise<void> {
    if (await this.changedHere(request)) return this.own.assertApprovable(request);
    const script = await this.taskElsewhere(request.scriptId, conversationId);
    if (request.op !== "enable") return;
    const missing = script.secretNames.filter((name) => !script.savedSecretNames.includes(name));
    if (missing.length > 0) throw new Error(`Enter the ${missing.length === 1 ? "key" : "keys"} ${missing.join(", ")} on the desktop first.`);
  }

  async applyApproved(request: ChatScriptChangeRequest, conversationId: string): Promise<string> {
    if (await this.changedHere(request)) {
      const applied = await this.own.applyApproved(request);
      if (request.op === "create") this.onCreated?.();
      return applied;
    }
    await this.assertApprovable(request, conversationId);
    const { name, scriptId } = request;
    if (request.op === "delete") {
      await this.elsewhere(conversationId, { op: "delete", scriptId });
      return `Deleted the scheduled task "${name}" on ${request.hostPhrase}.`;
    }
    const enabled = request.op === "enable";
    await this.elsewhere(conversationId, { op: "setEnabled", scriptId, enabled });
    return enabled ? `Switched on the scheduled task "${name}" on ${request.hostPhrase}. ${request.scheduleText}.` : `Switched off the scheduled task "${name}" on ${request.hostPhrase}.`;
  }

  /** Switches a task on or off as it is, without a proposal (an unrecorded
   *  switch put back). */
  async setEnabled(id: string, enabled: boolean, conversationId: string): Promise<void> {
    if (await this.own.has(id)) await this.own.setEnabled(id, enabled);
    else await this.elsewhere(conversationId, { op: "setEnabled", scriptId: id, enabled });
  }

  attachApproval(scriptId: string, approvalId: string, revisionId: string | undefined): Promise<void> {
    return this.own.attachApproval(scriptId, approvalId, revisionId);
  }

  rejectPending(request: ChatScriptChangeRequest): Promise<void> {
    return this.own.rejectPending(request);
  }

  dropReplacedProposal(request: ChatScriptChangeRequest): Promise<void> {
    return this.own.dropReplacedProposal(request);
  }

  // --- where a task is ------------------------------------------------------

  /** Code is installed only where it was proposed; anything else is done
   *  where the task is now, wherever its card was raised. */
  private async changedHere(request: ChatScriptChangeRequest): Promise<boolean> {
    return request.op === "create" || request.op === "update" || this.own.has(request.scriptId);
  }

  private async taskElsewhere(id: string, conversationId: string): Promise<ScheduledScriptSummary> {
    const { scripts, unread } = await this.elsewhere(conversationId, { op: "list" }) as ScriptsElsewhereList;
    const script = scripts.find((item) => item.id === id);
    if (!script) throw new Error(`That scheduled task is not in this chat${unread.length > 0 ? `, or runs on a computer that is not connected (${unread.join(", ")})` : ""}.`);
    return script;
  }
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
