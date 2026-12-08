import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type {
  AgentHealth,
  PlanUsageRefreshRequest,
  PlanUsageRefreshResult,
  PlanUsageSnapshot,
  PlanUsageView,
  ProviderSettings
} from "../../../../shared/types";
import {
  TopBarPlanUsage,
  accountPlanUsage,
  observedTopBarPlanUsageProviders,
  topBarPlanUsageSummary
} from "./top-bar-plan-usage";

const waitFor = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !condition(); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  assert.ok(condition(), "condition not reached");
};

const readyAgent = (kind: AgentHealth["kind"]): AgentHealth => ({
  kind,
  label: kind,
  installed: true,
  detection: "detected",
  runnable: "ready",
  authentication: "ready"
});

const providersOf = (disabled: ProviderSettings["kind"][] = []): Array<Pick<ProviderSettings, "kind" | "enabled">> => [
  { kind: "gemini-cli", enabled: !disabled.includes("gemini-cli") },
  { kind: "claude-code", enabled: !disabled.includes("claude-code") },
  { kind: "codex-cli", enabled: !disabled.includes("codex-cli") },
  { kind: "grok-cli", enabled: !disabled.includes("grok-cli") }
];

test("observedTopBarPlanUsageProviders keeps ready and checking-with-snapshot plan-usage providers", () => {
  const now = new Date().toISOString();
  const agents: AgentHealth[] = [
    readyAgent("claude-code"),
    readyAgent("codex-cli"),
    { kind: "gemini-cli", label: "Antigravity", installed: true, checking: true },
    readyAgent("grok-cli")
  ];
  const snapshots: PlanUsageSnapshot[] = [
    { provider: "claude-code", hasPlanLimits: false, windows: [], facts: [], observedAt: now, checkedAt: now },
    { provider: "gemini-cli", hasPlanLimits: true, windows: [{ id: "g", label: "Weekly", usedPercent: 18, tone: "normal" }], facts: [], observedAt: now, checkedAt: now }
  ];

  // Ready providers stay observed even when currently reporting hasPlanLimits: false so sign-in changes re-read.
  assert.deepEqual(observedTopBarPlanUsageProviders(agents, providersOf(), snapshots), ["gemini-cli", "claude-code", "codex-cli", "grok-cli"]);
  assert.deepEqual(observedTopBarPlanUsageProviders(agents, providersOf(["codex-cli", "grok-cli"]), snapshots), ["gemini-cli", "claude-code"]);
});

test("accountPlanUsage covers named Codex buckets, secondary Antigravity groups, and omits invented blocked percentages", () => {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const snapshots: PlanUsageSnapshot[] = [
    {
      provider: "codex-cli",
      hasPlanLimits: true,
      groups: [{ name: "Spark", models: ["gpt-spark"] }],
      windows: [{ id: "spark-week", group: "Spark", label: "Weekly limit", usedPercent: 64, tone: "normal" }],
      facts: [],
      observedAt: iso,
      checkedAt: iso
    },
    {
      provider: "gemini-cli",
      hasPlanLimits: true,
      groups: [
        { name: "Gemini Models", models: ["gemini-3.5"] },
        { name: "Claude Models", models: ["claude-sonnet"] }
      ],
      windows: [
        { id: "g-week", group: "Gemini Models", label: "Weekly", usedPercent: 5, tone: "normal" },
        { id: "c-week", group: "Claude Models", label: "Weekly", usedPercent: 98, tone: "warning" }
      ],
      facts: [],
      observedAt: iso,
      checkedAt: iso
    }
  ];

  const codex = accountPlanUsage("codex-cli", snapshots, now);
  assert.equal(codex.state, "read");
  assert.equal(codex.headline?.id, "spark-week");
  assert.equal(codex.group, undefined);

  const gemini = accountPlanUsage("gemini-cli", snapshots, now);
  assert.equal(gemini.state, "read");
  assert.equal(gemini.headline?.id, "c-week");
  assert.equal(gemini.tone, "warning");
  assert.equal(gemini.group, undefined);

  const blockedReset: PlanUsageSnapshot = {
    provider: "codex-cli",
    hasPlanLimits: true,
    ordinaryUsageAllowed: false,
    windows: [{ id: "w", label: "Weekly limit", usedPercent: 100, resetsAt: new Date(now - 60_000).toISOString(), tone: "reached" }],
    facts: [],
    observedAt: iso,
    checkedAt: iso
  };
  const blocked = accountPlanUsage("codex-cli", [blockedReset], now);
  assert.equal(blocked.state, "read");
  assert.deepEqual(topBarPlanUsageSummary(blocked), { ringValue: undefined, percentText: undefined, tone: "danger" });
});

test("TopBarPlanUsage keeps observing no-limits providers, opens detail popover, and closes on Tab during refresh", async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  document.hasFocus = () => false;

  const now = new Date().toISOString();
  const apiKeyView: PlanUsageView = {
    local: [{ provider: "claude-code", hasPlanLimits: false, windows: [], facts: [], observedAt: now, checkedAt: now }],
    machines: {}
  };
  const subscriptionView: PlanUsageView = {
    local: [
      {
        provider: "claude-code",
        hasPlanLimits: true,
        windows: [{ id: "week", label: "Weekly", usedPercent: 39, tone: "normal" }],
        facts: [],
        observedAt: now,
        checkedAt: now
      },
      {
        provider: "codex-cli",
        hasPlanLimits: true,
        windows: [{ id: "week", label: "Weekly", usedPercent: 51, tone: "normal" }],
        facts: [],
        observedAt: now,
        checkedAt: now
      }
    ],
    machines: {}
  };

  let push: ((next: PlanUsageView) => void) | undefined;
  let releaseRefresh: (() => void) | undefined;
  (window as unknown as { consensus: unknown }).consensus = {
    getPlanUsage: async () => apiKeyView,
    onPlanUsageChanged: (listener: (next: PlanUsageView) => void) => {
      push = listener;
      return () => undefined;
    },
    refreshPlanUsage: async (_request: PlanUsageRefreshRequest): Promise<PlanUsageRefreshResult> =>
      new Promise((resolve) => {
        releaseRefresh = () => resolve({ view: subscriptionView });
      })
  };

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);

  try {
    await act(async () => {
      root.render(<TopBarPlanUsage agents={[readyAgent("claude-code"), readyAgent("codex-cli")]} providers={providersOf()} />);
    });
    await waitFor(() => host.querySelector('[data-testid="topbar-plan-usage-codex-cli"]') !== null);
    assert.equal(host.querySelector('[data-testid="topbar-plan-usage-claude-code"]'), null);

    // Live snapshot with plan limits brings the button back onto the TopBar.
    await act(async () => {
      push?.(subscriptionView);
    });
    const claudeBtn = host.querySelector<HTMLButtonElement>('[data-testid="topbar-plan-usage-claude-code"]');
    assert.ok(claudeBtn);
    assert.ok(claudeBtn.querySelector('[data-provider-kind="claude-code"]'));
    assert.ok(claudeBtn.querySelector('[data-slot="progress-ring"]'));

    // Opening while a refresh is in flight disables Refresh; Tab must still close the popover.
    await act(async () => {
      claudeBtn.click();
    });
    const menu = document.body.querySelector<HTMLElement>('[data-testid="topbar-plan-usage-claude-code-menu"]');
    assert.ok(menu && menu.querySelector('[data-testid="chat-plan-usage-detail"]'));
    await act(async () => {
      (document.activeElement as HTMLElement | null)?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    assert.equal(document.body.querySelector('[data-testid="topbar-plan-usage-claude-code-menu"]'), null);
    releaseRefresh?.();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
