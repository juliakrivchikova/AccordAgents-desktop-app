// The window about the agents a restart cut (the User, 2026-12-27): it lists
// them, an answer goes to the app once, and only a ticked box is remembered.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { AgentsAfterRestart, CutMember } from "../../../shared/cutMembers";
import { CutMembersDialog } from "./cut-members-dialog";

const CUT: CutMember[] = [
  { conversationId: "chat-1", participantId: "main-id", kind: "claude-code", chatTitle: "Fix the sidebar" },
  { conversationId: "chat-1", participantId: "helper-id", kind: "codex-cli", name: "Check the logs", chatTitle: "Fix the sidebar" }
];

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); };
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const shown = (): boolean => all("[data-testid=cut-members-dialog]").length > 0;
const press = async (label: string): Promise<void> => {
  await act(async () => { all("[data-testid=cut-members-dialog] button").find((button) => button.textContent === label)!.click(); });
  await settle();
};

const withDialog = async (cut: CutMember[], run: (page: { answers: boolean[]; remembered: AgentsAfterRestart[]; changed: () => Promise<void> }) => Promise<void>): Promise<void> => {
  const page = window as unknown as { consensus?: unknown };
  const previous = page.consensus;
  const answers: boolean[] = [];
  const remembered: AgentsAfterRestart[] = [];
  let listener = (): void => undefined;
  page.consensus = {
    cutMembers: async () => cut,
    answerCutMembers: async (restart: boolean) => { answers.push(restart); return []; },
    onCutMembersChanged: (next: () => void) => { listener = next; return () => undefined; }
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<CutMembersDialog onRemember={async (choice) => { remembered.push(choice); }} />); });
    await settle();
    await run({ answers, remembered, changed: async () => { await act(async () => listener()); await settle(); } });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    page.consensus = previous;
  }
};

test("lists who was cut, restarts them, and remembers nothing unless asked to", async () => {
  await withDialog(CUT, async ({ answers, remembered }) => {
    assert.deepEqual(all("[data-testid=cut-member]").map((row) => row.textContent), ["Fix the sidebar", "Check the logsFix the sidebar"]);
    await press("Restart");
    assert.equal(shown(), false);
    assert.deepEqual([answers, remembered], [[true], []]);
  });
});

test("a ticked box remembers the button pressed; Esc leaves them stopped this time only", async () => {
  await withDialog(CUT, async ({ answers, remembered, changed }) => {
    const tick = async (): Promise<void> => { await act(async () => { all("[data-testid=cut-members-remember]")[0]!.click(); }); };
    await tick();
    await press("Don’t restart");
    assert.deepEqual([answers, remembered], [[false], ["never"]]);

    await changed();
    assert.equal(shown(), true, "asked again when the app says others were cut");
    await tick();
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await settle();
    assert.equal(shown(), false);
    assert.deepEqual([answers, remembered], [[false, false], ["never"]]);
  });
});

test("nobody was cut: no window", async () => {
  await withDialog([], async () => { assert.equal(shown(), false); });
});
