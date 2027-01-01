import { useCallback, useEffect, useMemo, useRef } from "react";

import type { SessionsTaskEntry } from "../../../shared/sessionsTaskEntries";
import type { ChatParticipant, ChatViewMode } from "../../../shared/types";
import { useStableSessionsLinks, type ChatSessionsLinks, type ChatSessionsMemberLink } from "./chat-sessions-links";
import type { ChatSessionsTimelineContext } from "./chat-sessions-timeline-row";
import type { ChatViewHeaderState } from "./chat-view-switch";
import type { ChatRightPanelState } from "./use-chat-right-panel";
import type { ChatSessionsView } from "./use-chat-sessions-view";

/** The message a task row or a member's chip opens its session at: the
 *  member's reply to that task, else the task itself. */
export function taskFocusMessageId(entry: Pick<SessionsTaskEntry, "messageId" | "item">): string {
  return entry.item.replyMessageId ?? entry.messageId;
}

/** What the sessions view gives the timeline's rows and the header (the
 *  task rows' context, the view, the members button), how a member's
 *  mention in a message reaches its session, and the way a member's message
 *  reached from elsewhere opens its session. */
export function useChatSessionsChrome(input: {
  sessions: ChatSessionsView | undefined;
  view: ChatViewMode;
  rightPanel: ChatRightPanelState;
  participantsById: ReadonlyMap<string, ChatParticipant>;
  artifactsOpen?: boolean;
  closeArtifacts: () => void;
  /** Something else takes the place of an artifact or a file: Back returns to it. */
  leaveArtifacts: () => void;
  /** An Accord is open: the members button says so. */
  accordOpen?: boolean;
  /** Older message pages remain unloaded: a former member may still exist in history. */
  hasOlderMessages?: boolean;
}): {
  timeline?: ChatSessionsTimelineContext;
  header: ChatViewHeaderState;
  links?: ChatSessionsLinks;
  openOutsideTimeline?: (messageId: string) => boolean;
  /** The main session's answer to a member: a "Replied" row on the main
   *  timeline whose message lives in the member's session. */
  livesOutsideTimeline?: (messageId: string) => boolean;
  /** The sessions view: an Accord opens in the right panel (again: closes). */
  openAccord?: (launchId: string) => void;
} {
  const { sessions, view, rightPanel } = input;
  const latest = useRef(input);
  latest.current = input;
  const openMember = useCallback((participantId: string, focusMessageId?: string) => {
    latest.current.leaveArtifacts();
    latest.current.rightPanel.openMember(participantId, focusMessageId);
  }, []);
  const openTask = useCallback((entry: SessionsTaskEntry) => {
    openMember(entry.item.targetParticipantId, taskFocusMessageId(entry));
  }, [openMember]);
  const openAccord = useCallback((launchId: string) => {
    const { rightPanel: panel, leaveArtifacts } = latest.current;
    if (panel.panel?.kind === "accord" && panel.panel.launchId === launchId) {
      panel.close();
      return;
    }
    leaveArtifacts();
    panel.openAccord(launchId);
  }, []);
  const isKnownMember = useCallback((participantId: string): boolean =>
    latest.current.participantsById.has(participantId) || latest.current.sessions?.isFormerMember(participantId) === true, []);
  // Search, Activity or a link reaching a member's message: its session opens
  // at that message.
  const openOutsideTimeline = useCallback((messageId: string): boolean => {
    const current = latest.current.sessions;
    const message = current?.messagesById.get(messageId);
    const lane = message ? current?.laneOf(message) : undefined;
    if (lane?.kind !== "member" || !isKnownMember(lane.participantId)) {
      return false;
    }
    openMember(lane.participantId, messageId);
    return true;
  }, [isKnownMember, openMember]);
  const livesOutsideTimeline = useCallback((messageId: string): boolean => latest.current.sessions?.repliedByMessageId.has(messageId) === true, []);
  const timeline = useMemo<ChatSessionsTimelineContext | undefined>(
    () => (sessions ? { sessions, onOpenMember: openMember, onOpenTask: openTask } : undefined),
    [sessions, openMember, openTask]
  );
  const rawLinks = useMemo<ChatSessionsLinks | undefined>(() => {
    if (!sessions) return undefined;
    const byHandle = new Map<string, ChatSessionsMemberLink>();
    const add = (id: string, handle: string, member?: Pick<ChatParticipant, "kind" | "hostLabel">): void => {
      const task = sessions.tasksByMember.get(id);
      byHandle.set(handle.replace(/^@/, "").toLowerCase(), {
        id,
        title: sessions.memberTitle(id),
        ...(member?.kind ? { kind: member.kind, ...(member.hostLabel ? { hostLabel: member.hostLabel } : {}) } : {}),
        ...(task ? { focusMessageId: task.item.replyMessageId ?? task.messageId } : {})
      });
    };
    // A removed member keeps the logo its tasks named (sessionsFormerMembers).
    for (const row of sessions.formerRows) add(row.member.id, row.member.handle, row.member.kind ? { kind: row.member.kind } : undefined);
    for (const member of input.participantsById.values()) {
      if (member.id !== sessions.mainSessionId) add(member.id, member.handle, member);
    }
    return { mainSessionId: sessions.mainSessionId, mainHandle: input.participantsById.get(sessions.mainSessionId)?.handle, byHandle, openMember };
  }, [sessions, input.participantsById, openMember]);
  const links = useStableSessionsLinks(rawLinks);
  const kind = rightPanel.panel?.kind;
  const inSessions = Boolean(sessions);
  const shownMemberId = rightPanel.panel?.kind === "member" ? rightPanel.panel.participantId : undefined;
  const memberGone = shownMemberId !== undefined
    && !input.participantsById.has(shownMemberId)
    && sessions?.isFormerMember(shownMemberId) !== true
    && !input.hasOlderMessages;
  // A thread belongs to the classic view, the members to the sessions view;
  // a member's session closes once nothing of the member is left to read.
  useEffect(() => {
    if ((kind && (kind === "thread") === inSessions) || memberGone) {
      rightPanel.close();
    }
  }, [kind, inSessions, memberGone, rightPanel.close]);
  const membersOpen = kind === "members" || kind === "member" || (inSessions && (kind === "accord" || kind === "task" || Boolean(input.artifactsOpen)));
  const runningCount = sessions?.runningMemberCount;
  const accordOpen = input.accordOpen === true;
  const header = useMemo<ChatViewHeaderState>(() => ({
    view,
    members: runningCount === undefined ? undefined : {
      runningCount,
      accordOpen,
      open: membersOpen,
      onToggle: () => {
        if (membersOpen) {
          latest.current.closeArtifacts();
          rightPanel.close();
          return;
        }
        latest.current.closeArtifacts();
        rightPanel.openMembers();
      }
    }
  }), [view, runningCount, accordOpen, membersOpen, rightPanel.close, rightPanel.openMembers]);
  return {
    timeline,
    header,
    links,
    openOutsideTimeline: inSessions ? openOutsideTimeline : undefined,
    livesOutsideTimeline: inSessions ? livesOutsideTimeline : undefined,
    openAccord: inSessions ? openAccord : undefined
  };
}
