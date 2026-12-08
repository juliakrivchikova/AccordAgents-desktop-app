import { restartingMembers, type MemberRestartInProgress } from "../../shared/memberRestart";
import type { AgentRunProgress, ReviewProgress } from "../../shared/types";
import { liveMessageProgressById } from "../components/chat/chat-conversation-progress";
import { PROGRESS_LOG_LIMIT, appendProgress } from "./progress-log";

export {
  useChatThinkingRows,
  useLatestComposerProgress,
  useMessageLiveProgress,
  useMessagesLiveProgress,
  useRestartingMembers,
  useRunProgressLog
} from "./use-progress-store";

const RUN_ENDS: ReadonlySet<ReviewProgress["phase"]> = new Set(["done", "cancelled", "error"]);
const NO_PROGRESS: ReviewProgress[] = [];
const EMPTY_RESTARTING: ReadonlyMap<string, MemberRestartInProgress> = new Map();
const NOOP_UNSUBSCRIBE = (): void => undefined;

type Listener = () => void;

const log: ReviewProgress[] = [];
let logVersion = 0;
let liveByMessageId = new Map<string, AgentRunProgress>();
let runIdByMessageId = new Map<string, string>();
let nonMessageByRun = new Map<string, ReviewProgress[]>();
let nonMessageVersion = 0;
let restartingById: ReadonlyMap<string, MemberRestartInProgress> = EMPTY_RESTARTING;

const messageListeners = new Map<string, Set<Listener>>();
const runListeners = new Map<string, Set<Listener>>();
const nonMessageRunListeners = new Map<string, Set<Listener>>();
const restartingListeners = new Set<Listener>();
const logListeners = new Set<Listener>();

const dirtyMessages = new Set<string>();
const dirtyRuns = new Set<string>();
const dirtyNonMessageRuns = new Set<string>();
let restartingDirty = false;
let logDirty = false;

let frameId: number | undefined;
let timeoutId: number | undefined;
let flushQueued = false;

function addKeyedListener(map: Map<string, Set<Listener>>, key: string, listener: Listener): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = map.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) map.delete(key);
  };
}

function sameRestartingMap(
  left: ReadonlyMap<string, MemberRestartInProgress>,
  right: ReadonlyMap<string, MemberRestartInProgress>
): boolean {
  if (left.size !== right.size) return false;
  for (const [id, entry] of right) {
    const prev = left.get(id);
    if (!prev || prev.runId !== entry.runId || prev.message !== entry.message || prev.waiting !== entry.waiting) {
      return false;
    }
  }
  return true;
}

function rebuildIndexesFromLog(): void {
  const previousMessages = new Set(liveByMessageId.keys());
  const previousNonMessageRuns = new Set(nonMessageByRun.keys());
  liveByMessageId = liveMessageProgressById(log);
  runIdByMessageId = new Map();
  nonMessageByRun = new Map();
  for (const item of log) {
    const messageId = item.agentProgress?.messageId;
    if (messageId) {
      if (liveByMessageId.has(messageId)) {
        runIdByMessageId.set(messageId, item.runId);
      }
      continue;
    }
    const list = nonMessageByRun.get(item.runId);
    if (list) list.push(item);
    else nonMessageByRun.set(item.runId, [item]);
  }
  for (const id of previousMessages) dirtyMessages.add(id);
  for (const id of liveByMessageId.keys()) dirtyMessages.add(id);
  for (const runId of previousNonMessageRuns) dirtyNonMessageRuns.add(runId);
  for (const runId of nonMessageByRun.keys()) dirtyNonMessageRuns.add(runId);
  for (const runId of runListeners.keys()) dirtyRuns.add(runId);
  const nextRestarting = restartingMembers(log);
  if (!sameRestartingMap(restartingById, nextRestarting)) {
    restartingById = nextRestarting.size === 0 ? EMPTY_RESTARTING : nextRestarting;
    restartingDirty = true;
  }
  nonMessageVersion += 1;
  logVersion += 1;
  logDirty = true;
}

function clearScheduledFlush(): void {
  if (frameId != null && typeof window !== "undefined") {
    window.cancelAnimationFrame(frameId);
    frameId = undefined;
  }
  if (timeoutId != null && typeof window !== "undefined") {
    window.clearTimeout(timeoutId);
    timeoutId = undefined;
  }
  flushQueued = false;
}

export function flushProgressStoreNow(): void {
  clearScheduledFlush();
  const messages = dirtyMessages.size > 0 ? [...dirtyMessages] : undefined;
  const runs = dirtyRuns.size > 0 ? [...dirtyRuns] : undefined;
  const nonMsgRuns = dirtyNonMessageRuns.size > 0 ? [...dirtyNonMessageRuns] : undefined;
  const notifyRestarting = restartingDirty;
  const notifyLog = logDirty;
  dirtyMessages.clear();
  dirtyRuns.clear();
  dirtyNonMessageRuns.clear();
  restartingDirty = false;
  logDirty = false;

  if (messages) {
    for (const messageId of messages) {
      const listeners = messageListeners.get(messageId);
      if (listeners) for (const listener of [...listeners]) listener();
    }
  }
  if (nonMsgRuns) {
    const fired = new Set<Listener>();
    for (const runId of nonMsgRuns) {
      const listeners = nonMessageRunListeners.get(runId);
      if (!listeners) continue;
      for (const listener of listeners) fired.add(listener);
    }
    for (const listener of fired) listener();
  }
  if (runs) {
    const fired = new Set<Listener>();
    for (const runId of runs) {
      const listeners = runListeners.get(runId);
      if (!listeners) continue;
      for (const listener of listeners) fired.add(listener);
    }
    for (const listener of fired) listener();
  }
  if (notifyRestarting) {
    for (const listener of [...restartingListeners]) listener();
  }
  if (notifyLog) {
    for (const listener of [...logListeners]) listener();
  }
}

function scheduleFlush(): void {
  if (flushQueued) return;
  if (typeof window === "undefined" || typeof document === "undefined") {
    flushProgressStoreNow();
    return;
  }
  flushQueued = true;
  if (document.visibilityState === "visible" && typeof window.requestAnimationFrame === "function") {
    frameId = window.requestAnimationFrame(flushProgressStoreNow);
    return;
  }
  timeoutId = window.setTimeout(flushProgressStoreNow, 16);
}

function syncNonMessageRunFromLog(runId: string): void {
  const items: ReviewProgress[] = [];
  for (const entry of log) {
    if (entry.runId === runId && !entry.agentProgress?.messageId) {
      items.push(entry);
    }
  }
  if (items.length > 0) nonMessageByRun.set(runId, items);
  else nonMessageByRun.delete(runId);
  nonMessageVersion += 1;
  dirtyNonMessageRuns.add(runId);
}

/** Appends a progress event preserving appendProgress semantics (500-item cap,
 *  body eviction, carried plan) and schedules scoped notifications. */
export function recordProgress(item: ReviewProgress): void {
  const evicted = log.length >= PROGRESS_LOG_LIMIT ? log[0] : undefined;
  appendProgress(log, item);
  const pushed = log[log.length - 1]!;

  if (evicted && log[0] !== evicted) {
    const evictedMsgId = evicted.agentProgress?.messageId;
    if (evictedMsgId) {
      if (liveByMessageId.get(evictedMsgId) === evicted.agentProgress) {
        liveByMessageId.delete(evictedMsgId);
        runIdByMessageId.delete(evictedMsgId);
        dirtyMessages.add(evictedMsgId);
      }
    } else if (evicted.runId !== pushed.runId) {
      syncNonMessageRunFromLog(evicted.runId);
    }
  }

  dirtyRuns.add(pushed.runId);
  logVersion += 1;
  logDirty = true;

  if (RUN_ENDS.has(pushed.phase)) {
    for (const [messageId, runId] of [...runIdByMessageId]) {
      if (runId === pushed.runId) {
        liveByMessageId.delete(messageId);
        runIdByMessageId.delete(messageId);
        dirtyMessages.add(messageId);
      }
    }
    syncNonMessageRunFromLog(pushed.runId);
  } else if (pushed.agentProgress?.messageId) {
    const messageId = pushed.agentProgress.messageId;
    if (pushed.agentProgress.state === "finished") {
      if (liveByMessageId.delete(messageId)) {
        runIdByMessageId.delete(messageId);
        dirtyMessages.add(messageId);
      }
    } else {
      liveByMessageId.set(messageId, pushed.agentProgress);
      runIdByMessageId.set(messageId, pushed.runId);
      dirtyMessages.add(messageId);
    }
  } else {
    syncNonMessageRunFromLog(pushed.runId);
  }

  if (pushed.memberRestart || RUN_ENDS.has(pushed.phase) || restartingById.size > 0) {
    const nextRestarting = restartingMembers(log);
    if (!sameRestartingMap(restartingById, nextRestarting)) {
      restartingById = nextRestarting.size === 0 ? EMPTY_RESTARTING : nextRestarting;
      restartingDirty = true;
    }
  }

  scheduleFlush();
}

export function clearProgressStore(): void {
  if (log.length === 0 && liveByMessageId.size === 0 && nonMessageByRun.size === 0 && restartingById.size === 0) {
    return;
  }
  log.length = 0;
  rebuildIndexesFromLog();
  flushProgressStoreNow();
}

export function replaceProgressStore(next: readonly ReviewProgress[]): void {
  if (next.length === 0) {
    clearProgressStore();
    return;
  }
  log.length = 0;
  for (const item of next) appendProgress(log, item);
  rebuildIndexesFromLog();
  flushProgressStoreNow();
}

export function getProgressLog(): ReviewProgress[] {
  return log;
}

export function getLogVersion(): number {
  return logVersion;
}

export function getNonMessageVersion(): number {
  return nonMessageVersion;
}

export function getProgressForRuns(runIds: ReadonlySet<string>): ReviewProgress[] {
  if (runIds.size === 0 || log.length === 0) return NO_PROGRESS;
  const out: ReviewProgress[] = [];
  for (const item of log) {
    if (runIds.has(item.runId)) out.push(item);
  }
  return out.length > 0 ? out : NO_PROGRESS;
}

export function getNonMessageItemsForRuns(runIds: ReadonlySet<string>): ReviewProgress[] {
  if (runIds.size === 0 || nonMessageByRun.size === 0) return NO_PROGRESS;
  const items: ReviewProgress[] = [];
  for (const runId of runIds) {
    const list = nonMessageByRun.get(runId);
    if (list) items.push(...list);
  }
  return items;
}

export function getMessageLiveProgress(messageId: string): AgentRunProgress | undefined {
  return liveByMessageId.get(messageId);
}

export function getRestartingMembers(): ReadonlyMap<string, MemberRestartInProgress> {
  return restartingById;
}

export function subscribeMessageProgress(messageId: string, listener: Listener): () => void {
  return addKeyedListener(messageListeners, messageId, listener);
}

export function subscribeRunProgress(runIds: ReadonlySet<string>, listener: Listener): () => void {
  if (runIds.size === 0) return NOOP_UNSUBSCRIBE;
  const unsubs: Array<() => void> = [];
  for (const runId of runIds) {
    unsubs.push(addKeyedListener(runListeners, runId, listener));
  }
  return () => {
    for (const unsub of unsubs) unsub();
  };
}

export function subscribeNonMessageRunProgress(runIds: ReadonlySet<string>, listener: Listener): () => void {
  if (runIds.size === 0) return NOOP_UNSUBSCRIBE;
  const unsubs: Array<() => void> = [];
  for (const runId of runIds) {
    unsubs.push(addKeyedListener(nonMessageRunListeners, runId, listener));
  }
  return () => {
    for (const unsub of unsubs) unsub();
  };
}

export function subscribeRestartingMembers(listener: Listener): () => void {
  restartingListeners.add(listener);
  return () => { restartingListeners.delete(listener); };
}

export function subscribeLog(listener: Listener): () => void {
  logListeners.add(listener);
  return () => { logListeners.delete(listener); };
}
