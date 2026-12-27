import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { AgentContextUsage, ParticipantConfig } from "../../../../shared/types";
import { antigravityStartAccessFromText } from "../../../../shared/cliStartDefaults";
import { buildAgentContextUsage, contextWindowForModel } from "../../../../shared/agentContext";
import {
  extractGeminiLogConversationId, geminiTranscriptPathForConversation, geminiUserSettings, geminiUserSettingsPath,
  type GeminiExecInvocation, type GeminiTranscriptUpdate, geminiTranscriptStepReader
} from "../../geminiExec";
import { textWithAgentMessageBoundary } from "../codex/appServerText";
import { emitLiveOutput, reportSessionId } from "../runs/outputText";
import { parseJsonRecord, readOptionalFile } from "../runs/records";
import type { CliAgentOutputCallback, CliAgentRunOptions } from "../types";

// Gemini 3.x models served through Antigravity share a 1M-token context window;
// used when no model is configured so the context indicator still renders.
const GEMINI_DEFAULT_CONTEXT_WINDOW_TOKENS = 1_048_576;

/** The mode agy starts in as the User's settings.json saves it (its
 *  `agentMode`); none when nothing is saved or the file cannot be read. */
export async function antigravityStartAccess(): Promise<string | undefined> {
  try {
    return antigravityStartAccessFromText(await readFile(geminiUserSettingsPath(homedir()), "utf8"));
  } catch {
    // No file, or one that cannot be read: nothing saved that the app can see.
    return undefined;
  }
}

/** A run's steps as rows, each named as agy names it; a call's answer
 *  updates its row (its itemId). agy's own step list goes as the plan. */
function emitGeminiSteps(onOutput: CliAgentOutputCallback | undefined, steps: GeminiTranscriptUpdate[]): void {
  for (const step of steps) {
    if ("planOp" in step) {
      onOutput?.({ kind: "tool", text: "", planOp: step.planOp });
      continue;
    }
    if ("openedSites" in step) {
      for (const openedSite of step.openedSites) onOutput?.({ kind: "tool", text: "", openedSite });
      continue;
    }
    emitLiveOutput(onOutput, "tool", `${step.label}\n`, undefined, {
      activityKind: step.kind,
      activityStatus: step.status ?? "started",
      ...(step.detail ? { activityDetail: step.detail } : {}),
      ...(step.itemId ? { activityItemId: step.itemId } : {})
    });
  }
}

/** The run's folder as it was opened and as its real path (agy may write
 *  either: /tmp is /private/tmp on macOS). */
function runFolders(cwd: string | undefined): string[] {
  if (!cwd) return [];
  try {
    const real = realpathSync(cwd);
    return real === cwd ? [cwd] : [cwd, real];
  } catch {
    return [cwd];
  }
}

/** Shared polling tail for print-mode and interactive-goal Antigravity runs:
 *  watches the glog for the conversation id, then tails its brain transcript
 *  for live tool steps and optional per-line callbacks. */
function startGeminiTranscriptTail(config: {
  logFilePath: string;
  initialSessionId: string | undefined;
  initialLines?: number;
  primeInitial?: boolean;
  normalizeId?: boolean;
  requireOutput?: boolean;
  intervalMs: number;
  options: CliAgentRunOptions;
  cwd?: string;
  onReset?: () => void;
  onLine?: (line: string) => void;
}): { stop: () => void; sessionId: () => string | undefined } {
  const folders = runFolders(config.cwd);
  let sessionId: string | undefined;
  let transcriptPath: string | undefined;
  let transcriptPrimed = !config.primeInitial;
  let transcriptLinesSeen = 0;
  let readSteps: ((line: string) => GeminiTranscriptUpdate[]) | undefined;
  let scanning = false;
  let stopped = false;

  const adoptSessionId = (id: string, initial = false): void => {
    const next = config.normalizeId && !initial ? id.toLowerCase() : id;
    if (sessionId === next) return;
    sessionId = next;
    transcriptPath = geminiTranscriptPathForConversation(homedir(), next);
    transcriptPrimed = !config.primeInitial;
    transcriptLinesSeen = initial && config.initialLines !== undefined ? config.initialLines : 0;
    readSteps = geminiTranscriptStepReader(next, folders);
    if (!initial) config.onReset?.();
    reportSessionId(config.options.onSessionId, next);
  };
  if (config.initialSessionId) adoptSessionId(config.initialSessionId, true);

  const scan = async (): Promise<void> => {
    if (scanning || stopped) return;
    scanning = true;
    try {
      // Keep watching the log even after an id is known: a resume miss can
      // restart the run under a fresh conversation id.
      const found = extractGeminiLogConversationId(await readOptionalFile(config.logFilePath));
      if (found) adoptSessionId(found);
      if (!transcriptPath || (config.requireOutput && !config.options.onOutput)) return;
      const content = await readOptionalFile(transcriptPath);
      if (!content) return;
      const lines = content.split("\n");
      // The trailing segment is either "" (file ends with \n) or a partial
      // line still being written; both are excluded from the complete count.
      const completeCount = Math.max(lines.length - 1, 0);
      if (!transcriptPrimed) {
        transcriptPrimed = true;
        transcriptLinesSeen = config.initialSessionId && sessionId === config.initialSessionId ? completeCount : 0;
      }
      // agy wrote this run's first step to its conversation: it has its
      // prompt (a Stop from now on leaves it in the session).
      if (completeCount > transcriptLinesSeen) config.options.onPromptSent?.();
      for (let index = transcriptLinesSeen; index < completeCount; index += 1) {
        const line = lines[index] ?? "";
        emitGeminiSteps(config.options.onOutput, readSteps?.(line) ?? []);
        config.onLine?.(line);
      }
      transcriptLinesSeen = Math.max(transcriptLinesSeen, completeCount);
    } finally {
      scanning = false;
    }
  };

  const interval = setInterval(() => { void scan(); }, config.intervalMs);
  interval.unref();
  void scan();
  return {
    stop: (): void => {
      stopped = true;
      clearInterval(interval);
    },
    sessionId: (): string | undefined => sessionId
  };
}

// Polls the per-run glog file until the conversation id appears, then tails
// the conversation's brain transcript and emits a row for each tool call
// (geminiTranscriptStepReader). Resumed sessions prime past pre-existing
// transcript lines so only this turn's steps surface. `cwd` is the run's
// folder: paths in it read relative to it, as agy shows them.
export function startGeminiRunTail(
  logFilePath: string,
  initialSessionId: string | undefined,
  options: CliAgentRunOptions,
  cwd?: string
): { stop: () => void } {
  const tail = startGeminiTranscriptTail({
    logFilePath, initialSessionId, primeInitial: true, requireOutput: true, intervalMs: 300, options, cwd
  });
  return { stop: tail.stop };
}

export function startGeminiGoalRunTail(
  logFilePath: string,
  initialSessionId: string | undefined,
  initialTranscriptLines: number,
  options: CliAgentRunOptions,
  onFinalResponse: (content: string) => void,
  cwd?: string
): { stop: () => void; sessionId: () => string | undefined } {
  let lastEmittedCandidate = "";
  let emittedText = "";
  return startGeminiTranscriptTail({
    logFilePath,
    initialSessionId,
    initialLines: initialTranscriptLines,
    normalizeId: true,
    intervalMs: 250,
    options,
    cwd,
    onReset: () => { lastEmittedCandidate = ""; },
    onLine: (line) => {
      const record = parseJsonRecord(line);
      if (record?.type !== "PLANNER_RESPONSE" || record.status !== "DONE" || typeof record.content !== "string" || !record.content.trim()) return;
      const candidate = record.content.trim();
      if (candidate !== lastEmittedCandidate) {
        lastEmittedCandidate = candidate;
        emittedText = emittedText ? textWithAgentMessageBoundary(emittedText, candidate) : candidate;
        emitLiveOutput(options.onOutput, "text", `${candidate}\n`, emittedText);
      }
      onFinalResponse(candidate);
    }
  });
}

export function completeLineCount(content: string): number {
  if (!content) {
    return 0;
  }
  const lines = content.split("\n");
  return Math.max(lines.length - 1, 0);
}

export function antigravityDescendantPids(rootPid: number | undefined): number[] {
  if (!rootPid) {
    return [];
  }
  try {
    const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)$/))
      .filter((match): match is RegExpMatchArray => Boolean(match))
      .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]) }));
    const descendants: number[] = [];
    const queue = [rootPid];
    while (queue.length > 0) {
      const parent = queue.shift() as number;
      for (const row of rows) {
        if (row.ppid === parent && !descendants.includes(row.pid)) {
          descendants.push(row.pid);
          queue.push(row.pid);
        }
      }
    }
    return descendants.reverse();
  } catch {
    return [];
  }
}

export function antigravityToolDescendantPids(rootPid: number | undefined): number[] {
  const descendants = antigravityDescendantPids(rootPid);
  return descendants.length > 1 ? descendants.slice(0, -1) : [];
}

export function geminiContextUsage(totalTokens: number | undefined, participant: ParticipantConfig): AgentContextUsage | undefined {
  return buildAgentContextUsage({
    usedTokens: totalTokens,
    contextWindowTokens:
      contextWindowForModel(participant.kind, participant.model) ?? GEMINI_DEFAULT_CONTEXT_WINDOW_TOKENS,
    source: "gemini-cli",
    model: participant.model
  });
}

/** The User's own agy settings, read for each run as agy reads them. */
export async function readGeminiUserSettings(): Promise<ReturnType<typeof geminiUserSettings>> {
  try {
    return geminiUserSettings(await readFile(geminiUserSettingsPath(homedir()), "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? geminiUserSettings(undefined) : { readable: false };
  }
}

/** The run's session settings go in its own folder, not on the command
 *  line, where any process on the computer could read the User's rules. */
export async function writeGeminiSessionSettings(invocation: GeminiExecInvocation): Promise<void> {
  const index = invocation.args.indexOf("--settings");
  const at = index >= 0 ? invocation.args[index + 1] : undefined;
  if (invocation.settings && at && !at.startsWith("{")) {
    await writeFile(at, JSON.stringify(invocation.settings), { encoding: "utf8", mode: 0o600 });
  }
}
