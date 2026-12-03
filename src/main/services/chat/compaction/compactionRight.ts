import { normalizeChatAgentPermissions, normalizeChatParticipantRequestPermission } from "../../../../shared/agentPermissions";
import { compactsByHerAnswer } from "../../../../shared/forkToNewChat";
import { compactionRightNow, compactWithoutAskingOn } from "../../../../shared/newChatDefaults";
import type { ChatAgentPermissions, ChatParticipant, ChatParticipantRequestPermission, Conversation } from "../../../../shared/types";
import { participantForRun } from "../members/identity";
import type { ChatDependencies } from "../dependencies";

/**
 * A member's right to compact its own context without a card, and the main
 * session's to compact other members, as the User's switch (Settings →
 * General → New chats → Compact without asking) has it now: in every chat at
 * once, live (the User, 2026-12-03), like her switch for scheduled tasks.
 * Every turn reads it, so a flip reaches a running or resumed session as an
 * access change ("Your access changed", accessChangedNote) with its tools;
 * the tools read it again when called. A machine reads the switch as the
 * computer last published it (its settings snapshot).
 */
export class CompactionRight {
  constructor(private readonly deps: Pick<ChatDependencies, "settings">) {}

  /** The switch as it is now. */
  async switchOn(): Promise<boolean> {
    return compactWithoutAskingOn((await this.deps.settings.getPublicSettings()).newChatDefaults);
  }

  /** The member's compaction right as it runs now (memberCompactionRightNow). */
  async rightNow(conversation: Conversation, member: ChatParticipant): Promise<ChatParticipantRequestPermission> {
    return memberCompactionRightNow(conversation, member, await this.switchOn());
  }

  /** The member's rights with its compaction right as it runs now: what its
   *  turn is told and the tools it gets. */
  async withRightNow(conversation: Conversation, member: ChatParticipant, permissions: ChatAgentPermissions): Promise<ChatAgentPermissions> {
    const right = await this.rightNow(conversation, member);
    return normalizeChatParticipantRequestPermission(permissions.requestCompaction) === right ? permissions : { ...permissions, requestCompaction: right };
  }
}

/** compactionRightNow for a member of this chat: its stored right as it runs
 *  (a member the main session made: never above it, participantForRun), and
 *  whether the User let it compact without asking on its own card here. */
export function memberCompactionRightNow(conversation: Conversation, member: ChatParticipant, switchOn: boolean): ChatParticipantRequestPermission {
  const asItRuns = normalizeChatParticipantRequestPermission(normalizeChatAgentPermissions(participantForRun(conversation, member).permissions).requestCompaction);
  return compactionRightNow(asItRuns, switchOn, compactsByHerAnswer(conversation.metadata.pendingAppToolApprovals, member));
}
