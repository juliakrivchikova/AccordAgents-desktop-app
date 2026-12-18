export const CLAUDE_WARM_CANCELLED_MESSAGE = "claude warm process was cancelled";
/** Taken out of the CLI's queue while she edits it (withdrawClaudeWarmReply): it is written again, not stopped. */ export const CLAUDE_WARM_WITHDRAWN_MESSAGE = "claude warm message was withdrawn for an edit";

/** A compaction Stop ended once it had started (in the member's process or
 *  while it waited there for a reply in progress). */
export const COMPACTION_CANCELLED = "Compaction was cancelled.";
