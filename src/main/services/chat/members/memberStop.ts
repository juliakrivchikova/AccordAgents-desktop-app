import { randomUUID } from "node:crypto";
import { newOpId } from "../../chatServerOps";
import type { HubTurn } from "../../../../shared/hubOps";
import type { ChatMemberStopNote, ChatParticipant, Conversation } from "../../../../shared/types";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import { isMainSessionParticipant } from "../../../../shared/mainSession";
import { MEMBER_RESTART_TURN_KIND, type MemberRestartTurnRequest } from "../../../../shared/memberRestart";
import { CliAgentRunner } from "../../cliAgents";
import { participantForMentionHandle } from "../choices/mentions";
import { compactionAnchor } from "../compaction/compactionText";
import { chatParticipants } from "./identity";
import { MEMBER_STOP } from "../requests/requestAnswers";
import { createChatMessage } from "../store/messages";
import type { ChatAppMcpActor } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How long a Stop waits for the member's runs to end before it says what still runs. */
const STOP_WAIT_MS = 10_000;
/** How long, after its processes were killed, it waits for the runs to end. */
const KILL_WAIT_MS = 5_000;
/** How long a Stop of a member on another device waits for that device. */
const REMOTE_STOP_WAIT_MS = 45_000;
const POLL_MS = 200;

/** What a Stop came to where the member runs. */
export interface MemberStopResult {
  stopped: boolean;
  /** What still runs, in words, when it did not stop. */
  still: string[];
  /** Processes of its killed (force). */
  killedProcesses?: number;
}

/**
 * The chat's main session stops any member (app_chat_stop_participant; the
 * User, 2026-11-30: «главная сессия должна иметь возможность остановить
 * любого участника. и если вдруг что-то пошло не так и он не
 * останавливается - ... just kill»). A Stop is the User's Stop of the
 * member, and more: its running turn, the tasks it waits in and its
 * background work end, and the result says whether nothing of it runs any
 * more. With force the member's own processes are killed by the identities
 * the app started them with (WarmAgentClose.killWarmAgent), never by a name.
 * A member on another device is stopped there, through the User's server,
 * as its restart is (a restart turn that carries `stop`). The chat shows a
 * line that the main session stopped or killed it, on every device.
 */
export class MemberStop {
  private readonly stopping = new Set<string>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "backgroundTasks" | "host" | "machineSupport" | "requestSettling" | "runCancel" | "serverLink" | "serverTurns" | "store"
      | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs">
  ) {}

  async stopParticipantFromTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const members = chatParticipants(conversation);
    const caller = members.find((participant) => participant.id === actor.participantId);
    if (!caller) return refused("rejected", "The requesting member is no longer in this chat.");
    if (!hasChatAppToolCapability(actor.capabilities, "participants.control") || !isMainSessionParticipant(conversation.metadata, caller.id)) {
      return refused("rejected", "Only the chat's main session stops other members.");
    }
    const record = rawRequest && typeof rawRequest === "object" && !Array.isArray(rawRequest) ? rawRequest as Record<string, unknown> : {};
    const handle = typeof record.target === "string" ? record.target.trim().replace(/^@/, "") : "";
    const force = record.force === true;
    const reason = typeof record.reason === "string" && record.reason.trim() ? record.reason.trim().slice(0, 300) : undefined;
    if (!handle) return refused("invalid_request", "target is required.");
    const target = participantForMentionHandle(members, handle);
    if (!target) return refused("not_found", `There is no member @${handle} in this chat.`);
    if (target.id === caller.id) return refused("rejected", "You do not stop yourself; end your turn instead.");
    const key = `${conversation.id}\u0000${target.id}`;
    if (this.stopping.has(key)) return refused("busy", `@${target.handle} is being stopped already.`);
    this.stopping.add(key);
    void this.deps.debugLogs.write("chat.member-stop.requested", {
      conversationId: conversation.id, participantId: caller.id, targetParticipantId: target.id, force, here: this.chat.host.runsHere(target)
    });
    try {
      const result = this.chat.host.runsHere(target)
        ? await this.stopHere(conversation.id, target, force)
        : await this.stopElsewhere(conversation, target, caller, force);
      // Killed only when processes of its were killed here; on another device
      // the stop says only whether it stopped.
      const outcome: ChatMemberStopNote["outcome"] = !result.stopped ? "running" : force && (result.killedProcesses ?? 0) > 0 ? "killed" : "stopped";
      await this.writeLine(conversation.id, { byParticipantId: caller.id, byHandle: caller.handle, participantId: target.id, handle: target.handle,
        outcome, ...(reason ? { reason } : {}) }, result.still);
      void this.deps.debugLogs.write("chat.member-stop.done", {
        conversationId: conversation.id, targetParticipantId: target.id, force, stopped: result.stopped, still: result.still, killedProcesses: result.killedProcesses
      });
      return {
        ok: true,
        status: outcome,
        stopped: result.stopped,
        target: `@${target.handle}`,
        ...(result.killedProcesses !== undefined ? { killedProcesses: result.killedProcesses } : {}),
        ...(result.still.length > 0 ? { stillRunning: result.still } : {}),
        next: result.stopped
          ? `Nothing of @${target.handle} runs any more.${force ? " Its next turn starts its CLI again in the same session." : ""}`
          : force
            ? `@${target.handle} did not stop even ${(result.killedProcesses ?? 0) > 0 ? "after its processes were killed" : "with force"}: ${result.still.join("; ")}. Tell User.`
            : `@${target.handle} has not stopped: ${result.still.join("; ")}. Call app_chat_stop_participant again with force: true to kill its processes.`
      };
    } finally {
      this.stopping.delete(key);
    }
  }

  /**
   * Stops a member that runs on this device: as the User's Stop on it (each
   * of its runs), its waiting tasks, then its background work (its CLI
   * process closes, as Restart with its background tasks does). With force
   * its processes are killed at once. Then says what, if anything, still runs.
   */
  async stopHere(conversationId: string, target: Pick<ChatParticipant, "id" | "handle">, force: boolean): Promise<MemberStopResult> {
    const runIds = this.memberRuns(conversationId, target.id);
    for (const runId of runIds) this.chat.runCancel.cancelRun(runId, MEMBER_STOP);
    const notStopped: string[] = [];
    await this.chat.requestSettling.stopWaitingTasks({ conversationId, participantId: target.id }).catch((error) => {
      notStopped.push(`its waiting tasks could not be stopped (${error instanceof Error ? error.message : String(error)})`);
    });
    const runner = this.deps.cliRunner as Partial<Pick<CliAgentRunner, "closeWarmAgents" | "endOrphanedMemberProcesses" | "killMemberProcesses" | "memberProcessAnswering">>;
    // What a supervisor of its left running when it died (with an earlier run
    // of the app, or lost by this one): no turn knows it and nothing reads it,
    // so either Stop ends it.
    const orphans = await runner.endOrphanedMemberProcesses?.call(this.deps.cliRunner, conversationId, target.id).catch((error: unknown) => {
      notStopped.push(`its processes left running by a lost supervisor could not be stopped (${error instanceof Error ? error.message : String(error)})`);
      return undefined;
    });
    if (orphans && orphans.survivors > 0) notStopped.push(`${orphans.survivors} of its processes left running by a lost supervisor still run`);
    // Never "stopped" without proof: what could not be checked, or not be
    // proven its own, is said, with what User can do about it.
    if (orphans?.unproven.length) {
      notStopped.push(`processes ${orphans.unproven.join(", ")} remain in the process group of its earlier CLI, which is gone with everything it recorded, so they cannot be proven its own and were left running; they do not hold its next turn, and User can end them if they are its own`);
    }
    if (orphans?.unchecked) notStopped.push(`what a lost supervisor of its may have left running could not be checked: ${orphans.unchecked}`);
    let killedProcesses: number | undefined;
    if (force) {
      const killed = await runner.killMemberProcesses?.call(this.deps.cliRunner, conversationId, target.id, "main-session-kill")
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          notStopped.push(`its processes could not be killed (${message})`);
          void this.deps.debugLogs.write("chat.member-stop.kill-failed", { conversationId, targetParticipantId: target.id, message });
          return undefined;
        });
      killedProcesses = (killed?.processes ?? 0) + (orphans?.processes ?? 0);
      if (killed && killed.survivors > 0) notStopped.push(`${killed.survivors} of its processes survived SIGKILL`);
      await this.until(() => this.memberRuns(conversationId, target.id).length === 0, KILL_WAIT_MS);
    } else {
      await this.until(() => this.memberRuns(conversationId, target.id).length === 0, STOP_WAIT_MS);
      // Background work outlives a Stop in the member's CLI: its process
      // closes for it, with everything it started (captured by pid).
      if (this.backgroundTaskCount(conversationId, target.id) > 0 && this.memberRuns(conversationId, target.id).length === 0) {
        await runner.closeWarmAgents?.call(this.deps.cliRunner, conversationId, target.id, "main-session-stop").catch((error) => {
          notStopped.push(`its CLI process did not close (${error instanceof Error ? error.message : String(error)})`);
        });
      }
    }
    const still = [...notStopped, ...this.stillRunning(conversationId, target.id, runner)];
    return { stopped: still.length === 0, still, ...(killedProcesses !== undefined ? { killedProcesses } : {}) };
  }

  /** What of the member still runs here. */
  private stillRunning(conversationId: string, participantId: string, runner: Partial<Pick<CliAgentRunner, "memberProcessAnswering">>): string[] {
    const still: string[] = [];
    const runs = this.memberRuns(conversationId, participantId).length;
    if (runs > 0) still.push(runs === 1 ? "its turn still runs" : `${runs} of its turns still run`);
    if (runner.memberProcessAnswering?.call(this.deps.cliRunner, conversationId, participantId)) still.push("its CLI is still answering");
    const tasks = this.backgroundTaskCount(conversationId, participantId);
    if (tasks > 0) still.push(tasks === 1 ? "a background task still runs" : `${tasks} background tasks still run`);
    return still;
  }

  private memberRuns(conversationId: string, participantId: string): string[] {
    const ids = new Set(this.chat.turnQueue.runningTurnRunIds(conversationId, participantId));
    for (const [runId, meta] of this.chat.activeRuns.chatRunMeta) {
      if (meta.conversationId === conversationId && meta.participantId === participantId) ids.add(runId);
    }
    return [...ids].filter((runId) => [...(this.chat.activeRuns.chatRunControllers.get(runId) ?? [])].length > 0 ||
      this.chat.turnQueue.runningTurnRunIds(conversationId, participantId).includes(runId));
  }

  private backgroundTaskCount(conversationId: string, participantId: string): number {
    return this.chat.backgroundTasks.memberBackgroundTasks.get(conversationId)?.get(participantId)?.tasks.length ?? 0;
  }

  /**
   * A member on another device (a cloud machine, or the computer for a main
   * session on a machine): its turns are stopped on the User's server, its
   * waiting tasks as the User's Stop stops them, and the rest where it runs,
   * as a restart turn that carries `stop` (that device ends it done only when
   * nothing of the member runs any more).
   */
  private async stopElsewhere(conversation: Conversation, target: ChatParticipant, caller: ChatParticipant, force: boolean): Promise<MemberStopResult> {
    const link = this.chat.serverLink.current;
    if (!link) return { stopped: false, still: [`@${target.handle} runs on another device, which this one reaches only through your server; it is not linked to it yet`] };
    const machineId = target.homeMachineId;
    const machineName = machineId ? link.machineName(machineId) ?? "its machine" : "the computer";
    // Its turns, wherever they were asked from: stopped on the server.
    const claimed = [...this.chat.serverTurns.serverTurnStates.values()].filter((turn) =>
      turn.conversationId === conversation.id && turn.participantId === target.id && (turn.state === "claimed" || turn.state === "requested"));
    if (claimed.length > 0) {
      await link.enqueue(claimed.map((turn) => ({
        opId: newOpId(), kind: "turn.stop" as const, conversationId: conversation.id, runId: turn.runId, messageId: turn.messageId, participantId: turn.participantId, memberStop: true
      }))).catch(() => undefined);
    }
    for (const runId of this.memberRuns(conversation.id, target.id)) this.chat.runCancel.cancelRun(runId, MEMBER_STOP);
    const notStopped: string[] = [];
    await this.chat.requestSettling.stopWaitingTasks({ conversationId: conversation.id, participantId: target.id }).catch((error) => {
      notStopped.push(`its waiting tasks could not be stopped (${error instanceof Error ? error.message : String(error)})`);
    });
    // Asked even when this computer has no connection to the machine: the
    // machine may still run, and it hears the server, not this computer.
    const support = machineId ? this.chat.machineSupport.machineMemberRestartSupport?.(machineId, "stop") ?? "unknown" : "unknown";
    const anchor = compactionAnchor(conversation, {});
    if (!anchor) return { stopped: notStopped.length === 0 && claimed.length === 0, still: [...notStopped, ...(claimed.length ? [`${machineName} has not confirmed its turns stopped`] : [])] };
    const serverRunId = `turn-${randomUUID()}`;
    const request: MemberRestartTurnRequest = {
      kind: MEMBER_RESTART_TURN_KIND, askedAt: new Date().toISOString(), stopBackgroundTasks: true, stop: { force, byParticipantId: caller.id }
    };
    const opId = newOpId();
    let turn: HubTurn | undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REMOTE_STOP_WAIT_MS);
    timer.unref?.();
    try {
      await link.enqueue([{ opId, kind: "turn.request", conversationId: conversation.id, runId: serverRunId, messageId: anchor.id, participantId: target.id,
        request: { ...request } }]);
      const asked = await link.opAnswered(opId, controller.signal);
      if (asked.status === "rejected") return { stopped: false, still: [...notStopped, `the server refused to ask ${machineName}: ${asked.reason}`] };
      turn = await this.chat.serverTurns.waitForServerTurn(serverRunId, (item) => item.state === "finished" || item.state === "stopped", controller.signal);
    } catch {
      // Not taken in time: never left asked, so it does not run later.
      const withdrawn = await link.withdraw?.(opId).catch(() => undefined);
      if (withdrawn?.status !== "withdrawn") {
        await link.enqueue([{ opId: newOpId(), kind: "turn.stop", conversationId: conversation.id, runId: serverRunId, messageId: anchor.id, participantId: target.id }]).catch(() => undefined);
      }
      return { stopped: false, still: [...notStopped, `${machineName} did not confirm the stop in time (it may be off, stopping or busy)`] };
    } finally {
      clearTimeout(timer);
    }
    if (turn.state === "finished" && turn.outcome === "done") return notStopped.length > 0 ? { stopped: false, still: notStopped } : { stopped: true, still: [] };
    return {
      stopped: false,
      still: [...notStopped, support === "outdated"
        ? `${machineName} runs an older AccordAgents that cannot stop or kill members for you; it updates the next time this computer finds it connected and idle`
        : `${machineName} says something of @${target.handle} still runs`]
    };
  }

  /** The visible line: the main session stopped or killed the member, or it
   *  still runs. */
  private async writeLine(conversationId: string, note: ChatMemberStopNote, still: string[]): Promise<void> {
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    if (!conversation) return;
    // "The main session", not its handle: the sessions view names the main
    // session by nothing, and this line must say who did it in either view.
    const text = note.outcome === "killed"
      ? `The main session killed @${note.handle}: its processes were ended.`
      : note.outcome === "stopped"
        ? `The main session stopped @${note.handle}.`
        : `The main session asked @${note.handle} to stop; it still runs: ${still.join("; ")}.`;
    await this.chat.store.withChatMutation(conversation, async () => {
      conversation.messages.push(createChatMessage("system", note.reason ? `${text} ${note.reason}` : text, undefined, { memberStop: note }));
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
  }

  private async until(done: () => boolean, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function refused(status: string, error: string): Record<string, unknown> {
  return { ok: false, status, error };
}
