import type { ConversationSummary, ConversationUpdate } from "../../shared/types";
import { chatCardWaits, isPendingReply } from "../../shared/chatActiveRuns";
import { chatActivityIso, chatActivityTime, chatLastMessageAt } from "../../shared/chatLastMessage";
import { chatWorkWaitsForUser } from "../../shared/chatWaitsForUser";
import { conversationSummaryMainSession, normalizeConversationSummaryChatParticipants } from "../../shared/conversationSummary";
import { isOpenUrgentAlertMessage } from "../../shared/urgentAlerts";
import type { ProjectSessionGroup } from "../components/shell";
import { NO_PROJECT_GROUP_KEY } from "./constants";
import { formatCompactRelativeTime } from "../../shared/timeWords";
import { normalizeProjectPath, projectLabelForPath } from "../../shared/newChat";

export { normalizeProjectPath };

/** Projects stay in order of first appearance, including archived chats.
 *  Within each project, the newest created chat comes first. */
export function buildProjectSessionGroups(summaries: ConversationSummary[]): ProjectSessionGroup[] {
  const groups = new Map<string, ProjectSessionGroup>();
  const firstCreated = new Map<string, number>();

  for (const summary of summaries) {
    const projectPath = normalizeProjectPath(summary.repoPath);
    const key = projectPath ?? NO_PROJECT_GROUP_KEY;
    const created = conversationTimeValue(summary.createdAt);
    firstCreated.set(key, Math.min(firstCreated.get(key) ?? created, created));
    if (summary.archived) {
      continue;
    }
    const existing = groups.get(key);
    if (existing) {
      existing.sessions.push(summary);
      continue;
    }
    groups.set(key, {
      key,
      label: projectPath ? projectLabelForPath(projectPath) : "No project",
      repoPath: projectPath,
      sessions: [summary],
      isNoProject: !projectPath
    });
  }

  return [...groups.values()]
    .map((group) => ({
      ...group,
      sessions: group.sessions.sort(compareByCreationTime)
    }))
    .sort((left, right) => {
      if (left.isNoProject !== right.isNoProject) {
        return left.isNoProject ? 1 : -1;
      }
      const timeDelta = (firstCreated.get(left.key) ?? 0) - (firstCreated.get(right.key) ?? 0);
      return timeDelta || left.label.localeCompare(right.label) || left.key.localeCompare(right.key);
    });
}

/** How many chats Recents lists, as Claude's does. */
export const RECENT_CHAT_LIMIT = 10;

function compareByCreationTime(left: ConversationSummary, right: ConversationSummary): number {
  return conversationTimeValue(right.createdAt) - conversationTimeValue(left.createdAt) || left.id.localeCompare(right.id);
}

export function pinnedChatSummaries(summaries: ConversationSummary[]): ConversationSummary[] {
  return summaries.filter((summary) => summary.pinned === true && !summary.archived).sort(compareByCreationTime);
}

export function archivedChatSummaries(summaries: ConversationSummary[]): ConversationSummary[] {
  return summaries.filter((summary) => summary.archived).sort(compareByCreationTime);
}

/** The chats with the newest messages of every project, pinned ones
 *  included. */
export function recentChatSummaries(summaries: ConversationSummary[], limit = RECENT_CHAT_LIMIT): ConversationSummary[] {
  return summaries
    .filter((summary) => summary.archived !== true)
    .sort(compareConversationSummaries)
    .slice(0, limit);
}

/** The chat as the User just pinned or unpinned it, before her server says so. */
export function withPinnedState(summary: ConversationSummary, pinned: boolean, at: string): ConversationSummary {
  const { pinned: _pinned, pinnedAt: _pinnedAt, ...rest } = summary;
  return pinned ? { ...rest, pinned: true, pinnedAt: at } : rest;
}

function sameChatParticipants(
  left: ConversationSummary["chatParticipants"],
  right: ConversationSummary["chatParticipants"]
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.id !== b.id ||
      a.taskTitle !== b.taskTitle ||
      a.participantConfigId !== b.participantConfigId ||
      a.handle !== b.handle ||
      a.kind !== b.kind
    ) {
      return false;
    }
  }
  return true;
}

function sameVisibleSummary(left: ConversationSummary, right: ConversationSummary): boolean {
  return (
    left.id === right.id &&
    left.title === right.title &&
    left.kind === right.kind &&
    left.createdAt === right.createdAt &&
    left.repoPath === right.repoPath &&
    Boolean(left.running) === Boolean(right.running) &&
    Boolean(left.replyPending) === Boolean(right.replyPending) &&
    Boolean(left.archived) === Boolean(right.archived) &&
    Boolean(left.pinned) === Boolean(right.pinned) &&
    left.pinnedAt === right.pinnedAt &&
    Boolean(left.waitingChoice) === Boolean(right.waitingChoice) &&
    left.lastMessageAt === right.lastMessageAt &&
    Boolean(left.waitsForUser) === Boolean(right.waitsForUser) &&
    Boolean(left.openUrgentAlert) === Boolean(right.openUrgentAlert) &&
    left.mainSessionKind === right.mainSessionKind &&
    left.mainSessionId === right.mainSessionId &&
    formatCompactRelativeTime(chatActivityIso(left)) === formatCompactRelativeTime(chatActivityIso(right)) &&
    sameChatParticipants(left.chatParticipants, right.chatParticipants)
  );
}

export function upsertConversationSummary(summaries: ConversationSummary[], conversation: ConversationUpdate): ConversationSummary[] {
  const computed = summaryFromConversation(conversation);
  const existingIndex = summaries.findIndex((summary) => summary.id === conversation.id);
  const existing = existingIndex >= 0 ? summaries[existingIndex] : undefined;
  // An update that carries no message to tell it by (a chat saved without
  // its messages) keeps the last message the list had, and its open urgent
  // alert's bell; a delta says both for the whole chat, even that there is none.
  const carriesNone = !conversation.messageDelta && conversation.messages.length === 0;
  const previous = carriesNone ? existing?.lastMessageAt : undefined;
  const alertKept = carriesNone && existing?.openUrgentAlert === true;
  const nextSummary = previous || alertKept
    ? { ...computed, ...(previous ? { lastMessageAt: previous } : {}), ...(alertKept ? { openUrgentAlert: true } : {}) }
    : computed;
  if (existing && sameVisibleSummary(existing, nextSummary)) {
    return summaries;
  }
  if (existing && existing.lastMessageAt === nextSummary.lastMessageAt && existing.createdAt === nextSummary.createdAt) {
    const next = [...summaries];
    next[existingIndex] = nextSummary;
    return next;
  }
  return [
    nextSummary,
    ...summaries.filter((summary) => summary.id !== conversation.id)
  ].sort(compareConversationSummaries);
}

/** A folder's chats with the newest messages: what New chat offers to
 *  continue. */
export function projectChatSummaries(summaries: ConversationSummary[], repoPath: string | undefined, limit: number): ConversationSummary[] {
  const projectPath = normalizeProjectPath(repoPath);
  if (!projectPath) return [];
  const folderChats = summaries.filter((summary) => summary.kind === "chat" && normalizeProjectPath(summary.repoPath) === projectPath);
  return recentChatSummaries(folderChats, limit);
}

/** By last message, newest first (shared/chatLastMessage.ts): only her
 *  message, a member's finished reply or a member's post moves a chat. Not by
 *  updatedAt, which every save of a chat at work moves: a run's heartbeat
 *  every 15 s gave all of them one time, and they kept trading places (the
 *  User, 2026-12-03). Chats with the same last moment keep their places by
 *  creation, never by title, which a member may change mid-turn. */
export function compareConversationSummaries(left: ConversationSummary, right: ConversationSummary): number {
  const timeDelta = chatActivityTime(right) - chatActivityTime(left);
  return timeDelta || compareByCreationTime(left, right);
}

export function conversationTimeValue(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function summaryFromConversation(conversation: ConversationUpdate): ConversationSummary {
  const activeRunIds = conversation.metadata?.activeRunIds;
  const hasActiveRuns = Array.isArray(activeRunIds) && activeRunIds.length > 0;
  const running = Boolean(hasActiveRuns || conversation.metadata?.running);
  // A member's reply not ended yet, even with no run of this device in the
  // chat (a machine member's turn asked from the phone). A delta carries only
  // some messages, so it says whether the whole chat has one; a full update
  // or a loaded chat is read as it is.
  const replyPending = conversation.messageDelta?.replyPending === true || conversation.messages.some(isPendingReply);
  // The same for a card waiting for the User.
  const waitingChoice = conversation.messageDelta
    ? conversation.messageDelta.waitingChoice === true
    : chatCardWaits(conversation);
  // The whole chat's, which a delta says itself.
  const lastMessageAt = conversation.messageDelta ? conversation.messageDelta.lastMessageAt : chatLastMessageAt(conversation.messages);
  // And whether all its work waits for her answer on a card.
  const waitsForUser = conversation.messageDelta
    ? conversation.messageDelta.waitsForUser === true
    : conversation.kind === "chat" && chatWorkWaitsForUser(conversation);
  // And whether an urgent alert in it stands open.
  const openUrgentAlert = conversation.messageDelta
    ? conversation.messageDelta.openUrgentAlert === true
    : conversation.messages.some(isOpenUrgentAlertMessage);
  const pinned = conversation.metadata?.pinned === true;
  const pinnedAt = typeof conversation.metadata?.pinnedAt === "string" ? conversation.metadata.pinnedAt : undefined;
  const chatParticipants = conversation.kind === "chat"
    ? normalizeConversationSummaryChatParticipants(conversation.metadata?.participants)
    : undefined;
  const mainSession = conversation.kind === "chat"
    ? conversationSummaryMainSession(conversation.metadata?.participants, conversation.metadata?.mainSessionParticipantId)
    : {};
  return {
    id: conversation.id,
    title: conversation.title,
    kind: conversation.kind,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    repoPath: conversation.repoPath,
    running,
    ...(replyPending ? { replyPending: true } : {}),
    archived: conversation.metadata?.archived === true,
    ...(pinned ? { pinned: true, ...(pinnedAt ? { pinnedAt } : {}) } : {}),
    ...(waitingChoice ? { waitingChoice: true } : {}),
    ...(lastMessageAt ? { lastMessageAt } : {}),
    ...(waitsForUser ? { waitsForUser: true } : {}),
    ...(openUrgentAlert ? { openUrgentAlert: true } : {}),
    ...(chatParticipants ? { chatParticipants } : {}),
    ...mainSession
  };
}
