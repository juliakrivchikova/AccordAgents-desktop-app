import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { TerminalSummary } from "../../../shared/terminal";
import { useTerminalPanelResize } from "./terminal-panel-resize";
import {
  pruneTerminalScopeState,
  removeTerminalFromScopes,
  resolveActiveTerminalId,
  terminalsForWorkspace
} from "./terminal-scope";

function term(terminalId: string, workspaceRoot: string | null): TerminalSummary {
  const cwd = workspaceRoot ?? "/Users/me";
  const title = cwd.split("/").pop() || cwd;
  return { terminalId, cwd, workspaceRoot, title };
}

test("terminalsForWorkspace filters tabs strictly by project folder (including no-project chats and trailing slashes)", () => {
  const all = [
    term("p1", "/work/billing-api"),
    term("a1", "/work/ai-consensus"),
    term("a2", "/work/ai-consensus/"),
    term("h1", null)
  ];
  assert.deepEqual(terminalsForWorkspace(all, "/work/billing-api").map((t) => t.terminalId), ["p1"]);
  assert.deepEqual(terminalsForWorkspace(all, "/work/ai-consensus").map((t) => t.terminalId), ["a1", "a2"]);
  assert.deepEqual(terminalsForWorkspace(all, null).map((t) => t.terminalId), ["h1"]);
  assert.deepEqual(terminalsForWorkspace(all, "/work/other"), []);
});

test("resolveActiveTerminalId keeps remembered tab in scope and falls back to newest tab in that scope", () => {
  const scoped = [term("a1", "/work/ai-consensus"), term("a2", "/work/ai-consensus")];
  assert.equal(resolveActiveTerminalId(scoped, "a1"), "a1");
  assert.equal(resolveActiveTerminalId(scoped, "p1"), "a2");
  assert.equal(resolveActiveTerminalId([], "a1"), undefined);
});

test("closing tabs only updates the closed tab's project and leaves other projects running and open", () => {
  const all = [
    term("p1", "/work/billing-api"),
    term("a1", "/work/ai-consensus"),
    term("a2", "/work/ai-consensus")
  ];
  const openByScope = { "/work/billing-api": true, "/work/ai-consensus": true };
  const activeByScope = { "/work/billing-api": "p1", "/work/ai-consensus": "a2" };

  // Closing one of two tabs in ai-consensus selects its neighbor a1; billing-api stays intact.
  const step1 = removeTerminalFromScopes(all, "a2", openByScope, activeByScope);
  assert.deepEqual(step1.terminals.map((t) => t.terminalId), ["p1", "a1"]);
  assert.deepEqual(step1.openByScope, { "/work/billing-api": true, "/work/ai-consensus": true });
  assert.deepEqual(step1.activeByScope, { "/work/billing-api": "p1", "/work/ai-consensus": "a1" });

  // Closing the last tab in ai-consensus hides only ai-consensus; billing-api remains open with p1.
  const step2 = removeTerminalFromScopes(step1.terminals, "a1", step1.openByScope, step1.activeByScope);
  assert.deepEqual(step2.terminals.map((t) => t.terminalId), ["p1"]);
  assert.deepEqual(step2.openByScope, { "/work/billing-api": true });
  assert.deepEqual(step2.activeByScope, { "/work/billing-api": "p1" });
});

test("a background shell exiting in another project does not affect the current project's panel", () => {
  const all = [term("p1", "/work/billing-api"), term("a1", "/work/ai-consensus")];
  const next = removeTerminalFromScopes(
    all,
    "p1",
    { "/work/billing-api": true, "/work/ai-consensus": true },
    { "/work/billing-api": "p1", "/work/ai-consensus": "a1" }
  );
  assert.deepEqual(next.terminals.map((t) => t.terminalId), ["a1"]);
  assert.deepEqual(next.openByScope, { "/work/ai-consensus": true });
  assert.deepEqual(next.activeByScope, { "/work/ai-consensus": "a1" });
});

test("pruneTerminalScopeState drops dead scopes and stale active ids after reload while keeping surviving scopes", () => {
  const surviving = [term("p2", "/work/billing-api"), term("h1", null)];
  const pruned = pruneTerminalScopeState(
    surviving,
    { "/work/billing-api": true, "/work/gone": true, "": false },
    { "/work/billing-api": "p-old", "/work/gone": "g1", "": "h1" }
  );
  assert.deepEqual(pruned.openByScope, { "/work/billing-api": true });
  assert.deepEqual(pruned.activeByScope, { "/work/billing-api": "p2", "": "h1" });
});

test("E3: TerminalPanel removes window resize listeners on pointercancel and on unmount mid-drag", async () => {
  let heightSet = 0;
  const activeCounts = new Map<string, number>();
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);
  window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === "pointermove" || type === "pointerup" || type === "pointercancel") {
      activeCounts.set(type, (activeCounts.get(type) ?? 0) + 1);
    }
    return origAdd(type, listener, options);
  }) as typeof window.addEventListener;
  window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    if (type === "pointermove" || type === "pointerup" || type === "pointercancel") {
      activeCounts.set(type, Math.max(0, (activeCounts.get(type) ?? 0) - 1));
    }
    return origRemove(type, listener, options);
  }) as typeof window.removeEventListener;

  const Harness = (): JSX.Element => {
    const panelRef = React.useRef<HTMLElement>(null);
    const { resizing, startResize } = useTerminalPanelResize(panelRef, () => { heightSet += 1; });
    return React.createElement(
      "section",
      { ref: panelRef, "data-resizing": resizing ? "true" : undefined },
      React.createElement("div", { className: "terminal-panel-resizer", onPointerDown: startResize })
    );
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(Harness)); });
    const resizer = host.querySelector<HTMLDivElement>(".terminal-panel-resizer")!;
    assert.ok(resizer);

    // 1. pointercancel removes pointermove/pointerup/pointercancel and does not commit height.
    await act(async () => {
      resizer.dispatchEvent(new window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    assert.equal(activeCounts.get("pointermove"), 1);
    await act(async () => {
      window.dispatchEvent(new window.Event("pointercancel"));
    });
    assert.equal(activeCounts.get("pointermove"), 0);
    assert.equal(activeCounts.get("pointerup"), 0);
    assert.equal(heightSet, 0);

    // 2. Unmounting mid-drag removes all window resize listeners cleanly.
    await act(async () => {
      resizer.dispatchEvent(new window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    assert.equal(activeCounts.get("pointermove"), 1);
    await act(async () => { root.unmount(); });
    assert.equal(activeCounts.get("pointermove"), 0);
    assert.equal(activeCounts.get("pointerup"), 0);
    assert.equal(activeCounts.get("pointercancel"), 0);
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
    host.remove();
  }
});
