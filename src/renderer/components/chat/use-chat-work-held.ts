import { createContext, useMemo } from "react";

import type { ActiveChatRunSummary } from "../../../shared/chatActiveRuns";
import { chatWorkWaitsForUser } from "../../../shared/chatWaitsForUser";
import { sessionsMembersWaitingSince, type SessionsWaitingApproval } from "../../../shared/mainSessionView";
import type { Conversation } from "../../../shared/types";

/** The open chat's members whose turn waits for the User's answer on her
 *  card (useChatWorkHeld), each with when it began to wait: a reply of
 *  theirs in progress says so and shows its current step still; a run of
 *  theirs with no reply yet does once the wait is of that run. */
export const ChatMembersWaitingForUserContext = createContext<ReadonlyMap<string, string>>(new Map());

/** A run with no reply yet that began at `startedAt` waits for her: its
 *  member waits, and began to wait in this run (a card or choice of a turn
 *  before its first step is one it went on from). */
export function runWaitsForUser(members: ReadonlyMap<string, string>, participantId: string | undefined, startedAt: string): boolean {
  const since = members.get(participantId ?? "");
  return since !== undefined && (!since || since >= startedAt);
}

/**
 * What of the open chat's work waits for the User's answer on a card that
 * holds its turn (her question, permission or plan approval; the User,
 * 2026-12-03: held by her card is waiting, not working). `all`: every member
 * at work waits for her (chatWorkWaitsForUser, as the chat list says), so the
 * composer's Send keeps its arrow and the classic view's running pill says
 * it waits for her. `members`: each member whose turn waits for her and
 * since when, the sessions view's own (`sessionsHeld`) or, in the classic
 * view, worked out by the same rule; a member whose turn waits in its call
 * for members who wait for her is not one (its row shows its call, as its CLI
 * shows a subagent at work), though `all` counts it held. `liveRuns`: the
 * chat's live runs, each
 * with its member. Both keep their identity while they stay the same, so
 * what reads them is not worked out again on every update of the chat.
 */
export function useChatWorkHeld(
  conversation: Pick<Conversation, "metadata" | "messages">,
  sessionsHeld: ReadonlyMap<string, string> | undefined,
  runs: Pick<ActiveChatRunSummary, "runIds" | "participantIdsByRunId">
): { all: boolean; members: ReadonlyMap<string, string>; liveRuns: ReadonlyMap<string, string> } {
  const { messages, metadata } = conversation;
  const all = useMemo(() => chatWorkWaitsForUser({ messages, metadata }), [messages, metadata]);
  const approvals = metadata.pendingAppToolApprovals;
  // By value: the summary is new on every update of the chat.
  const runKey = runs.runIds.map((runId) => `${runId}\u0001${runs.participantIdsByRunId.get(runId) ?? ""}`).join("\u0000");
  const liveRuns = useMemo<ReadonlyMap<string, string>>(() => pairs(runKey), [runKey]);
  const classic = sessionsHeld === undefined;
  const classicHeld = useMemo(() => {
    if (!classic) return undefined;
    const cards = Array.isArray(approvals) ? approvals as SessionsWaitingApproval[] : undefined;
    return sessionsMembersWaitingSince(messages, cards, new Set(liveRuns.keys()));
  }, [approvals, classic, liveRuns, messages]);
  const key = [...(sessionsHeld ?? classicHeld ?? [])].map((entry) => entry.join("\u0001")).sort().join("\u0000");
  const members = useMemo<ReadonlyMap<string, string>>(() => pairs(key), [key]);
  return useMemo(() => ({ all, members, liveRuns }), [all, members, liveRuns]);
}

function pairs(key: string): Map<string, string> {
  return new Map(key ? key.split("\u0000").map((entry) => entry.split("\u0001") as [string, string]) : []);
}
