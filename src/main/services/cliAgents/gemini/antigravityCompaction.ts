import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { CliTranscriptMark } from "../../../../shared/types";

/** Compaction helpers for Antigravity (`agy acp`): the framed `/compact`
 *  prompt, the figure after it, and agy's own record of a compaction. */

/** agy's `/compact` has no focus of its own: `/compact <message>` summarizes
 *  the conversation and then answers the message as a new prompt (agy 1.3.5
 *  changelog; checked live on agy 1.5.31). Its summary does read the message,
 *  as the User's latest request. So the focus goes under this frame: agy's
 *  summary then keeps it as something to preserve, not a task to start, and
 *  agy's answer after the summary is a short line without tools. An approved
 *  exception in docs/parity-requirements.md ("Antigravity's `/compact` carries
 *  a frame"); the tool-call stop in AcpAgentProcess backs it up. */
export const ANTIGRAVITY_COMPACT_GUARD =
  "Summarize the conversation only. Do not call any tools, do not edit files, and do not start the next step; reply briefly once compacted.";

/** A figure at most this share of the one before a `/compact` is the
 *  context after it (agy reports its summarizing request's size first). */
const COMPACT_SHRINK_MAX_RATIO = 0.6;

/** The `/compact` prompt sent to `agy acp`. Without a focus it is agy's own
 *  bare `/compact`, which only summarizes and ends the turn. With one, the
 *  frame and then what the summary is asked to keep, exactly as given (any
 *  language, next step included). */
export function buildAntigravityCompactPrompt(instructions: string | undefined): string {
  const focus = instructions?.trim();
  if (!focus) return "/compact";
  return `/compact ${ANTIGRAVITY_COMPACT_GUARD}\n\nFocus to keep:\n${focus}`;
}

export interface CompactionTokenState { beforeTokens: number | undefined; compactedTokens: number | undefined }

/** The figure of an `agy acp` `/compact` turn: the context before it, and
 *  the latest figure that is a shrink from it (<= 60%), which the meter shows
 *  once agy recorded the compaction. Only a figure: whether agy compacted is
 *  its transcript's CHECKPOINT. A larger figure after a shrink means the
 *  context is not the shrunk one any more: no figure after. */
export function nextCompactionTokenState(beforeTokens: number | undefined, compactedTokens: number | undefined, observedUsed: number): CompactionTokenState {
  if (!Number.isFinite(observedUsed) || observedUsed <= 0) return { beforeTokens, compactedTokens };
  if (beforeTokens === undefined) return { beforeTokens: observedUsed, compactedTokens };
  if (observedUsed <= beforeTokens * COMPACT_SHRINK_MAX_RATIO) return { beforeTokens, compactedTokens: observedUsed };
  return { beforeTokens: Math.max(beforeTokens, observedUsed), compactedTokens: undefined };
}

/** Where agy's transcript of a session ended when the app last read it (`at`: for a transcript agy rewrote since). */
export type AntigravityTranscriptMark = CliTranscriptMark;

/** A compaction (`CHECKPOINT`) or a message (`USER_INPUT`) in agy's transcript. */
export interface AntigravityTranscriptStep { checkpoint: boolean; at: string; index: number }

/** A transcript read past this is not searched (a turn writes far less). */
const TRANSCRIPT_READ_LIMIT_BYTES = 64 * 1024 * 1024;

/** agy's own record of a compaction: a `CHECKPOINT` step in the session's transcript
 *  (`brain/<id>/.system_generated/logs/transcript.jsonl`), for `/compact` (right after its message, a `USER_INPUT`
 *  step) and for its automatic compaction alike (agy 1.5.31; its ACP updates carry no sign of either). Each one and
 *  each message written since `mark`, in agy's order, with when it was made (`created_at`, to the second; "" when it
 *  has none), and the mark to read from next (none when it could not even tell how long it is, and had none). */
export function antigravityCheckpointSince(transcriptPath: string, sessionId: string, mark: AntigravityTranscriptMark | undefined, now = new Date()):
{ checkpointed: boolean; steps: AntigravityTranscriptStep[]; mark: AntigravityTranscriptMark | undefined } {
  const none = (at: AntigravityTranscriptMark | undefined) => ({ checkpointed: false, steps: [], mark: at });
  let size = 0;
  try {
    size = statSync(transcriptPath).size;
  } catch (error) {
    // Unread (not allowed, say): read from the same place next time, never from its start. No transcript yet, with no
    // mark: a session whose first step is not written.
    if (mark?.sessionId === sessionId || (error as NodeJS.ErrnoException).code !== "ENOENT") return none(mark?.sessionId === sessionId ? mark : undefined);
  }
  const next = { sessionId, size, at: now.toISOString() };
  if (!mark || mark.sessionId !== sessionId || size === mark.size) return none(next);
  // Read what was added; a transcript that got shorter was rewritten, and
  // its steps written since the mark are told by their time.
  const from = size > mark.size ? mark.size : 0;
  if (size - from > TRANSCRIPT_READ_LIMIT_BYTES) return none(next);
  let buffer: Buffer;
  try {
    const fd = openSync(transcriptPath, "r");
    try {
      buffer = Buffer.alloc(size - from);
      readSync(fd, buffer, 0, buffer.length, from);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Unread: read again from the same place next time, so nothing written since is missed.
    return none(mark);
  }
  // Only whole lines are read: a step agy is still writing is read, whole,
  // the next time (the mark stops before it).
  const whole = buffer.lastIndexOf(0x0a) + 1;
  const text = buffer.subarray(0, whole).toString("utf8");
  const read = whole === buffer.length ? next : { sessionId, size: from + whole, at: whole > 0 ? next.at : mark.at };
  const steps = text.split("\n").flatMap((line): AntigravityTranscriptStep[] => {
    if (!line.includes('"CHECKPOINT"') && !line.includes('"USER_INPUT"')) return [];
    try {
      const step = JSON.parse(line) as { type?: unknown; created_at?: unknown; step_index?: unknown };
      if (step.type !== "CHECKPOINT" && step.type !== "USER_INPUT") return [];
      // agy writes the step's time to the second.
      const at = typeof step.created_at === "string" ? step.created_at.slice(0, 19) : "";
      return from === mark.size || (at && at >= mark.at.slice(0, 19)) ? [{ checkpoint: step.type === "CHECKPOINT", at, index: typeof step.step_index === "number" ? step.step_index : -1 }] : [];
    } catch {
      return [];
    }
  });
  // agy writes a step after a later one at times: its own numbering is their order.
  if (steps.every((step) => step.index >= 0)) steps.sort((a, b) => a.index - b.index);
  return { checkpointed: steps.some((step) => step.checkpoint), steps, mark: read };
}
