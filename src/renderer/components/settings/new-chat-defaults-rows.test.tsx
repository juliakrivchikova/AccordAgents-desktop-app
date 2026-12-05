import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  AgentHealth, ChatProviderKind, NewChatDefaults, NewChatDefaultsUpdate, ProviderModelCatalog, ProviderSettings,
  SubagentDefaultUpdate, SubagentProviderEntry
} from "../../../shared/types";
import { applyNewChatDefaultsUpdate, newChatDefaultsForProvider } from "../../../shared/newChatDefaults";
import { applySubagentDefaultUpdate } from "../../../shared/subagentProviders";
import { resetMemberModelCatalogs } from "../chat/chat-member-model-name";
import { ACCORD_FROM_ANY_SESSION_DESCRIPTION, COMPACT_WITHOUT_ASKING_DESCRIPTION, NewChatDefaultsRows, SCHEDULE_WITHOUT_ASKING_DESCRIPTION } from "./new-chat-defaults-rows";
import { SUBAGENT_DEFAULTS_DESCRIPTION, SubagentDefaultsRows } from "./subagent-defaults-rows";

assert.ok(
  (globalThis as unknown as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  "this test needs a DOM installed before its imports — run it via `npm run test:renderer-components`"
);

// Radix Select measures its list in an animation frame.
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= (callback: () => void) => setTimeout(callback, 0);
(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame ??= (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle);

const PROVIDERS: ProviderSettings[] = [
  { kind: "codex-cli", label: "Codex CLI", enabled: true },
  { kind: "claude-code", label: "Claude Code", enabled: true },
  { kind: "gemini-cli", label: "Antigravity", enabled: true }
];
const AGENTS: AgentHealth[] = PROVIDERS.map((provider) => ({
  kind: provider.kind as ChatProviderKind, label: provider.label, installed: true, detection: "detected", runnable: "ready", authentication: "ready"
}));
const CATALOGS: Record<string, ProviderModelCatalog> = {
  "claude-code": {
    kind: "claude-code", authoritative: true, fetchedAt: "2026-11-22T00:00:00.000Z",
    models: [
      { id: "opus", label: "Opus 5.5", recommended: true, source: "cli",
        supportedReasoningEfforts: [{ id: "low", label: "Low" }, { id: "high", label: "High" }, { id: "max", label: "Max" }] },
      { id: "haiku", label: "Haiku 5.5", source: "cli", supportedReasoningEfforts: [{ id: "low", label: "Low" }] }
    ]
  },
  "codex-cli": {
    kind: "codex-cli", authoritative: true, fetchedAt: "2026-11-22T00:00:00.000Z",
    models: [{ id: "gpt-5.5", label: "GPT-5.5 (gpt-5.5)", recommended: true, source: "cli",
      supportedReasoningEfforts: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] }],
    startDefaults: { access: "auto-review", reasoningEffort: "low" }
  },
  "gemini-cli": {
    kind: "gemini-cli", authoritative: true, fetchedAt: "2026-11-22T00:00:00.000Z",
    models: [{ id: "gemini-3.5-pro", label: "Gemini 3.5 Pro", recommended: true, source: "cli" }]
  }
};

function find(testId: string, root: ParentNode = document): HTMLElement {
  const element = root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  assert.ok(element, `${testId} is on screen`);
  return element;
}

function rowOf(kind: ChatProviderKind): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-testid="subagent-default-row"][data-provider-kind="${kind}"]`);
  assert.ok(row, `row for ${kind} is on screen`);
  return row;
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

async function choose(trigger: HTMLElement, label: string): Promise<void> {
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle();
  const option = Array.from(document.querySelectorAll<HTMLElement>("[role=option]")).find((item) => item.textContent?.trim() === label);
  assert.ok(option, `"${label}" is offered (${Array.from(document.querySelectorAll("[role=option]")).map((item) => item.textContent?.trim()).join(", ")})`);
  await act(async () => { option.focus(); option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle();
}

async function optionsOf(trigger: HTMLElement): Promise<string[]> {
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle();
  const labels = Array.from(document.querySelectorAll<HTMLElement>("[role=option]")).map((item) => item.textContent?.trim() ?? "");
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
  return labels;
}

async function mount(initial: {
  kind?: ChatProviderKind;
  defaults?: NewChatDefaults;
  subagentDefaults?: SubagentProviderEntry[];
  machines?: Array<{ id: string; name: string }>;
  status?: Array<{ machineId: string; name: string; lastHello?: { providers: never[]; cliModesSupported?: boolean } }>;
  agents?: AgentHealth[];
}) {
  resetMemberModelCatalogs();
  const updates: NewChatDefaultsUpdate[] = [];
  const subagentUpdates: SubagentDefaultUpdate[] = [];
  const providerChanges: ChatProviderKind[] = [];
  let kind = initial.kind;
  let defaults: NewChatDefaults = initial.defaults ?? { compactWithoutAsking: true };
  let subagentDefaults: SubagentProviderEntry[] = initial.subagentDefaults ?? [];
  (globalThis as unknown as { window: { consensus: unknown } }).window.consensus = {
    listProviderModels: async (provider: string) => CATALOGS[provider],
    listMachines: async () => ({ machines: initial.machines ?? [], status: initial.status ?? [] })
  };
  document.body.replaceChildren();
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  const render = (): void => {
    root.render(
      <TooltipProvider>
        <NewChatDefaultsRows
          providers={PROVIDERS}
          agents={initial.agents ?? AGENTS}
          assistantProviderKind={kind}
          newChatDefaults={defaults}
          setAssistantProviderKind={async (next) => { providerChanges.push(next); kind = next; defaults = newChatDefaultsForProvider(defaults); render(); }}
          setNewChatDefaults={async (update) => { updates.push(update); defaults = applyNewChatDefaultsUpdate(defaults, update); render(); }}
        />
        <SubagentDefaultsRows
          providers={PROVIDERS}
          agents={initial.agents ?? AGENTS}
          subagentDefaults={subagentDefaults}
          homeMachineId={defaults.homeMachineId}
          setSubagentDefault={async (update) => { subagentUpdates.push(update); subagentDefaults = applySubagentDefaultUpdate(subagentDefaults, update); render(); }}
        />
      </TooltipProvider>
    );
  };
  await act(async () => { render(); });
  await settle();
  return {
    updates,
    subagentUpdates,
    providerChanges,
    text: () => host.textContent ?? "",
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); }
  };
}

test("New chats owns default provider, runs on and toggles while Agents owns model, effort and permission mode per CLI", async () => {
  const view = await mount({ kind: "claude-code" });
  const text = view.text();
  for (const words of ["Provider", "The CLI a new chat runs on.", "Runs on", "Compact without asking", COMPACT_WITHOUT_ASKING_DESCRIPTION,
    "Manage scheduled tasks without asking", SCHEDULE_WITHOUT_ASKING_DESCRIPTION, "Any agent can start an Accord", ACCORD_FROM_ANY_SESSION_DESCRIPTION]) {
    assert.ok(text.includes(words), `shows "${words}"`);
  }
  assert.doesNotMatch(text, /main session|Default view|@main/i);
  assert.ok(SUBAGENT_DEFAULTS_DESCRIPTION.includes("permission mode"));
  assert.equal(find("assistant-provider-select").textContent?.trim(), "Claude Code");
  assert.equal(find("new-chat-runs-on-select").textContent?.trim(), "This computer");
  assert.equal((find("new-chat-compact-toggle") as HTMLInputElement).checked, true);
  assert.equal((find("new-chat-schedule-toggle") as HTMLInputElement).checked, false);
  assert.equal((find("new-chat-accord-toggle") as HTMLInputElement).checked, false);

  const claudeRow = rowOf("claude-code");
  assert.equal(find("subagent-default-model", claudeRow).textContent?.trim(), "Opus 5.5");
  assert.equal(find("subagent-default-effort", claudeRow).textContent?.trim(), "Default");
  assert.equal(find("subagent-default-mode", claudeRow).textContent?.trim(), "Default (Manual)");
  assert.deepEqual(await optionsOf(find("subagent-default-mode", claudeRow)), ["Default (Manual)", "Manual", "Accept edits", "Plan", "Auto", "Bypass permissions"]);
  assert.deepEqual(await optionsOf(find("subagent-default-model", claudeRow)), ["Opus 5.5", "Haiku 5.5"]);

  const agyRow = rowOf("gemini-cli");
  assert.equal(find("subagent-default-model", agyRow).textContent?.trim(), "Gemini 3.5 Pro");
  assert.equal(agyRow.querySelector("[data-testid=subagent-default-effort]"), null, "Antigravity has no effort select");
  assert.equal(find("subagent-default-mode", agyRow).textContent?.trim(), "CLI default");
  assert.deepEqual(await optionsOf(find("subagent-default-mode", agyRow)), ["CLI default", "Default", "Accept-edits mode", "Auto mode", "Plan mode", "Skip permissions"]);
  await view.unmount();
});

test("each CLI keeps its own model, effort and mode independently when the default provider changes", async () => {
  const view = await mount({ kind: "claude-code", machines: [{ id: "m-1", name: "Studio" }] });
  const claudeRow = rowOf("claude-code");
  const agyRow = rowOf("gemini-cli");

  await choose(find("subagent-default-effort", claudeRow), "Max");
  await choose(find("subagent-default-mode", claudeRow), "Plan");
  await choose(find("subagent-default-model", claudeRow), "Haiku 5.5");
  await choose(find("subagent-default-mode", agyRow), "Auto mode");
  await choose(find("new-chat-runs-on-select"), "Studio");
  await act(async () => { find("new-chat-compact-toggle").click(); });
  await act(async () => { find("new-chat-schedule-toggle").click(); });
  assert.equal((find("new-chat-save-environment-toggle") as HTMLInputElement).checked, false, "off unless turned on");
  await act(async () => { find("new-chat-save-environment-toggle").click(); });
  await act(async () => { find("new-chat-accord-toggle").click(); });
  await settle();

  assert.deepEqual(view.subagentUpdates, [
    { kind: "claude-code", reasoningEffort: "max" },
    { kind: "claude-code", access: "plan" },
    { kind: "claude-code", model: "haiku", reasoningEffort: null },
    { kind: "gemini-cli", access: "auto" }
  ]);
  assert.deepEqual(view.updates, [
    { homeMachineId: "m-1" },
    { compactWithoutAsking: false },
    { scheduleWithoutAsking: true },
    { saveEnvironmentWithoutAsking: true },
    { accordFromAnySession: true }
  ]);

  // Switching the default provider preserves per-CLI defaults for Claude and Antigravity.
  await choose(find("assistant-provider-select"), "Codex");
  assert.deepEqual(view.providerChanges, ["codex-cli"]);
  assert.equal(find("subagent-default-mode", rowOf("claude-code")).textContent?.trim(), "Plan");
  assert.equal(find("subagent-default-mode", rowOf("gemini-cli")).textContent?.trim(), "Auto mode");
  assert.equal(find("new-chat-runs-on-select").textContent?.trim(), "Studio");

  // Clearing a saved mode returns to following the CLI's native default (access: null).
  await choose(find("subagent-default-mode", rowOf("claude-code")), "Default (Manual)");
  assert.deepEqual(view.subagentUpdates.at(-1), { kind: "claude-code", access: null });
  assert.equal(find("subagent-default-mode", rowOf("claude-code")).textContent?.trim(), "Default (Manual)");
  await view.unmount();
});

test("Codex's Full Access is asked about first, in Codex's own words; only Yes sets it", async () => {
  const view = await mount({ kind: "claude-code" });
  const codexRow = rowOf("codex-cli");
  await choose(find("subagent-default-mode", codexRow), "Full Access");
  const dialog = find("new-chat-full-access-confirm");
  assert.match(dialog.textContent ?? "", /Enable full access\?/);
  await act(async () => { find("new-chat-full-access-cancel").click(); });
  await settle();
  assert.deepEqual(view.subagentUpdates, [], "Cancel sets nothing");
  assert.equal(find("subagent-default-mode", codexRow).textContent?.trim(), "Default (Approve for me)");

  await choose(find("subagent-default-mode", codexRow), "Full Access");
  await act(async () => { find("new-chat-full-access-yes").click(); });
  await settle();
  assert.deepEqual(view.subagentUpdates, [{ kind: "codex-cli", access: "full-access" }]);
  assert.equal(find("subagent-default-mode", codexRow).textContent?.trim(), "Full Access");
  await view.unmount();
});

test("a machine no longer set up reads as this computer; outdated machine disables Codex Full Access", async () => {
  const missing = await mount({ kind: "claude-code", defaults: { homeMachineId: "m-gone", compactWithoutAsking: true } });
  assert.equal(find("new-chat-runs-on-select").textContent?.trim(), "This computer");
  assert.equal((find("new-chat-runs-on-select") as HTMLButtonElement).disabled, true);
  await missing.unmount();

  const outdated = await mount({
    kind: "codex-cli",
    defaults: { homeMachineId: "m-1", compactWithoutAsking: true },
    subagentDefaults: [{ kind: "codex-cli", model: "gpt-4-old" }],
    machines: [{ id: "m-1", name: "Studio" }],
    status: [{ machineId: "m-1", name: "Studio", lastHello: { providers: [] } }]
  });
  const codexRow = rowOf("codex-cli");
  assert.equal(find("subagent-default-model", codexRow).textContent?.trim(), "gpt-4-old");
  assert.deepEqual(await optionsOf(find("subagent-default-model", codexRow)), ["GPT-5.5", "gpt-4-old"]);
  const trigger = find("subagent-default-mode", codexRow);
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await settle();
  const fullAccessOption = Array.from(document.querySelectorAll<HTMLElement>("[role=option]")).find((item) => item.textContent?.trim() === "Full Access");
  assert.equal(fullAccessOption?.getAttribute("aria-disabled"), "true");
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
  await outdated.unmount();

  const local = await mount({ kind: "codex-cli" });
  assert.equal(find("subagent-default-effort", rowOf("codex-cli")).textContent?.trim(), "Default (Low)");
  await local.unmount();

  const none = await mount({ agents: AGENTS.map((agent) => ({ ...agent, authentication: "required" as const })) });
  assert.ok(find("new-chat-compact-toggle"));
  assert.match(find("assistant-provider-select").textContent ?? "", /Choose provider/);
  assert.deepEqual(await optionsOf(find("assistant-provider-select")), ["Codex (not ready)", "Claude Code (not ready)", "Antigravity (not ready)"]);
  await none.unmount();
});
