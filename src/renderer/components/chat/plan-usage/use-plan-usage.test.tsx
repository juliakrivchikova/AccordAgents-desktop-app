import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { PlanUsageRefreshRequest, PlanUsageRefreshResult, PlanUsageSnapshot, PlanUsageView } from "../../../../shared/types";
import { usePlanUsageCheck, usePlanUsageView } from "./use-plan-usage";

const waitFor = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !condition(); i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  assert.ok(condition(), "condition not reached");
};

test("The ring's checks wait out failures, the User's Refresh says it is hers, and a live reading ends a stale failure", async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  document.hasFocus = () => true;
  const at = (ms: number): string => new Date(Date.now() + ms).toISOString();
  const failedRead: PlanUsageSnapshot = { provider: "codex-cli", hasPlanLimits: true, facts: [], observedAt: at(0), checkedAt: at(0), changedAt: at(1),
    windows: [{ id: "primary", label: "Weekly limit", usedPercent: 40, tone: "normal" }], failure: "read-failed" };
  const view = (snapshot: PlanUsageSnapshot): PlanUsageView => ({ local: [snapshot], machines: {} });
  const requests: PlanUsageRefreshRequest[] = [];
  let push: ((next: PlanUsageView) => void) | undefined;
  (window as unknown as { consensus: unknown }).consensus = {
    getPlanUsage: async () => view(failedRead),
    onPlanUsageChanged: (listener: (next: PlanUsageView) => void) => { push = listener; return () => undefined; },
    refreshPlanUsage: async (request: PlanUsageRefreshRequest): Promise<PlanUsageRefreshResult> => {
      requests.push(request);
      return { view: view(failedRead), failed: "read-failed" };
    }
  };
  let check: ReturnType<typeof usePlanUsageCheck> | undefined;
  const Probe = (): null => {
    usePlanUsageView();
    check = usePlanUsageCheck("codex-cli", undefined, "gpt-6.2");
    return null;
  };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await waitFor(() => requests.length === 1 && check?.failed === "read-failed" && !check.reading);
  assert.equal(requests[0].force, true);
  assert.equal(requests[0].userRequested, undefined, "the ring's own check waits out the pause after failures");
  await act(async () => check?.refresh());
  await waitFor(() => requests.length === 2 && !check?.reading);
  assert.equal(requests[1].userRequested, true, "the User's Refresh reads during the pause");
  assert.equal(check?.failed, "read-failed");
  // A member's turn reports new figures: the card no longer says "unavailable" next to them.
  await act(async () => push?.(view({ ...failedRead, windows: [{ ...failedRead.windows[0], usedPercent: 41 }], failure: undefined, changedAt: at(5) })));
  assert.equal(check?.failed, undefined);
  await act(async () => root.unmount());
});

test("Opening a ring's card reads a stale account even in a window without focus, where polling waits", async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  document.hasFocus = () => false;
  const requests: PlanUsageRefreshRequest[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    getPlanUsage: async (): Promise<PlanUsageView> => ({ local: [], machines: {} }),
    onPlanUsageChanged: () => () => undefined,
    refreshPlanUsage: async (request: PlanUsageRefreshRequest): Promise<PlanUsageRefreshResult> => {
      requests.push(request);
      return { view: { local: [], machines: {} }, failed: "read-failed" };
    }
  };
  let check: ReturnType<typeof usePlanUsageCheck> | undefined;
  const Probe = (): null => {
    usePlanUsageView();
    check = usePlanUsageCheck("gemini-cli", undefined, undefined);
    return null;
  };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  assert.equal(requests.length, 0, "no focus: the ring does not poll");
  await act(async () => check?.opened());
  await waitFor(() => requests.length === 1 && !check?.reading);
  assert.equal(requests[0].userRequested, undefined);
  await act(async () => check?.opened());
  assert.equal(requests.length, 1, "after a failed read the pause holds an opened card too");
  await act(async () => root.unmount());
});
