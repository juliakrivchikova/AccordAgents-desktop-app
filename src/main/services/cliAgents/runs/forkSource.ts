import type { ParticipantRunResult } from "../../providers";

/** Antigravity ACP's own error for a missing session ("Session not found: <id>"),
 *  never generic errors such as "MCP session not found" or "HTTP 404: session not found". */
export function isAntigravitySessionMissingError(text: string | undefined): boolean {
  return /(?:^|(?:session\/(?:fork|load|resume) failed|agy[^:\n]*):\s*)session not found(?:\s*:|$)/i.test(text ?? "");
}

/** Whether a run failed because the session a fork copies could not be read:
 *  only the CLIs' own words for a missing session (Claude Code "No
 *  conversation found with session ID", Codex "no rollout found for thread
 *  id", Antigravity "Session not found"), never another "not found" (a model,
 *  a file, a tool). */
export function isForkSourceMissingError(text: string | undefined): boolean {
  return /no conversation found|no rollout found for thread id/i.test(text ?? "") || isAntigravitySessionMissingError(text);
}

/** Whether a fork's run failed with no copy made: the CLI said the source is
 *  gone, or failed while it made the copy (ParticipantRunResult.forkCopyFailed). */
export function forkCopyNotMade(result: Pick<ParticipantRunResult, "error" | "forkCopyFailed">): boolean {
  return isForkSourceMissingError(result.error) || result.forkCopyFailed === true;
}
