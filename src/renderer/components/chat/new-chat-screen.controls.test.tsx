import assert from "node:assert/strict";
import test from "node:test";
import { act, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentHealth, AppSettings, ProviderModelCatalog } from "../../../shared/types";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import type { ChatParticipantRuntimeOverride } from "./chat-participant-drafts";
import { NewChatScreen } from "./new-chat-screen";
import { SETTINGS, LEGACY_CLASSIC, CATALOGS, installModelBridge, trackedHarness, savedMember, baseProps, readyAgents, readyAgent, installWindowBridge } from "./new-chat-screen.test-helpers";

assert.equal((globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM, true, "run with --import ./scripts/renderer-jsdom-setup.mjs");

const pause = async (): Promise<void> => {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 10)); });
};

async function mount(element: ReactElement): Promise<{ host: HTMLElement; done: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<TooltipProvider>{element}</TooltipProvider>);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });
  await pause();
  return { host, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

const byTestId = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.querySelector<T>(`[data-testid="${id}"]`);
const allByTestId = (id: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const control = (part: string): HTMLButtonElement => byTestId<HTMLButtonElement>(`new-chat-controls-${part}`)!;
const rowLabel = (row: HTMLElement): string => row.querySelector(".composer-menu-item-label")?.textContent ?? row.textContent ?? "";

async function clickEl(element: HTMLElement): Promise<void> {
  await act(async () => { element.click(); });
  await pause();
}

async function openDropdown(trigger: HTMLElement): Promise<void> {
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await pause();
}

async function openSubmenu(subTrigger: HTMLElement): Promise<void> {
  await act(async () => { subTrigger.focus(); subTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  await pause();
}

test("a new chat that opens in the sessions view has no members picker: unified model+effort chip and mode controls", async () => {
  installModelBridge();
  const settings = { ...SETTINGS, assistantProviderKind: "codex-cli" as const, chatParticipantConfigs: [savedMember()] };
  const view = await mount(<NewChatScreen {...baseProps(readyAgents(), {
    settings,
    selectedParticipantRuntimeOverrides: { "__new-chat-main-session__": { reasoningEffort: "high" } }
  })} />);
  try {
    assert.equal(view.host.querySelectorAll(".new-chat-participant-trigger").length, 0, "no members picker");
    assert.doesNotMatch(view.host.textContent ?? "", /members?/i, "no member wording");
    assert.doesNotMatch(view.host.textContent ?? "", /@drew/, "no saved member, handle or avatar");
    const usage = byTestId("chat-plan-usage");
    assert.ok(usage, "plan usage is available before sending the first message");
    await clickEl(usage!);
    assert.match(byTestId("chat-plan-usage-detail")?.textContent ?? "", /Codex/);
    await clickEl(usage!);
    const chip = control("model");
    assert.equal(chip.textContent, "GPT-5.5High", "the CLI's default model and chosen effort in one chip");
    assert.equal(byTestId("new-chat-controls-effort"), null, "no separate effort chip");
    assert.equal(control("mode").textContent, "Ask for approval", "Codex's permission preset by its own name");
    assert.equal(control("plan").textContent, "Plan mode", "Codex's Plan mode beside it");
    const mark = chip.querySelector<HTMLElement>(".chat-provider-icon")!;
    assert.equal(mark.dataset.providerKind, "codex-cli", "Settings → General's provider");
    assert.ok(mark.classList.contains("is-bare"), "a bare glyph, no tile");
  } finally {
    await view.done();
  }
});

test("with no CLI signed in New chat opens on an added provider that has its key; without the key it shows the setup", async () => {
  installModelBridge();
  const host = { id: "zai-host", label: "Z.ai GLM", cli: "claude-code" as const, vendor: "zai" as const, baseUrl: "https://api.z.ai/api/anthropic", updatedAt: "2026-12-21T00:00:00.000Z" };
  const agents = readyAgents().map((agent) => ({ ...agent, authentication: "required" as const }));
  for (const hasApiKey of [true, false]) {
    const view = await mount(<NewChatScreen {...baseProps(agents, { settings: { ...SETTINGS, cliProviderHosts: [{ ...host, hasApiKey }] } })} />);
    try {
      assert.equal(byTestId("cli-readiness-panel") === null, hasApiKey);
      assert.equal(view.host.querySelector("textarea")?.closest("[hidden]") === null, hasApiKey, "the message field is on screen");
      assert.equal(byTestId("new-chat-assistant-note"), null, "nothing saved: nothing replaced");
      if (hasApiKey) assert.match(control("model").textContent ?? "", /GLM/);
    } finally {
      await view.done();
    }
  }
});

test("the chip's nested picker chooses this chat's provider, model and effort, with access in the CLI's own terms and nothing about members", async () => {
  installModelBridge();
  const settings = { ...SETTINGS, assistantProviderKind: "codex-cli" as const };
  const seen: { provider?: unknown; overrides: Record<string, unknown> } = { overrides: {} };
  function Harness(): JSX.Element {
    const [provider, setProvider] = useState<{ kind: AgentHealth["kind"]; hostId?: string } | undefined>();
    const [overrides, setOverrides] = useState<Record<string, ChatParticipantRuntimeOverride>>({});
    seen.provider = provider;
    seen.overrides = overrides;
    return <NewChatScreen {...baseProps(readyAgents(), {
      settings,
      mainSessionProvider: provider,
      onMainSessionProviderChange: setProvider,
      selectedParticipantRuntimeOverrides: overrides,
      onSelectedParticipantRuntimeOverridesChange: setOverrides
    })} />;
  }
  const view = await mount(<Harness />);
  try {
    await openDropdown(control("model"));
    assert.deepEqual(allByTestId("chat-model-provider").map((row) => row.textContent), ["Antigravity", "Claude Code", "Codex"], "every ready CLI, in the vertical Provider section");
    assert.doesNotMatch(byTestId("new-chat-controls-model-menu")?.textContent ?? "", /Request other members|Manage members|Auto-watch|Main session/);

    await clickEl(allByTestId("chat-model-provider").find((row) => row.textContent === "Claude Code")!);
    assert.deepEqual(seen.provider, { kind: "claude-code" }, "this chat's provider, not the setting");
    assert.equal(settings.assistantProviderKind, "codex-cli", "Settings → General keeps its own");
    assert.equal(allByTestId("chat-model-option").length, 0, "a choice closes its menu");

    await openDropdown(control("model"));
    assert.deepEqual(allByTestId("chat-model-option").map((row) => row.textContent), ["Opus 5.5Default", "Haiku 5.5"], "its default first");
    const haikuRow = allByTestId("chat-model-option").find((row) => row.dataset.value === "haiku")!;
    await openSubmenu(haikuRow);
    await clickEl(allByTestId("chat-effort-option").find((row) => row.dataset.value === "low")!);

    await clickEl(control("mode"));
    assert.deepEqual(allByTestId("chat-access-option").map(rowLabel), ["Manual", "Accept edits", "Plan", "Auto", "Bypass permissions"], "Claude Code's own permission modes");
    await clickEl(allByTestId("chat-access-option").find((row) => rowLabel(row) === "Accept edits")!);

    const main = seen.overrides["__new-chat-main-session__"] as ChatParticipantRuntimeOverride;
    assert.equal(main.model, "haiku");
    assert.equal(main.reasoningEffort, "low");
    assert.equal(main.agentMode, "default");
    assert.equal(main.permissions?.workspaceWrite, true);
    assert.equal(control("model").textContent, "Haiku 5.5Low");
    assert.equal(control("mode").textContent, "Accept edits");
    assert.equal(control("model").querySelector<HTMLElement>(".chat-provider-icon")?.dataset.providerKind, "claude-code");
  } finally {
    await view.done();
  }
});

test("New chat's controls start from Settings → General → New chats; another provider on the chip starts from its own", async () => {
  installModelBridge();
  installWindowBridge({
    listProviderModels: async (kind: string) => CATALOGS[kind],
    listMachines: async () => ({ machines: [{ id: "m-1", name: "Studio" }], status: [] }),
    getPlanUsage: async () => ({
      local: [{ provider: "codex-cli", hasPlanLimits: false }],
      machines: { "m-1": { snapshots: [{ provider: "codex-cli", plan: "Studio account", hasPlanLimits: true, windows: [], facts: [], observedAt: new Date().toISOString() }] } }
    })
  });
  const settings: AppSettings = { ...SETTINGS, assistantProviderKind: "codex-cli",
    newChatDefaults: { kind: "codex-cli", model: "gpt-5.5-mini", reasoningEffort: "low", access: "auto-review", homeMachineId: "m-1", compactWithoutAsking: true } };
  const view = await mount(<NewChatScreen {...baseProps(readyAgents(), { settings })} />);
  try {
    assert.equal(control("model").textContent, "GPT-5.5 miniLow");
    assert.equal(control("mode").textContent, "Approve for me", "Codex's own name for the mode");
    assert.equal(control("runs-on").textContent, "Studio", "the machine Settings names");
    await clickEl(byTestId("chat-plan-usage")!);
    assert.match(byTestId("chat-plan-usage-detail")?.textContent ?? "", /Studio account/);
  } finally {
    await view.done();
  }

  // The chip chose Claude Code for this chat: its own model and mode; where
  // it runs stays as Settings says.
  const claude = await mount(<NewChatScreen {...baseProps(readyAgents(), { settings, mainSessionProvider: { kind: "claude-code" } })} />);
  try {
    assert.equal(control("model").textContent, "Opus 5.5");
    assert.equal(control("mode").textContent, "Manual", "Claude Code's built-in mode");
    assert.equal(control("runs-on").textContent, "Studio");
  } finally {
    await claude.done();
  }
});

test("a classic view stored for new chats from before no longer brings back the members picker: New chat has its controls", async () => {
  installModelBridge();
  const view = await mount(<NewChatScreen {...baseProps(readyAgents(), { settings: { ...LEGACY_CLASSIC, chatParticipantConfigs: [savedMember()] } })} />);
  try {
    assert.doesNotMatch(view.host.textContent ?? "", /1 member/);
    assert.equal(view.host.querySelectorAll(".new-chat-participant-trigger").length, 0);
    assert.equal(allByTestId("new-chat-controls-model").length, 1);
  } finally {
    await view.done();
  }
});

test("a new chat's main session starts in the mode her own CLI config starts it in, as the screen shows it, and is made in what was shown", async () => {
  resetMemberModelCatalogs();
  const withConfig: Record<string, ProviderModelCatalog> = {
    ...CATALOGS,
    "codex-cli": { ...CATALOGS["codex-cli"]!, startDefaults: { access: "auto-review", model: "gpt-5.5", modelLabel: "GPT-5.5", reasoningEffort: "low" } }
  };
  installWindowBridge({ listProviderModels: async (kind: string) => withConfig[kind], listMachines: async () => ({ machines: [] }) });
  const shown: Array<{ key: string; access?: string } | undefined> = [];
  const view = await mount(<NewChatScreen {...baseProps(readyAgents(), {
    settings: { ...SETTINGS, assistantProviderKind: "codex-cli" },
    onMainSessionStartAccessChange: (value: { key: string; access?: string } | undefined) => { shown.push(value); }
  })} />);
  try {
    await clickEl(control("mode"));
    const checked = allByTestId("chat-access-option").find((row) => row.getAttribute("aria-checked") === "true")!;
    assert.equal(rowLabel(checked), "Approve for me", "her config's Approve for me, not Ask for approval");
    assert.equal(control("model").textContent, "GPT-5.5Low", "the model and effort her config sets");
    assert.equal(shown.at(-1)?.access, "auto-review", "the mode shown is what the chat is made in");
  } finally {
    await view.done();
  }
});

test("an added provider runs on this computer only: chosen after a machine it returns the chat here, and no machine can be chosen for it", async () => {
  installModelBridge();
  installWindowBridge({
    listProviderModels: async (kind: string) => CATALOGS[kind],
    listMachines: async () => ({ machines: [{ id: "m-1", name: "Studio" }], status: [] })
  });
  const zai = { id: "zai-host", label: "Z.ai GLM", cli: "claude-code" as const, vendor: "zai" as const, baseUrl: "https://api.z.ai/api/anthropic", hasApiKey: true, updatedAt: "2026-12-22T00:00:00.000Z" };
  const { state, Harness } = trackedHarness(() => ({ ...SETTINGS, assistantProviderKind: "codex-cli", cliProviderHosts: [zai] }));
  const places = async (): Promise<HTMLElement[]> => {
    if (!byTestId("participant-run-on")) await clickEl(control("runs-on"));
    await openDropdown(byTestId("participant-run-on")!);
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  };
  const choosable = (rows: HTMLElement[]): number => rows.filter((row) => row.getAttribute("aria-disabled") !== "true").length;
  let view = await mount(<Harness />);
  try {
    const rows = await places();
    const local = control("runs-on").textContent;
    assert.deepEqual([rows.length, choosable(rows)], [3, 3], "Codex's own sign-in: here, a Cloud run and the machine");
    await clickEl(rows[2]!);
    assert.equal(control("runs-on").textContent, "Studio");

    await openDropdown(control("model"));
    await clickEl(allByTestId("chat-model-provider").find((row) => row.textContent === "Z.ai GLM")!);
    assert.equal(state.provider?.hostId, "zai-host");
    assert.equal(control("runs-on").textContent, local);
    assert.equal(choosable(await places()), 1, "only this computer");
  } finally {
    await view.done();
  }

  // An unsent New chat kept from before this rule.
  state.overrides = { "__new-chat-main-session__": { homeMachineId: "m-1" } };
  view = await mount(<Harness />);
  try {
    assert.notEqual(control("runs-on").textContent, "Studio");
  } finally {
    await view.done();
  }
});

test("a new chat's main session in the sessions view starts in its CLI's own default mode, and another provider's settings never carry over", async () => {
  installModelBridge();
  let settings: AppSettings = { ...SETTINGS, assistantProviderKind: "claude-code" };
  const { state, Harness } = trackedHarness(() => settings);
  let view = await mount(<Harness />);
  try {
    await clickEl(control("mode"));
    const checked = allByTestId("chat-access-option").find((row) => row.getAttribute("aria-checked") === "true")!;
    assert.equal(rowLabel(checked), "Manual", "Claude Code's Manual (its Default before 2.1.330)");
    assert.match(allByTestId("chat-access-option")[0]!.textContent ?? "", /Always ask before making changes/, "in the Claude desktop app's words");

    await clickEl(allByTestId("chat-access-option").find((row) => rowLabel(row) === "Accept edits")!);
    await openDropdown(control("model"));
    await clickEl(allByTestId("chat-model-option").find((row) => row.dataset.value === "haiku")!);
    assert.equal(state.overrides["__new-chat-main-session__"]?.model, "haiku");
    assert.equal(state.madeFor, "claude-code\u0000", "made for Claude Code");

    // Codex chosen on the chip: what was set for Claude Code is dropped,
    // its access included, and Codex starts in its own default mode.
    await openDropdown(control("model"));
    await clickEl(allByTestId("chat-model-provider").find((row) => row.textContent === "Codex")!);
    assert.equal(state.overrides["__new-chat-main-session__"], undefined, "no Claude model (or mode) reaches Codex");
    await clickEl(control("mode"));
    const codexChecked = allByTestId("chat-access-option").find((row) => row.getAttribute("aria-checked") === "true")!;
    assert.equal(rowLabel(codexChecked), "Ask for approval", "Codex's own default preset (workspace write, asking to go further)");
    assert.equal(control("model").textContent, "GPT-5.5", "Codex's own default model");
    await clickEl(allByTestId("chat-access-option").find((row) => rowLabel(row) === "Full Access")!);
    // Codex's own question first; only Yes switches.
    assert.equal(state.overrides["__new-chat-main-session__"]?.agentMode, undefined, "not before the question is answered");
    await clickEl(byTestId("chat-full-access-confirm-yes")!);
    await clickEl(control("plan"));
    assert.equal(state.overrides["__new-chat-main-session__"]?.agentMode, "full-access", "Codex's Full Access");
    assert.equal(state.overrides["__new-chat-main-session__"]?.permissions?.codexPlanMode, true, "with Plan mode on");
    await openDropdown(control("model"));
    const defaultCodexRow = allByTestId("chat-model-option").find((row) => row.dataset.value === "")!;
    await openSubmenu(defaultCodexRow);
    await clickEl(allByTestId("chat-effort-option").find((row) => row.dataset.value === "low")!);
  } finally {
    await view.done();
  }

  // She opens another chat (or Settings) and comes back: New chat shows what
  // she chose, not Settings' start (the User, 2026-12-02).
  view = await mount(<Harness />);
  try {
    assert.equal(control("model").textContent, "GPT-5.5Low");
    assert.equal(control("model").querySelector<HTMLElement>(".chat-provider-icon")?.dataset.providerKind, "codex-cli");
    assert.equal(control("mode").textContent, "Full Access", "restored mode shown on the chip");
    assert.equal(control("plan").getAttribute("aria-pressed"), "true", "restored Plan mode shown on the toggle");
    assert.deepEqual([state.overrides["__new-chat-main-session__"]?.reasoningEffort, state.overrides["__new-chat-main-session__"]?.agentMode, state.overrides["__new-chat-main-session__"]?.permissions?.codexPlanMode],
      ["low", "full-access", true], "its effort, mode and Plan mode");
  } finally {
    await view.done();
  }

  // A visit made while Settings named another CLI: settings made for the old
  // one (kept from before this rule, say) are not used.
  state.provider = undefined;
  state.overrides = { "__new-chat-main-session__": { model: "haiku" } };
  state.madeFor = "claude-code\u0000";
  settings = { ...SETTINGS, assistantProviderKind: "codex-cli" };
  view = await mount(<Harness />);
  try {
    assert.equal(control("model").textContent, "GPT-5.5", "the Claude model is never shown or sent for Codex");
    assert.equal(state.overrides["__new-chat-main-session__"], undefined);
  } finally {
    await view.done();
  }
});

test("a provider chosen on the chip that stops being ready is said on the screen, never taken over silently", async () => {
  installModelBridge();
  const view = await mount(<NewChatScreen {...baseProps([readyAgent("codex-cli"), { ...readyAgent("claude-code"), authentication: "required" }], {
    settings: { ...SETTINGS, assistantProviderKind: "codex-cli" },
    mainSessionProvider: { kind: "claude-code" }
  })} />);
  try {
    assert.match(byTestId("new-chat-assistant-note")?.textContent ?? "", /chosen on the model chip is not ready now: this chat would start on Codex/);
  } finally {
    await view.done();
  }
});
