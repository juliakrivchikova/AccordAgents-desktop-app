import { useMemo, useRef, useSyncExternalStore } from "react";

import { compactingInTurn } from "../../shared/chatRosterStatus";
import type { MemberRestartInProgress } from "../../shared/memberRestart";
import type { AgentRunProgress, ReviewProgress } from "../../shared/types";
import {
  chatThinkingRows,
  latestNonMessageProgress,
  type ChatThinkingRow
} from "../components/chat/chat-conversation-progress";
import {
  getMessageLiveProgress,
  getNonMessageItemsForRuns,
  getNonMessageVersion,
  getRestartingMembers,
  subscribeMessageProgress,
  subscribeNonMessageRunProgress,
  subscribeRestartingMembers
} from "./progress-store";

const NO_THINKING_ROWS: ChatThinkingRow[] = [];
const EMPTY_LIVE_MAP: ReadonlyMap<string, AgentRunProgress> = new Map();
const NOOP_UNSUBSCRIBE = (): void => undefined;

/** A reply's live steps while it is asked for (its reply is running). They
 *  stay until its saved copy comes: the end of its run reaches the store a
 *  moment before the reply is saved done, and meanwhile it was drawn as a
 *  bare "Working for", everything under it jumping up and back (the User,
 *  2026-12-19). */
export function useMessageLiveProgress(messageId: string | undefined): AgentRunProgress | undefined {
  const subscribe = useMemo(
    () => (messageId ? (listener: () => void) => subscribeMessageProgress(messageId, listener) : () => NOOP_UNSUBSCRIBE),
    [messageId]
  );
  const live = useSyncExternalStore(subscribe, () => (messageId ? getMessageLiveProgress(messageId) : undefined));
  const held = useRef<{ id?: string; live?: AgentRunProgress }>({});
  if (live !== undefined || held.current.id !== messageId) held.current = { id: messageId, live };
  return held.current.live;
}

/** useMessageLiveProgress for several replies, each held the same way. */
export function useMessagesLiveProgress(messageIds: readonly string[]): ReadonlyMap<string, AgentRunProgress> {
  const key = messageIds.join("\0");
  const idsRef = useRef(messageIds);
  idsRef.current = messageIds;
  const subscribe = useMemo(() => {
    if (messageIds.length === 0) return () => NOOP_UNSUBSCRIBE;
    const ids = [...messageIds];
    return (listener: () => void) => {
      const unsubs = ids.map((id) => subscribeMessageProgress(id, listener));
      return () => { for (const unsub of unsubs) unsub(); };
    };
  }, [key]);
  const snapshotRef = useRef<ReadonlyMap<string, AgentRunProgress>>(EMPTY_LIVE_MAP);
  return useSyncExternalStore(subscribe, () => {
    const ids = idsRef.current;
    if (ids.length === 0) {
      snapshotRef.current = EMPTY_LIVE_MAP;
      return EMPTY_LIVE_MAP;
    }
    const prev = snapshotRef.current;
    let count = 0;
    let same = true;
    for (const id of ids) {
      const live = getMessageLiveProgress(id) ?? prev.get(id);
      if (live !== undefined) count += 1;
      if (prev.get(id) !== live) same = false;
    }
    if (same && prev.size === count) return prev;
    if (count === 0) {
      snapshotRef.current = EMPTY_LIVE_MAP;
      return EMPTY_LIVE_MAP;
    }
    const next = new Map<string, AgentRunProgress>();
    for (const id of ids) {
      const live = getMessageLiveProgress(id) ?? prev.get(id);
      if (live !== undefined) next.set(id, live);
    }
    snapshotRef.current = next;
    return next;
  });
}

/** The members whose running reply says they compact their context now
 *  (compactingInTurn), among the replies `messageIds`: a new set only when
 *  that changes, not with every frame a reply streams. */
export function useMembersCompactingInTurn(messageIds: readonly string[]): ReadonlySet<string> {
  const key = messageIds.join("\0");
  const subscribe = useMemo(() => (listener: () => void) => {
    const unsubs = key ? key.split("\0").map((id) => subscribeMessageProgress(id, listener)) : [];
    return () => { for (const unsub of unsubs) unsub(); };
  }, [key]);
  const compacting = useSyncExternalStore(subscribe, () => (key ? key.split("\0") : []).map(getMessageLiveProgress)
    .flatMap((live) => live?.participantId && compactingInTurn(live.activityEvents) ? [live.participantId] : []).sort().join("\0"));
  return useMemo(() => new Set(compacting ? compacting.split("\0") : []), [compacting]);
}

function sameThinkingRows(left: readonly ChatThinkingRow[], right: readonly ChatThinkingRow[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.key !== b.key ||
      a.activity !== b.activity ||
      a.updatedAt !== b.updatedAt ||
      a.activityEvents !== b.activityEvents
    ) {
      return false;
    }
  }
  return true;
}

export function useChatThinkingRows(
  relevantRunIds: ReadonlySet<string>,
  sessionsMainId?: string
): ChatThinkingRow[] {
  const runKey = [...relevantRunIds].sort().join("\0");
  const runIdsRef = useRef(relevantRunIds);
  runIdsRef.current = relevantRunIds;
  const subscribe = useMemo(() => {
    if (relevantRunIds.size === 0) return () => NOOP_UNSUBSCRIBE;
    const ids = new Set(relevantRunIds);
    return (listener: () => void) => subscribeNonMessageRunProgress(ids, listener);
  }, [runKey]);
  const cacheRef = useRef<{ version: number; runKey: string; mainId?: string; rows: ChatThinkingRow[] }>({
    version: -1,
    runKey: "",
    mainId: undefined,
    rows: NO_THINKING_ROWS
  });
  return useSyncExternalStore(subscribe, () => {
    const version = getNonMessageVersion();
    const cache = cacheRef.current;
    if (cache.version === version && cache.runKey === runKey && cache.mainId === sessionsMainId) {
      return cache.rows;
    }
    const items = getNonMessageItemsForRuns(runIdsRef.current);
    const computed = items.length === 0
      ? NO_THINKING_ROWS
      : chatThinkingRows(items).filter((row) => !sessionsMainId || !row.participantId || row.participantId === sessionsMainId);
    const rows = computed.length === 0
      ? NO_THINKING_ROWS
      : sameThinkingRows(cache.rows, computed)
        ? cache.rows
        : computed;
    cacheRef.current = { version, runKey, mainId: sessionsMainId, rows };
    return rows;
  });
}

export function useLatestComposerProgress(
  heldLiveRuns: ReadonlyMap<string, string>,
  heldMembers: ReadonlyMap<string, string>,
  enabled = true
): ReviewProgress | undefined {
  const runKey = enabled ? [...heldLiveRuns.keys()].sort().join("\0") : "";
  const heldRef = useRef({ heldLiveRuns, heldMembers, enabled });
  heldRef.current = { heldLiveRuns, heldMembers, enabled };
  const subscribe = useMemo(() => {
    if (!enabled || heldLiveRuns.size === 0) return () => NOOP_UNSUBSCRIBE;
    const ids = new Set(heldLiveRuns.keys());
    return (listener: () => void) => subscribeNonMessageRunProgress(ids, listener);
  }, [enabled, runKey]);
  return useSyncExternalStore(subscribe, () => {
    const { heldLiveRuns: liveRuns, heldMembers: members, enabled: isEnabled } = heldRef.current;
    if (!isEnabled || liveRuns.size === 0) return undefined;
    const items = getNonMessageItemsForRuns(new Set(liveRuns.keys()));
    if (items.length === 0) return undefined;
    return latestNonMessageProgress(
      items,
      (item) => !liveRuns.has(item.runId) || members.has(item.agentProgress?.participantId ?? liveRuns.get(item.runId) ?? "")
    );
  });
}

export function useRestartingMembers(): ReadonlyMap<string, MemberRestartInProgress> {
  return useSyncExternalStore(subscribeRestartingMembers, getRestartingMembers);
}
