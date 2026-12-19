import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ConversationKind, ParticipantConfig } from "../../../../shared/types";
import { claudePermissionMode } from "../claude/launch";
import { normalizedExtraReadableDirs } from "../runs/runEnvironment";
import type { CliAgentRunOptions, CliAgentWarmOptions, WarmAgentEntry } from "../types";

/** The agent environment version a member process was started with. */
export function warmKeyAgentEnvKey(key: string): string | undefined {
  try {
    const parsed = JSON.parse(key) as { agentEnvKey?: unknown };
    return typeof parsed.agentEnvKey === "string" ? parsed.agentEnvKey : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a warm process key was started with Claude in Chrome. */
export function warmKeyClaudeChrome(key: string): boolean | undefined {
  try {
    const parsed = JSON.parse(key) as { claudeChrome?: unknown; providerKind?: unknown };
    return parsed.providerKind === "claude-code" ? parsed.claudeChrome === true : undefined;
  } catch {
    return undefined;
  }
}

export function warmConversationId(key: string): string | undefined {
  try {
    const value = JSON.parse(key) as { conversationId?: unknown };
    return typeof value?.conversationId === "string" ? value.conversationId : undefined;
  } catch { return undefined; }
}

export function warmAgentKey(
  participant: ParticipantConfig,
  repoPath: string | undefined,
  kind: ConversationKind,
  options: CliAgentRunOptions
): string {
  return JSON.stringify({
    conversationId: options.warm?.conversationId,
    participantId: options.warm?.participantId,
    providerKind: participant.kind,
    model: participant.model ?? "",
    reasoningEffort: participant.reasoningEffort ?? "",
    repoPath: repoPath ?? "",
    kind,
    extraReadableDirs: normalizedExtraReadableDirs(options.extraReadableDirs),
    agentEnvKey: options.agentEnvKey ?? "",
    // Switching Claude in Chrome starts the member's next turn in a new
    // process, as a changed model does.
    ...(options.claudeChrome ? { claudeChrome: true } : {}),
    ...(options.claudeSessionName ? { claudeSessionName: options.claudeSessionName } : {}),
    // Claude Code takes Bypass permissions only in a process started in it
    // (2.1.329: `bypass_not_launched`), and a process started so lets Plan
    // run without asking: entering or leaving it starts the member's next
    // turn in a new process on the same session, as the Claude desktop app
    // starts its Code session anew for it.
    ...(participant.kind === "claude-code" && claudePermissionMode(kind, options) === "bypassPermissions" ? { claudeBypass: true } : {}),
    codexConfigOverrides: participant.codexConfigOverrides ?? [],
    contextKey: options.warm?.contextKey ?? ""
  });
}

/** Whether a warm key is a Claude Code process started in Bypass permissions. */
export function claudeBypassKey(key: string): boolean {
  try {
    return (JSON.parse(key) as { claudeBypass?: unknown }).claudeBypass === true;
  } catch {
    return false;
  }
}

export function warmAgentScopeKey(warm: CliAgentWarmOptions): string {
  return `${warm.conversationId}:${warm.participantId}`;
}

/** Whether a member's process has ended: with a code, or by a signal (a
 *  process killed by one, or one whose supervisor was lost, has no code). */
/** A member's process a turn can still run on: open, not found broken, not exited. */
export function canTakeTurns(entry: WarmAgentEntry): boolean {
  return !entry.closed && !entry.unusable && !processExited(entry.process);
}

export function processExited(child: Pick<ChildProcessWithoutNullStreams, "exitCode" | "signalCode">): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

export function waitForProcessClose(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
  if (processExited(child)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref();
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function withoutWarm(options: CliAgentRunOptions): CliAgentRunOptions {
  const { warm: _warm, ...next } = options;
  return next;
}
