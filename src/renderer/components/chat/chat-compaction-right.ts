import { createContext, useContext, useMemo } from "react";

import { t } from "@/renderer/lib/i18n";
import { compactsByHerAnswer } from "../../../shared/forkToNewChat";
import { compactWithoutAskingOn } from "../../../shared/newChatDefaults";
import type { ChatParticipant, ChatParticipantRequestPermission } from "../../../shared/types";

/**
 * A member's compaction right as the User sees it (the User, 2026-12-03):
 * Settings → General → New chats → Compact without asking decides it in every
 * chat; Deny, and her Compact with "Don't ask again in this chat" on the
 * member's own card, stand over it (compactionRightNow in
 * src/shared/newChatDefaults.ts). A stored Allow or Ask follows the switch,
 * so the row offers only these two.
 */
export const COMPACTION_RIGHT_OPTIONS = [
  { value: "ask", label: "As in Settings" },
  { value: "deny", label: "Deny" }
] as const;

export interface ChatCompactionRight {
  /** The switch as it is now. */
  switchOn: boolean;
  /** Members whose own card she answered Compact with "Don't ask again in
   *  this chat" (compactsByHerAnswer). */
  herCardAllows: ReadonlySet<string>;
}

/** The chat's switch and her card answers, for the rows and summaries that
 *  show a member's compaction right. */
export const ChatCompactionRightContext = createContext<ChatCompactionRight | undefined>(undefined);

export function useChatCompactionRight(): ChatCompactionRight | undefined {
  return useContext(ChatCompactionRightContext);
}

export function chatCompactionRight(newChatDefaults: unknown, approvals: unknown, participants: readonly ChatParticipant[]): ChatCompactionRight {
  return {
    switchOn: compactWithoutAskingOn(newChatDefaults),
    herCardAllows: new Set(participants.filter((participant) => compactsByHerAnswer(approvals, participant)).map((participant) => participant.id))
  };
}

/** chatCompactionRight for the chat on screen, worked out again only when one of them changes. */
export function useChatCompactionRightOf(newChatDefaults: unknown, approvals: unknown, participants: readonly ChatParticipant[]): ChatCompactionRight {
  return useMemo(() => chatCompactionRight(newChatDefaults, approvals, participants), [newChatDefaults, approvals, participants]);
}

/** The row's choice for a stored right. */
export function compactionRightOption(stored: ChatParticipantRequestPermission): "ask" | "deny" {
  return stored === "deny" ? "deny" : "ask";
}

/** The row's value: what the member does now, and why, so the right it runs
 *  with is never hidden. */
export function compactionRightLabel(stored: ChatParticipantRequestPermission, participantId: string | undefined, right: ChatCompactionRight | undefined): string {
  if (stored === "deny") return t("Deny");
  if (!right) return t("As in Settings");
  if (right.switchOn) return t("As in Settings: compacts without asking");
  if (participantId && right.herCardAllows.has(participantId)) return t("Compacts without asking: your answer on its card");
  return t("As in Settings: asks you on a card");
}

/** A member's summary says only what stands over the switch. */
export function compactionRightSummary(stored: ChatParticipantRequestPermission, participantId: string | undefined, right: ChatCompactionRight | undefined): string {
  if (stored === "deny") return t("compaction denied");
  if (right && !right.switchOn && participantId && right.herCardAllows.has(participantId)) return t("compacts without asking (your answer on its card)");
  return "";
}
