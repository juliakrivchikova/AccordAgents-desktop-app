import { APP_CHAT_REQUEST_COMPACTION_TOOL } from "./appMcpToolContracts";
import type { ChatAppToolApproval, ChatAppToolApprovalScope, ChatSelfCompactionRequest } from "./types";

/**
 * The card a member raises when it asks to compact its own conversation
 * (`app_chat_request_compaction`), in the words of the mockup the User
 * approved on 2026-11-22. The desktop card and the phone's card say exactly
 * these words.
 *
 * Compact is "allow once"; Compact with the box ticked is "always allow" this
 * member to compact in this chat (scope "chat"); Not now declines once; Not
 * now with the box ticked declines and turns this member's later requests in
 * this chat down without a card (scope "chat", its right "deny"; the User,
 * 2026-12-02). On the main session's own card that "deny" also holds the
 * members it starts, which never run above its rights, but for one she let
 * compact on its own card; its "allow" never widens theirs (decided
 * 2026-12-02). There is no "tell it what to do differently": she writes an
 * ordinary message.
 */
export const COMPACTION_CARD_TITLE = "Compact the conversation?";
export const COMPACTION_CARD_SENTENCE =
  "After this reply the older part of the conversation is replaced by a short summary, and work continues from it.";
export const COMPACTION_CARD_KEEPS = "Summary keeps:";
export const COMPACTION_CARD_CHAT_SCOPE = "Don't ask again in this chat";
export const COMPACTION_CARD_COMPACT = "Compact";
export const COMPACTION_CARD_NOT_NOW = "Not now";
/** What the folded card is about, beside how it ended. */
export const COMPACTION_CARD_USED_PREVIEW = "Compact the conversation";

/** An answer given with the box ticked, as the folded card says it on the
 *  desktop and the phone: "Not now, don't ask again in this chat" (no
 *  middle dot, the User's writing rule; 2026-12-02). */
export function compactionAnswerForChat(answer: string): string {
  return `${answer}, ${COMPACTION_CARD_CHAT_SCOPE.charAt(0).toLowerCase()}${COMPACTION_CARD_CHAT_SCOPE.slice(1)}`;
}

/** The meter's name for a screen reader; its value is the meter's words. */
export const COMPACTION_CARD_METER_NAME = "Context used";

/** The meter's words for a known figure. */
export function compactionMeterLabel(percentage: number): string {
  return `${percentage}% of context used`;
}

/** The figure the card's meter shows: the member's context indicator as it
 *  stood when it asked, a whole percentage; undefined (no meter) when the
 *  indicator had no figure. */
export function compactionCardPercentage(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value) : undefined;
}

/** The compaction a card asks for, as both the desktop and the phone read
 *  it: undefined for any other approval. */
export function selfCompactionRequestOf(approval: Pick<ChatAppToolApproval, "toolName" | "request">): ChatSelfCompactionRequest | undefined {
  const request = approval.request as Partial<ChatSelfCompactionRequest> | undefined;
  if (approval.toolName !== APP_CHAT_REQUEST_COMPACTION_TOOL || request?.type !== "self_compaction" ||
      (request.instructions !== undefined && typeof request.instructions !== "string")) {
    return undefined;
  }
  const instructions = request.instructions?.trim() || undefined;
  const contextPercentage = compactionCardPercentage(request.contextPercentage);
  return {
    type: "self_compaction",
    ...(instructions ? { instructions } : {}),
    ...(contextPercentage !== undefined ? { contextPercentage } : {})
  };
}

/** How an answered compaction card ends, in the folded line's words. */
export function compactionCardEnding(
  approval: Pick<ChatAppToolApproval, "status" | "error"> & { approvalScope?: ChatAppToolApprovalScope }
): { ended: string; detail?: string } {
  const detail = approval.error?.trim() || undefined;
  const withScope = (answer: string): string => approval.approvalScope === "chat" ? compactionAnswerForChat(answer) : answer;
  if (approval.status === "approved" || approval.status === "auto-applied") {
    return { ended: withScope(COMPACTION_CARD_COMPACT), ...(detail ? { detail } : {}) };
  }
  if (approval.status === "denied") {
    // Refused by the app (the member left, a compaction already queued):
    // said with why, never as her Not now.
    return detail ? { ended: "Not compacted", detail } : { ended: withScope(COMPACTION_CARD_NOT_NOW) };
  }
  if (approval.status === "expired") return { ended: "Expired", ...(detail ? { detail } : {}) };
  return { ended: "Cancelled", ...(detail ? { detail } : {}) };
}
