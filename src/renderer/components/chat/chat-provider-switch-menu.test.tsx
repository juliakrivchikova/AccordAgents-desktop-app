import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatProviderSwitchCheck, ProviderModelCatalog, ProviderSwitchTarget, SwitchChatParticipantProviderRequest } from "../../../shared/types";
import { ChatMemberComposerControls } from "./chat-model-access-picker";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { DREW } from "./chat-sessions-fixtures.test";
import { byTestIdInDom, clickInDom, CODEX_CATALOG, mountDom, openDropdownInDom } from "./chat-sessions-panels.test-helpers";
import type { ProviderSwitchMenu } from "./chat-provider-switch-menu";

const CLAUDE_CATALOG: ProviderModelCatalog = {
  kind: "claude-code", authoritative: true, fetchedAt: "2026-12-18T00:00:00.000Z",
  models: [{ id: "opus", label: "Opus", recommended: true, source: "cli" }, { id: "claude-sonnet-4-5", label: "Sonnet 4.5", source: "cli" }]
};

const OPTIONS: ProviderSwitchMenu["options"] = [
  { kind: "codex-cli", label: "Codex" },
  { kind: "claude-code", label: "Claude Code" }
];

function switcher(check: (targets: ProviderSwitchTarget[]) => ChatProviderSwitchCheck) {
  const asked: ProviderSwitchTarget[][] = [];
  const switched: Array<{ target: ProviderSwitchTarget; generation: number; inserts?: SwitchChatParticipantProviderRequest["inserts"] }> = [];
  const menu: ProviderSwitchMenu = {
    options: OPTIONS,
    check: async (targets) => { asked.push(targets); return check(targets); },
    onSwitch: (target, generation, inserts) => { switched.push({ target, generation, ...(inserts ? { inserts } : {}) }); }
  };
  return { menu, asked, switched };
}

const catalogs = { listProviderModels: async (kind: string) => (kind === "claude-code" ? CLAUDE_CATALOG : CODEX_CATALOG) };
const all = (testId: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
const settle = () => domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const offered = (row: HTMLElement): boolean => !row.hasAttribute("data-disabled");

/** The member's composer controls in the jsdom document with its model menu open: the kit dropdown renders in a portal. */
async function openModelMenu(menu: ProviderSwitchMenu) {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listMachines: async () => ({ machines: [] }), ...catalogs };
  const view = await mountDom(<TooltipProvider><ChatMemberComposerControls value={{ ...DREW, kind: "codex-cli", model: "gpt-5.5" }} onChange={() => undefined}
    providerSwitch={menu} /></TooltipProvider>);
  await openDropdownInDom(byTestIdInDom("chat-model-model")!);
  return { done: async () => { await view.done(); host.consensus = previous; } };
}

async function lookAtClaudeCode(): Promise<void> {
  await clickInDom(all("chat-model-provider")[1]!);
  await settle();
}

test("the model menu offers the other providers; their models are offered only when the whole session fits, or say why not", async () => {
  const { menu, asked, switched } = switcher((targets) => ({
    generation: 4,
    verdicts: targets.map((target) => ({
      target,
      verdict: target.model === "opus"
        ? { available: true, neededTokens: 120_000, limitTokens: 367_000 }
        : { available: false, reason: "too-large" as const, neededTokens: 210_000, limitTokens: 167_000 }
    }))
  }));
  const view = await openModelMenu(menu);
  try {
    const providers = all("chat-model-provider");
    assert.deepEqual(providers.map((row) => row.textContent), ["Codex", "Claude Code"]);
    assert.equal(providers[0]!.getAttribute("aria-checked"), "true", "its own provider first, as it is now");
    assert.equal(asked.length, 0, "nothing is read before another provider is looked at");

    await lookAtClaudeCode();
    assert.ok(byTestIdInDom("chat-model-model-menu"), "looking at another provider keeps the menu open");
    assert.equal(all("chat-model-provider")[1]!.getAttribute("aria-checked"), "true");
    assert.deepEqual(asked, [[{ kind: "claude-code", model: "opus" }, { kind: "claude-code", model: "claude-sonnet-4-5" }]]);
    const models = all("chat-provider-switch-model");
    assert.deepEqual(models.map(offered), [true, false]);
    assert.match(models[1]!.textContent ?? "", /Needs up to ~210k tokens; 167k fit before it compacts/);
    assert.equal(all("chat-model-option").length, 0, "its own models give way to the provider looked at");

    await clickInDom(models[1]!);
    assert.deepEqual(switched, [], "a model the session does not fit is not taken");
    await clickInDom(models[0]!);
    assert.deepEqual(switched, [{ target: { kind: "claude-code", model: "opus" }, generation: 4 }], "with the state the offer was made for");
    assert.equal(byTestIdInDom("chat-model-model-menu"), null, "the menu closes");
  } finally {
    await view.done();
  }
});

test("looking back at its own provider gives its own models back, the menu staying open", async () => {
  const { menu } = switcher((targets) => ({ generation: 1, verdicts: targets.map((target) => ({ target, verdict: { available: true, neededTokens: 1_000 } })) }));
  const view = await openModelMenu(menu);
  try {
    await lookAtClaudeCode();
    await clickInDom(all("chat-model-provider")[0]!);
    assert.ok(byTestIdInDom("chat-model-model-menu"));
    assert.equal(all("chat-provider-switch-model").length, 0);
    assert.ok(all("chat-model-option").length > 0, "its own models, with their effort submenus, are back");
  } finally {
    await view.done();
  }
});

test("a session that cannot move says so once, and none of the other provider's models is offered", async () => {
  const { menu } = switcher(() => ({ generation: 0, source: { code: "compaction-encrypted" }, verdicts: [] }));
  const view = await openModelMenu(menu);
  try {
    await lookAtClaudeCode();
    assert.match(byTestIdInDom("chat-model-model-menu")!.textContent ?? "", /The session was compacted by Codex: its earlier part cannot be read/);
    assert.ok(all("chat-provider-switch-model").every((row) => !offered(row)));
  } finally {
    await view.done();
  }
});

test("with one provider ready, the menu has no provider section", async () => {
  const { menu } = switcher(() => ({ generation: 0, verdicts: [] }));
  const view = await openModelMenu({ ...menu, options: OPTIONS.slice(0, 1) });
  try {
    assert.equal(all("chat-model-provider").length, 0);
    assert.doesNotMatch(byTestIdInDom("chat-model-model-menu")!.textContent ?? "", /Provider/);
  } finally {
    await view.done();
  }
});

test("before its first reply on the new provider, the old provider's models say the session from before the move goes on, and switch without asking", async () => {
  const { menu, switched } = switcher((targets) => ({
    generation: 5,
    inserts: { counts: { "queued-message": 1 }, approximate: [], fingerprint: "fp-2" },
    verdicts: targets.map((target) => ({ target, verdict: { available: true, neededTokens: 120_000 }, restore: true }))
  }));
  const view = await openModelMenu(menu);
  try {
    await lookAtClaudeCode();
    const models = all("chat-provider-switch-model");
    assert.match(models[0]!.textContent ?? "", /Continues its Claude Code session from before the move/);
    await clickInDom(models[0]!);
    assert.deepEqual(switched, [{ target: { kind: "claude-code", model: "opus" }, generation: 5 }], "nothing to choose: nothing is rewritten");
    assert.equal(byTestIdInDom("chat-provider-switch-dialog"), null);
  } finally {
    await view.done();
  }
});

test("a session with parts only its CLI reads asks what happens to them before it moves, and moves with that choice", async () => {
  const { menu, switched } = switcher((targets) => ({
    generation: 7,
    inserts: { counts: { "web-search": 4, "agent-message": 1 }, approximate: ["agent-message", "web-search"], fingerprint: "fp-1" },
    verdicts: targets.map((target) => ({
      target,
      verdict: { available: true, neededTokens: 52_000, limitTokens: 367_000 },
      byInserts: {
        text: { available: true, neededTokens: 112_000, limitTokens: 367_000, movedBytes: 208_000 },
        drop: { available: true, neededTokens: 110_000, limitTokens: 367_000, movedBytes: 200_000 }
      }
    }))
  }));
  const view = await openModelMenu({ ...menu, memberTitle: "Check the server logs" });
  try {
    await lookAtClaudeCode();
    await clickInDom(all("chat-provider-switch-model")[0]!);
    await settle();
    assert.deepEqual(switched, [], "nothing moves before the choice");
    assert.equal(byTestIdInDom("chat-model-model-menu"), null, "the menu has closed under the dialog");
    const dialog = byTestIdInDom("chat-provider-switch-dialog")!;
    assert.match(dialog.textContent ?? "", /Switch “Check the server logs” to Claude Code\?/);
    assert.match(dialog.textContent ?? "", /4 web searches · 1 subagent message/);
    assert.match(dialog.textContent ?? "", /\) · ~52k tokens/, "as much as the chat's line will say moved, not the bound the menu checks");
    assert.match(dialog.textContent ?? "", /Move them as text/);
    assert.match(dialog.textContent ?? "", /Not word for word: searches without their results, the subagent message without its encrypted part\./);
    assert.doesNotMatch(dialog.textContent ?? "", /@/, "no handle anywhere");
    const radio = (mode: string) => byTestIdInDom(`chat-provider-switch-inserts-${mode}`)!.querySelector("input")!;
    assert.equal(radio("text").checked, true, "as text is the choice made beforehand");
    await domAct(async () => { radio("drop").click(); });
    assert.match(dialog.textContent ?? "", /· ~50k tokens/, "left out, less moves");
    await domAct(async () => { byTestIdInDom("chat-provider-switch-confirm")!.click(); });
    assert.deepEqual(switched, [{ target: { kind: "claude-code", model: "opus" }, generation: 7, inserts: { mode: "drop", fingerprint: "fp-1" } }]);
    assert.equal(byTestIdInDom("chat-provider-switch-dialog"), null, "the dialog closes");
  } finally {
    await view.done();
  }
});
