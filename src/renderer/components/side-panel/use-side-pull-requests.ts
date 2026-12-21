import { useCallback, useEffect, useRef, useState } from "react";

import type { TasksUpdatedEvent } from "../../../shared/tasks";
import type { ChatMessage, ListChatPullRequestsResult } from "../../../shared/types";

const USER_PR_URL_SNIPPET = /https?:\/\/[^\s)>"']+\/pull\/[1-9]\d*/gi;

export interface MessagePrBaseline {
  latestDoneId: string;
  latestSeenMs: number;
  userLinksById: Map<string, string>;
}

function normalizedUserPrLinks(content: string): string {
  if (!content.includes("/pull/")) return "";
  const matches = content.match(USER_PR_URL_SNIPPET);
  if (!matches) return "";
  return [...new Set(matches.map((match) => match.toLowerCase()))].sort().join(",");
}

function messageTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** Captures the initial PR-relevant message state so historical pages inserted by
 *  scrolling or search jumps (already scanned in SQLite) do not trigger rescans,
 *  while new replies, new user PR links, and live edits to user PR links do. */
export function buildMessagePrBaseline(messages: readonly ChatMessage[]): MessagePrBaseline {
  let latestDoneId = "";
  let latestDoneMs = Number.NEGATIVE_INFINITY;
  let latestSeenMs = Number.NEGATIVE_INFINITY;
  const userLinksById = new Map<string, string>();
  for (const message of messages) {
    const ms = messageTimestampMs(message.createdAt);
    if (Number.isFinite(ms) && ms > latestSeenMs) {
      latestSeenMs = ms;
    }
    if (message.role === "participant" && message.status === "done" && ms >= latestDoneMs) {
      latestDoneMs = ms;
      latestDoneId = message.id;
    } else if (message.role === "user") {
      userLinksById.set(message.id, normalizedUserPrLinks(message.content));
    }
  }
  return { latestDoneId, latestSeenMs, userLinksById };
}

/** Compares `messages` against the previous baseline and updates it in place.
 *  Returns true only on a newer finished reply, a newly appended user PR link,
 *  or an edited user PR link; ignores historical pages loaded before `latestSeenMs`. */
export function advanceMessagePrBaseline(baseline: MessagePrBaseline, messages: readonly ChatMessage[]): boolean {
  let changed = false;
  let latestDoneId = "";
  let latestDoneMs = Number.NEGATIVE_INFINITY;
  let nextLatest = baseline.latestSeenMs;

  for (const message of messages) {
    const ms = messageTimestampMs(message.createdAt);
    if (Number.isFinite(ms) && ms > nextLatest) {
      nextLatest = ms;
    }
    if (message.role === "participant" && message.status === "done" && ms >= latestDoneMs) {
      latestDoneMs = ms;
      latestDoneId = message.id;
    } else if (message.role === "user") {
      const links = normalizedUserPrLinks(message.content);
      const previous = baseline.userLinksById.get(message.id);
      if (previous !== undefined) {
        if (previous !== links) {
          baseline.userLinksById.set(message.id, links);
          changed = true;
        }
      } else {
        baseline.userLinksById.set(message.id, links);
        const isHistoricalPage = Number.isFinite(baseline.latestSeenMs) && Number.isFinite(ms) && ms < baseline.latestSeenMs;
        if (!isHistoricalPage && links) {
          changed = true;
        }
      }
    }
  }

  if (latestDoneId !== baseline.latestDoneId && latestDoneId !== "") {
    baseline.latestDoneId = latestDoneId;
    changed = true;
  }
  baseline.latestSeenMs = nextLatest;
  return changed;
}

export interface SidePullRequestsState {
  result?: ListChatPullRequestsResult;
  refreshing: boolean;
  refresh: () => void;
}

export interface UseSidePullRequestsInputs {
  conversationId: string;
  enabled: boolean;
  activeRunIds: readonly string[];
  messages: readonly ChatMessage[];
  repoPath?: string;
  mainSessionLocal: boolean;
  /** `undefined` while repo inspection is pending; `""` for confirmed detached HEAD / non-repo; branch name otherwise. */
  currentBranch?: string;
}

type LoadSource = "initial" | "focus" | "mutation" | "explicit";

function preserveRowsOnError(
  previous: ListChatPullRequestsResult | undefined,
  incoming: ListChatPullRequestsResult,
  checkoutDirty: boolean
): ListChatPullRequestsResult {
  if (incoming.authState !== "error" || incoming.items.length > 0 || checkoutDirty || !previous?.items.length) {
    return incoming;
  }
  const sameCheckout = !incoming.checkoutKey || !previous.checkoutKey || incoming.checkoutKey === previous.checkoutKey;
  const keptItems = sameCheckout
    ? previous.items
    : previous.items.flatMap((item) => {
        const sources = item.sources.filter((source) => source !== "branch");
        return sources.length > 0 ? [{ ...item, sources }] : [];
      });
  if (keptItems.length === 0) {
    return incoming;
  }
  return {
    ...previous,
    items: keptItems,
    ...(incoming.checkoutKey ? { checkoutKey: incoming.checkoutKey } : {}),
    authState: "error",
    error: incoming.error ?? "Could not load pull requests."
  };
}

/** Loads and refreshes PRs for the open chat without burning GitHub API quota:
 *  - explicit Refresh, finished runs, and genuine checkout/location switches use `refresh: true`;
 *  - initial repo discovery (`undefined -> branch`) establishes the baseline without forcing refresh;
 *  - passive focus is ignored while a forced refresh is in flight, while concurrent task/message
 *    mutations transfer to the newest forced request and drain once it settles;
 *  - state updates compute next state outside `setState` (pure under React 18 StrictMode) and keep
 *    only matching-checkout or chat/task-linked rows on empty error results. */
export function useSidePullRequests({
  conversationId,
  enabled,
  activeRunIds,
  messages,
  repoPath,
  mainSessionLocal,
  currentBranch
}: UseSidePullRequestsInputs): SidePullRequestsState {
  const [state, setState] = useState<{
    result?: ListChatPullRequestsResult;
    resultKey?: string;
    refreshing: boolean;
  }>({ refreshing: false });
  const requestSeq = useRef(0);
  const forcedInFlightRef = useRef<{ seq: number; explicit: boolean } | undefined>();
  const pendingAfterForcedRef = useRef(false);
  const checkoutDirtyRef = useRef(false);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const pendingHiddenRef = useRef<"none" | "cached" | "force">("none");
  const lastSettledRef = useRef<{ result?: ListChatPullRequestsResult; resultKey?: string; refreshing: boolean }>({ refreshing: false });
  const messageBaselineRef = useRef<MessagePrBaseline | undefined>();
  if (!messageBaselineRef.current) {
    messageBaselineRef.current = buildMessagePrBaseline(messages);
  }
  const trackerRef = useRef<{
    activeRunIds: Set<string>;
    repoPath?: string;
    mainSessionLocal: boolean;
    currentBranch?: string;
  }>({
    activeRunIds: new Set(activeRunIds),
    repoPath,
    mainSessionLocal,
    currentBranch
  });

  const load = useCallback((refresh: boolean, showIndicator: boolean, source: LoadSource): void => {
    const listFn = window.consensus?.listChatPullRequests;
    if (typeof listFn !== "function" || !conversationId) {
      return;
    }
    if (forcedInFlightRef.current && !refresh) {
      // Passive focus during an automatic refresh (e.g. terminal branch switch mid-turn) queues one rescan;
      // passive focus during an explicit manual Refresh is still ignored.
      if (source === "mutation" || (source === "focus" && !forcedInFlightRef.current.explicit)) {
        pendingAfterForcedRef.current = true;
      }
      return;
    }
    const seq = ++requestSeq.current;
    if (refresh) {
      if (!forcedInFlightRef.current) {
        pendingAfterForcedRef.current = false;
      }
      forcedInFlightRef.current = { seq, explicit: source === "explicit" };
    }
    if (showIndicator) {
      lastSettledRef.current = { ...lastSettledRef.current, refreshing: true };
      setState((current) => (current.refreshing ? current : { ...current, refreshing: true }));
    }
    const commitSettled = (nextResult: ListChatPullRequestsResult, clearCheckoutDirty: boolean): void => {
      if (requestSeq.current !== seq) return;
      const queuedMutation = forcedInFlightRef.current?.seq === seq && pendingAfterForcedRef.current;
      if (forcedInFlightRef.current?.seq === seq) {
        forcedInFlightRef.current = undefined;
        pendingAfterForcedRef.current = false;
      }
      if (clearCheckoutDirty) {
        checkoutDirtyRef.current = false;
      }
      const resultKey = JSON.stringify(nextResult);
      const prev = lastSettledRef.current;
      const unchanged = prev.resultKey === resultKey && !prev.refreshing;
      lastSettledRef.current = { result: nextResult, resultKey, refreshing: false };
      if (!unchanged) {
        setState({ result: nextResult, resultKey, refreshing: false });
      }
      if (queuedMutation && enabledRef.current) {
        load(false, false, "mutation");
      }
    };
    void listFn({ conversationId, refresh })
      .then((rawResult) => {
        if (requestSeq.current !== seq) return;
        const resolved = preserveRowsOnError(lastSettledRef.current.result, rawResult, checkoutDirtyRef.current);
        commitSettled(resolved, rawResult.authState !== "error" || rawResult.items.length > 0);
      })
      .catch(() => {
        if (requestSeq.current !== seq) return;
        const fallback = preserveRowsOnError(
          lastSettledRef.current.result,
          { items: [], authState: "error", error: "Could not load pull requests.", multiRepo: false },
          checkoutDirtyRef.current
        );
        commitSettled(fallback, false);
      });
  }, [conversationId]);

  useEffect(() => {
    if (!enabled) return undefined;
    const pending = pendingHiddenRef.current;
    pendingHiddenRef.current = "none";
    const force = pending === "force";
    load(force, force, "initial");
    return () => {
      requestSeq.current += 1;
      forcedInFlightRef.current = undefined;
      pendingAfterForcedRef.current = false;
    };
  }, [enabled, load]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onFocus = (): void => load(false, false, "focus");
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, load]);

  useEffect(() => {
    let head: number | undefined;
    const off = window.consensus?.onTasksUpdated?.((event: TasksUpdatedEvent) => {
      if (event.head !== undefined && event.head === head) return;
      if (event.head !== undefined) head = event.head;
      if (enabledRef.current) {
        load(false, false, "mutation");
      } else if (pendingHiddenRef.current === "none") {
        pendingHiddenRef.current = "cached";
      }
    });
    return () => { off?.(); };
  }, [load]);

  useEffect(() => {
    const prev = trackerRef.current;
    const nextRunSet = new Set(activeRunIds);
    trackerRef.current = { activeRunIds: nextRunSet, repoPath, mainSessionLocal, currentBranch };

    let finishedRun = false;
    for (const runId of prev.activeRunIds) {
      if (!nextRunSet.has(runId)) {
        finishedRun = true;
        break;
      }
    }
    const branchChanged = prev.currentBranch !== undefined && prev.currentBranch !== currentBranch;
    const checkoutChanged = prev.repoPath !== repoPath
      || prev.mainSessionLocal !== mainSessionLocal
      || branchChanged;
    const messagesChanged = advanceMessagePrBaseline(messageBaselineRef.current!, messages);

    if (checkoutChanged) {
      checkoutDirtyRef.current = true;
    }

    if (finishedRun || checkoutChanged) {
      if (enabled) {
        load(true, false, "mutation");
      } else {
        pendingHiddenRef.current = "force";
      }
    } else if (messagesChanged) {
      if (enabled) {
        load(false, false, "mutation");
      } else if (pendingHiddenRef.current === "none") {
        pendingHiddenRef.current = "cached";
      }
    }
  }, [activeRunIds, currentBranch, enabled, load, mainSessionLocal, messages, repoPath]);

  const refresh = useCallback(() => load(true, true, "explicit"), [load]);
  return {
    result: state.result,
    refreshing: state.refreshing,
    refresh
  };
}
