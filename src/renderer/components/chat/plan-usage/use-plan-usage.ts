import { useCallback, useSyncExternalStore } from "react";

import type { MachineListResult } from "../../../../shared/machineLink";
import { EMPTY_PLAN_USAGE_VIEW, memberPlanUsage, planUsagePollMs } from "../../../../shared/planUsage";
import type { ChatParticipant, PlanUsageProvider, PlanUsageRefreshRequest, PlanUsageRefreshResult, PlanUsageSnapshot, PlanUsageView } from "../../../../shared/types";
import { machineIdOf } from "../use-cli-start-defaults";

/**
 * The plan usage of the members' CLI accounts as the main process knows it
 * (this computer's CLIs, and each machine's through the User's server),
 * shared by every ring: one subscription and one question to the main
 * process, kept while any ring is shown.
 */
let current: PlanUsageView = EMPTY_PLAN_USAGE_VIEW;
const listeners = new Set<() => void>();
let stopListening: (() => void) | undefined;

function publish(next: PlanUsageView): void {
  const woke = current.wake !== next.wake && current.wake !== undefined;
  const previous = current;
  current = next;
  for (const target of targets.values()) {
    const before = snapshotOf(target, previous);
    const after = snapshotOf(target, next);
    if (target.state.failed && after?.checkedAt && !after.failure && after.checkedAt !== before?.checkedAt) {
      target.failures = 0;
      target.lastComplete = Date.now();
      signal(target, { failed: undefined });
    } else if (cliFailure(target.state.failed) && freshAfter(after, before)) {
      // A member's live event brought new figures: the CLI answers again.
      signal(target, { failed: undefined });
    }
    if (after?.needsVerification && before?.changedAt !== after.changedAt) target.verifyAt ??= Date.now() + 1_000;
    if ((before && !after) || (after?.invalidated && before?.changedAt !== after.changedAt)) {
      target.lastComplete = 0;
      target.failures = 0;
      target.due = 0;
    } else if (woke) requestOnReturn(target);
  }
  schedule();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopListening) {
    let changed = false;
    // Component tests mount composers without the whole bridge.
    const bridge = globalThis.window?.consensus;
    const off = bridge?.onPlanUsageChanged?.((next) => {
      changed = true;
      publish(next);
    });
    stopListening = () => {
      changed = true;
      off?.();
    };
    void bridge?.getPlanUsage?.().then((view) => {
      if (view && !changed) publish(view);
    }).catch(() => undefined);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopListening?.();
      stopListening = undefined;
    }
  };
}

export function usePlanUsageView(): PlanUsageView {
  return useSyncExternalStore(subscribe, () => current, () => EMPTY_PLAN_USAGE_VIEW);
}

/** The figures of the CLIs where a member runs: this computer's, or its
 *  machine's (none while that machine is not known). */
export function planUsageSnapshotsOf(
  place: Pick<ChatParticipant, "homeMachineId" | "cloudRun">,
  view: PlanUsageView,
  machines: MachineListResult
): readonly PlanUsageSnapshot[] | undefined {
  if (!place.homeMachineId && !place.cloudRun) return view.local;
  const machineId = machineIdOf(place, machines);
  return machineId ? view.machines[machineId]?.snapshots : undefined;
}

/** The members with no ring (MemberPlanUsageRing), one id per line: drawn
 *  again only when that changes, not with every figure read. */
export function useMembersWithoutPlanUsage(members: readonly ChatParticipant[], machines: MachineListResult): string {
  return useSyncExternalStore(subscribe, () => members
    .filter((member) => memberPlanUsage(member, planUsageSnapshotsOf(member, current, machines)).state === "none")
    .map((member) => member.id).join("\n"));
}

interface CheckState {
  now: number;
  reading: boolean;
  failed?: PlanUsageRefreshResult["failed"];
}
interface Target {
  request: PlanUsageRefreshRequest;
  observers: Map<() => void, string | undefined>;
  state: CheckState;
  due: number;
  verifyAt?: number;
  failures: number;
  lastReset: number;
  resetRetries: number;
  lastAttempt?: string;
  lastComplete: number;
}
const idle: CheckState = { now: 0, reading: false };
const targets = new Map<string, Target>();
let timer: ReturnType<typeof setTimeout> | undefined;
const visible = () => globalThis.document?.visibilityState === "visible";
const snapshotOf = (t: Target, view = current): PlanUsageSnapshot | undefined =>
  (t.request.machineId ? view.machines[t.request.machineId]?.snapshots : view.local)?.find((s) => s.provider === t.request.provider);
const cliFailure = (failed: CheckState["failed"]): boolean => failed === "read-failed" || failed === "signed-out";
/** A reading newer than `before` without a failure: new figures from the CLI. */
const freshAfter = (after: PlanUsageSnapshot | undefined, before: PlanUsageSnapshot | undefined): boolean =>
  Boolean(after && !after.failure && !after.invalidated && after.changedAt !== before?.changedAt);

function requestOnReturn(t: Target): void {
  if (!t.state.reading && !t.failures && Date.now() - t.lastComplete >= 60_000) t.due = 0;
}

function signal(t: Target, change: Partial<CheckState> = {}): void {
  t.state = { ...t.state, now: Date.now(), ...change };
  for (const fn of t.observers.keys()) fn();
}

/** `userRequested`: the User pressed Refresh, so the CLI is read even
 *  during its pause after failures (the ring's own checks wait it out). */
function check(t: Target, userRequested = false): void {
  if (t.state.reading || !window.consensus?.refreshPlanUsage) return;
  const previous = current;
  t.due = Infinity;
  t.verifyAt = undefined;
  signal(t, { reading: true });
  void window.consensus.refreshPlanUsage({ ...t.request, force: true, ...(userRequested ? { userRequested: true } : {}) }).catch(() => undefined).then((result) => {
    if (current === previous && result?.view) publish(result.view);
    const snapshot = snapshotOf(t);
    const superseded = snapshot?.checkedAt && !snapshot.failure && snapshot.checkedAt !== snapshotOf(t, previous)?.checkedAt &&
      result?.view && snapshot.checkedAt !== snapshotOf(t, result.view)?.checkedAt;
    // The read failed, but a live event brought new figures since its answer.
    const answered = result?.view ? snapshotOf(t, result.view) : undefined;
    const pushed = Boolean(answered?.failure) && freshAfter(snapshot, answered);
    const failed = superseded || pushed ? undefined : result ? result.failed : "read-failed";
    const attempt = snapshot?.attemptedAt;
    const cliFailure = failed === "read-failed" || failed === "signed-out";
    if (!failed || failed === "unconfirmed") t.failures = 0;
    else if (!cliFailure || !attempt || attempt !== t.lastAttempt) t.failures++;
    t.lastAttempt = attempt;
    t.lastComplete = Date.now();
    if (!failed && snapshot?.windows.some((window) => Date.parse(window.resetsAt ?? "") === t.lastReset)) t.resetRetries++;
    const delay = t.failures ? Math.min(300_000, 5_000 * 2 ** Math.min(t.failures - 1, 6)) : planUsagePollMs(t.request.provider, snapshot, t.observers.values());
    if (t.due !== 0) t.due = t.lastComplete + delay;
    signal(t, { reading: false, failed });

    schedule();
  });
}

function schedule(): void {
  clearTimeout(timer);
  if (!targets.size || !visible()) return;
  const now = Date.now();
  let next = now + 60_000;
  for (const t of targets.values()) {
    if (!t.observers.size) continue;
    const snapshot = snapshotOf(t);
    const poll = snapshot?.hasPlanLimits === false ? Infinity : planUsagePollMs(t.request.provider, snapshot, t.observers.values());
    const full = Date.parse(snapshot?.checkedAt ?? "");
    if (!t.state.reading && t.due !== 0 && !t.failures && t.lastComplete) {
      const retry = t.resetRetries > 0 && t.resetRetries <= 3 ? 30_000 * t.resetRetries : Infinity;
      t.due = t.lastComplete + Math.min(poll, retry);
    }
    if (t.verifyAt !== undefined && !t.failures) t.due = Math.min(t.due, t.verifyAt);
    const resets = snapshot?.windows.map((w) => Date.parse(w.resetsAt ?? "")).filter(Number.isFinite) ?? [];
    const expired = Math.max(0, ...resets.filter((at) => at <= now));
    if (expired > t.lastReset) {
      t.lastReset = expired;
      t.resetRetries = 0;
      if (!t.failures && (!Number.isFinite(full) || full < expired)) t.due = 0;
    }
    if (!resets.includes(t.lastReset)) t.resetRetries = 0;
    const networkDue = document.hasFocus() && !t.state.reading ? t.due : Infinity;
    const ageTick = t.state.now + 60_000;
    next = Math.min(next, Math.max(now, ageTick), networkDue, ...resets.filter((at) => at > now));
  }
  if ([...targets.values()].some((target) => target.observers.size)) timer = setTimeout(tick, Math.max(0, next - now));
}

function tick(): void {
  if (!visible()) return;
  const now = Date.now();
  for (const t of targets.values()) {
    if (!t.observers.size) continue;
    signal(t);
    if (document.hasFocus() && t.due <= now) check(t);
  }
  schedule();
}

function activity(): void {
  if (visible()) for (const t of targets.values()) {
    if (!t.observers.size) continue;
    signal(t);
    if (document.hasFocus()) requestOnReturn(t);
  }
  schedule();
}

function keyFor(provider?: string, machineId?: string): string {
  return JSON.stringify([machineId, provider]);
}

export function usePlanUsageCheck(provider: PlanUsageProvider | undefined, machineId: string | undefined, model: string | undefined) {
  const key = keyFor(provider, machineId);
  const observe = useCallback((listener: () => void) => {
    if (!provider || !globalThis.document || !window.consensus?.refreshPlanUsage) return () => undefined;
    // Retain a recent result across model changes and chat switches without keeping a timer for it.
    for (const [otherKey, item] of targets) {
      if (!item.observers.size && !item.state.reading && Date.now() - item.lastComplete > 300_000) targets.delete(otherKey);
    }
    let target = targets.get(key);
    if (!target) {
      target = { request: { provider, machineId }, observers: new Map(), state: { now: Date.now(), reading: false }, due: 0, lastReset: 0, resetRetries: 0, failures: 0, lastComplete: 0 };
      targets.set(key, target);
    }
    if (!target.observers.size) requestOnReturn(target);
    target.observers.set(listener, model);
    for (const event of ["focus", "blur", "online"]) window.addEventListener(event, activity);
    document.addEventListener("visibilitychange", activity);
    schedule();
    return () => {
      target.observers.delete(listener);
      if (![...targets.values()].some((t) => t.observers.size)) {
        for (const event of ["focus", "blur", "online"]) window.removeEventListener(event, activity);
        document.removeEventListener("visibilitychange", activity);
      }
      schedule();
    };
  }, [key, provider, machineId, model]);
  const state = useSyncExternalStore(observe, () => targets.get(key)?.state ?? idle, () => idle);
  return {
    ...state,
    refresh: () => { const t = targets.get(key); if (t) check(t, true); },
    // Its card or detail opened: read what is over a minute old, even in a window without focus, where polling waits.
    opened: () => {
      const t = targets.get(key);
      if (t && !t.state.reading && !t.failures && Date.now() - t.lastComplete >= 60_000) check(t);
    }
  };
}
