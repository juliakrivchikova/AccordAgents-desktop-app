import assert from "node:assert/strict";
import test from "node:test";
import type { TerminalSummary } from "../../../shared/terminal";
import {
  pruneTerminalScopeState,
  removeTerminalFromScopes,
  resolveActiveTerminalId,
  terminalsForWorkspace
} from "./terminal-scope";

function term(terminalId: string, workspaceRoot: string | null): TerminalSummary {
  const cwd = workspaceRoot ?? "/Users/oleg";
  const title = cwd.split("/").pop() || cwd;
  return { terminalId, cwd, workspaceRoot, title };
}

test("terminalsForWorkspace filters tabs strictly by project folder (including no-project chats and trailing slashes)", () => {
  const all = [
    term("p1", "/work/probe"),
    term("a1", "/work/ai-consensus"),
    term("a2", "/work/ai-consensus/"),
    term("h1", null)
  ];
  assert.deepEqual(terminalsForWorkspace(all, "/work/probe").map((t) => t.terminalId), ["p1"]);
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
    term("p1", "/work/probe"),
    term("a1", "/work/ai-consensus"),
    term("a2", "/work/ai-consensus")
  ];
  const openByScope = { "/work/probe": true, "/work/ai-consensus": true };
  const activeByScope = { "/work/probe": "p1", "/work/ai-consensus": "a2" };

  // Closing one of two tabs in ai-consensus selects its neighbor a1; probe stays intact.
  const step1 = removeTerminalFromScopes(all, "a2", openByScope, activeByScope);
  assert.deepEqual(step1.terminals.map((t) => t.terminalId), ["p1", "a1"]);
  assert.deepEqual(step1.openByScope, { "/work/probe": true, "/work/ai-consensus": true });
  assert.deepEqual(step1.activeByScope, { "/work/probe": "p1", "/work/ai-consensus": "a1" });

  // Closing the last tab in ai-consensus hides only ai-consensus; probe remains open with p1.
  const step2 = removeTerminalFromScopes(step1.terminals, "a1", step1.openByScope, step1.activeByScope);
  assert.deepEqual(step2.terminals.map((t) => t.terminalId), ["p1"]);
  assert.deepEqual(step2.openByScope, { "/work/probe": true });
  assert.deepEqual(step2.activeByScope, { "/work/probe": "p1" });
});

test("a background shell exiting in another project does not affect the current project's panel", () => {
  const all = [term("p1", "/work/probe"), term("a1", "/work/ai-consensus")];
  const next = removeTerminalFromScopes(
    all,
    "p1",
    { "/work/probe": true, "/work/ai-consensus": true },
    { "/work/probe": "p1", "/work/ai-consensus": "a1" }
  );
  assert.deepEqual(next.terminals.map((t) => t.terminalId), ["a1"]);
  assert.deepEqual(next.openByScope, { "/work/ai-consensus": true });
  assert.deepEqual(next.activeByScope, { "/work/ai-consensus": "a1" });
});

test("pruneTerminalScopeState drops dead scopes and stale active ids after reload while keeping surviving scopes", () => {
  const surviving = [term("p2", "/work/probe"), term("h1", null)];
  const pruned = pruneTerminalScopeState(
    surviving,
    { "/work/probe": true, "/work/gone": true, "": false },
    { "/work/probe": "p-old", "/work/gone": "g1", "": "h1" }
  );
  assert.deepEqual(pruned.openByScope, { "/work/probe": true });
  assert.deepEqual(pruned.activeByScope, { "/work/probe": "p2", "": "h1" });
});
