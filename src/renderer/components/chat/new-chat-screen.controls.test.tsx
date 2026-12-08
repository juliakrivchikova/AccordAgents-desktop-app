import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, create } from "react-test-renderer";
import type { AgentHealth, AppSettings, ProviderModelCatalog } from "../../../shared/types";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import type { ChatParticipantRuntimeOverride } from "./chat-participant-drafts";
import { NewChatScreen } from "./new-chat-screen";
import { NewChatModelChip } from "./new-chat-model-chip";
import { SETTINGS, LEGACY_CLASSIC, CATALOGS, installModelBridge, settle, control, rowsOf, rowLabel, trackedHarness, modeRows, checkedMode, openModes, savedMember, hasClass, baseProps, readyAgents, readyAgent, installWindowBridge, click, textOf } from "./new-chat-screen.test-helpers";

test("a new chat that opens in the sessions view has no members picker: the composer shows the provider glyph and the model, the effort and the mode as controls of their own", async () => {
  installModelBridge();
  const settings = { ...SETTINGS, assistantProviderKind: "codex-cli" as const, chatParticipantConfigs: [savedMember()] };
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), {
    settings,
    selectedParticipantRuntimeOverrides: { "__new-chat-main-session__": { reasoningEffort: "high" } }
  })} />);
  await settle();
  assert.equal(renderer.root.findAll(hasClass("new-chat-participant-trigger")).length, 0, "no members picker");
  assert.doesNotMatch(textOf(renderer.root), /members?/i, "no member wording");
  assert.doesNotMatch(textOf(renderer.root), /@drew/, "no saved member, handle or avatar");
  const usage = rowsOf(renderer.root, "chat-plan-usage")[0];
  assert.ok(usage, "plan usage is available before sending the first message");
  await click(usage);
  assert.match(textOf(rowsOf(renderer.root, "chat-plan-usage-detail")[0]), /Codex/);
  await click(usage);
  const chip = control(renderer.root, "model");
  assert.equal(textOf(chip), "GPT-5.5", "the CLI's default model by name");
  assert.equal(textOf(control(renderer.root, "effort")), "High", "the effort, a control of its own");
  assert.equal(textOf(control(renderer.root, "mode")), "Ask for approval", "Codex's permission preset by its own name");
  assert.equal(textOf(control(renderer.root, "plan")), "Plan mode", "Codex's Plan mode beside it");
  const mark = chip.find(hasClass("chat-provider-icon"));
  assert.equal(mark.props["data-provider-kind"], "codex-cli", "Settings → General's provider");
  assert.ok(mark.props.className.split(" ").includes("is-bare"), "a bare glyph, no tile");
  renderer.unmount();
});

test("the chip's picker chooses this chat's provider, model and effort, with access in the CLI's own terms and nothing about members", async () => {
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
  const renderer = create(<Harness />);
  await settle();
  await click(control(renderer.root, "model"));
  await settle();
  assert.deepEqual(rowsOf(renderer.root, "chat-model-provider").map(textOf), ["Antigravity", "Claude Code", "Codex"], "every ready CLI, in the model's menu");
  assert.doesNotMatch(textOf(renderer.root.findByProps({ "data-testid": "new-chat-controls" })), /Request other members|Manage members|Auto-watch|Main session/);

  await click(rowsOf(renderer.root, "chat-model-provider").find((row) => textOf(row) === "Claude Code")!);
  await settle();
  assert.deepEqual(seen.provider, { kind: "claude-code" }, "this chat's provider, not the setting");
  assert.equal(settings.assistantProviderKind, "codex-cli", "Settings → General keeps its own");
  assert.equal(rowsOf(renderer.root, "chat-model-option").length, 0, "a choice closes its menu");
  await click(control(renderer.root, "model"));
  assert.deepEqual(rowsOf(renderer.root, "chat-model-option").map(textOf), ["Opus 5.5Default", "Haiku 5.5"], "its default first");
  await click(rowsOf(renderer.root, "chat-model-option").find((row) => textOf(row) === "Haiku 5.5")!);
  await click(control(renderer.root, "effort"));
  await click(rowsOf(renderer.root, "chat-effort-option").find((row) => textOf(row) === "Low")!);
  await click(control(renderer.root, "mode"));
  assert.deepEqual(rowsOf(renderer.root, "chat-access-option").map(rowLabel), ["Manual", "Accept edits", "Plan", "Auto", "Bypass permissions"], "Claude Code's own permission modes");
  await click(rowsOf(renderer.root, "chat-access-option").find((row) => rowLabel(row) === "Accept edits")!);
  await settle();
  const main = seen.overrides["__new-chat-main-session__"] as ChatParticipantRuntimeOverride;
  assert.equal(main.model, "haiku");
  assert.equal(main.reasoningEffort, "low");
  assert.equal(main.agentMode, "default");
  assert.equal(main.permissions?.workspaceWrite, true);
  assert.equal(textOf(control(renderer.root, "model")), "Haiku 5.5");
  assert.equal(textOf(control(renderer.root, "effort")), "Low");
  assert.equal(textOf(control(renderer.root, "mode")), "Accept edits");
  assert.equal(control(renderer.root, "model").find(hasClass("chat-provider-icon")).props["data-provider-kind"], "claude-code");
  renderer.unmount();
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
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), { settings })} />);
  await settle();
  assert.equal(textOf(control(renderer.root, "model")), "GPT-5.5 mini");
  assert.equal(textOf(control(renderer.root, "effort")), "Low");
  assert.equal(textOf(control(renderer.root, "mode")), "Approve for me", "Codex's own name for the mode");
  assert.equal(textOf(control(renderer.root, "runs-on")), "Studio", "the machine Settings names");
  await click(rowsOf(renderer.root, "chat-plan-usage")[0]);
  assert.match(textOf(rowsOf(renderer.root, "chat-plan-usage-detail")[0]), /Studio account/);
  renderer.unmount();

  // The chip chose Claude Code for this chat: its own model and mode; where
  // it runs stays as Settings says.
  const claude = create(<NewChatScreen {...baseProps(readyAgents(), { settings, mainSessionProvider: { kind: "claude-code" } })} />);
  await settle();
  assert.equal(textOf(control(claude.root, "model")), "Opus 5.5");
  assert.equal(textOf(control(claude.root, "mode")), "Auto", "Claude Code's built-in mode (its terminal's default since 2.1.283)");
  assert.equal(textOf(control(claude.root, "runs-on")), "Studio");
  claude.unmount();
});

test("a classic view stored for new chats from before no longer brings back the members picker: New chat has its controls", async () => {
  installModelBridge();
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), { settings: { ...LEGACY_CLASSIC, chatParticipantConfigs: [savedMember()] } })} />);
  await settle();
  assert.doesNotMatch(textOf(renderer.root), /1 member/);
  assert.equal(renderer.root.findAll(hasClass("new-chat-participant-trigger")).length, 0);
  assert.equal(renderer.root.findAllByProps({ "data-testid": "new-chat-controls-model" }).length, 1);
  renderer.unmount();
});

test("a new chat's main session starts in the mode her own CLI config starts it in, as the screen shows it, and is made in what was shown", async () => {
  resetMemberModelCatalogs();
  const withConfig: Record<string, ProviderModelCatalog> = {
    ...CATALOGS,
    "codex-cli": { ...CATALOGS["codex-cli"]!, startDefaults: { access: "auto-review", model: "gpt-5.5", modelLabel: "GPT-5.5", reasoningEffort: "low" } }
  };
  installWindowBridge({ listProviderModels: async (kind: string) => withConfig[kind], listMachines: async () => ({ machines: [] }) });
  (globalThis as any).document = { addEventListener: () => undefined, removeEventListener: () => undefined, querySelector: () => null };
  const shown: Array<{ key: string; access?: string } | undefined> = [];
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), {
    settings: { ...SETTINGS, assistantProviderKind: "codex-cli" },
    onMainSessionStartAccessChange: (value: { key: string; access?: string } | undefined) => { shown.push(value); }
  })} />);
  await settle();
  await settle();
  await openModes(renderer.root);
  assert.equal(checkedMode(renderer.root), "Approve for me", "her config's Approve for me, not Ask for approval");
  assert.equal(textOf(control(renderer.root, "effort")), "Low", "the effort her config sets");
  assert.equal(shown.at(-1)?.access, "auto-review", "the mode shown is what the chat is made in");
  act(() => renderer.unmount());
});

test("a new chat's main session in the sessions view starts in its CLI's own default mode, and another provider's settings never carry over", async () => {
  installModelBridge();
  let settings: AppSettings = { ...SETTINGS, assistantProviderKind: "claude-code" };
  const { state, Harness } = trackedHarness(() => settings);
  let renderer = create(<Harness />);
  await settle();
  await openModes(renderer.root);
  assert.equal(checkedMode(renderer.root), "Auto", "Claude Code's built-in Auto (its terminal's default since 2.1.283)");
  assert.match(textOf(modeRows(renderer.root)[0]!), /Always ask before making changes/, "in the Claude desktop app's words");

  await click(modeRows(renderer.root).find((row) => rowLabel(row) === "Accept edits")!);
  await click(control(renderer.root, "model"));
  await click(rowsOf(renderer.root, "chat-model-option").find((row) => textOf(row) === "Haiku 5.5")!);
  await settle();
  assert.equal(state.overrides["__new-chat-main-session__"]?.model, "haiku");
  assert.equal(state.madeFor, "claude-code\u0000", "made for Claude Code");

  // Codex chosen on the chip: what was set for Claude Code is dropped,
  // its access included, and Codex starts in its own default mode.
  await click(control(renderer.root, "model"));
  await click(rowsOf(renderer.root, "chat-model-provider").find((row) => textOf(row) === "Codex")!);
  await settle();
  assert.equal(state.overrides["__new-chat-main-session__"], undefined, "no Claude model (or mode) reaches Codex");
  await openModes(renderer.root);
  assert.equal(checkedMode(renderer.root), "Ask for approval", "Codex's own default preset (workspace write, asking to go further)");
  assert.equal(textOf(control(renderer.root, "model")), "GPT-5.5", "Codex's own default model");
  await click(modeRows(renderer.root).find((row) => rowLabel(row) === "Full Access")!);
  // Codex's own question first; only Yes switches.
  assert.equal(state.overrides["__new-chat-main-session__"]?.agentMode, undefined, "not before the question is answered");
  await click(renderer.root.find((node) => typeof node.type === "string" && node.props["data-testid"] === "chat-full-access-confirm-yes"));
  await click(control(renderer.root, "plan"));
  await settle();
  assert.equal(state.overrides["__new-chat-main-session__"]?.agentMode, "full-access", "Codex's Full Access");
  assert.equal(state.overrides["__new-chat-main-session__"]?.permissions?.codexPlanMode, true, "with Plan mode on");
  await click(control(renderer.root, "effort"));
  await click(rowsOf(renderer.root, "chat-effort-option").find((row) => textOf(row) === "Low")!);

  // She opens another chat (or Settings) and comes back: New chat shows what
  // she chose, not Settings' start (the User, 2026-12-02).
  act(() => renderer.unmount());
  renderer = create(<Harness />);
  await settle();
  const chip = renderer.root.findByType(NewChatModelChip).props;
  assert.equal(chip.provider.kind, "codex-cli", "the chip's provider");
  assert.deepEqual([chip.draft.reasoningEffort, chip.draft.agentMode, chip.draft.permissions?.codexPlanMode], ["low", "full-access", true],
    "its effort, mode and Plan mode");
  act(() => renderer.unmount());

  // A visit made while Settings named another CLI: settings made for the old
  // one (kept from before this rule, say) are not used.
  state.provider = undefined;
  state.overrides = { "__new-chat-main-session__": { model: "haiku" } };
  state.madeFor = "claude-code\u0000";
  settings = { ...SETTINGS, assistantProviderKind: "codex-cli" };
  renderer = create(<Harness />);
  await settle();
  assert.equal(textOf(control(renderer.root, "model")), "GPT-5.5", "the Claude model is never shown or sent for Codex");
  assert.equal(state.overrides["__new-chat-main-session__"], undefined);
  act(() => renderer.unmount());
});

test("a provider chosen on the chip that stops being ready is said on the screen, never taken over silently", async () => {
  installModelBridge();
  const renderer = create(<NewChatScreen {...baseProps([readyAgent("codex-cli"), { ...readyAgent("claude-code"), authentication: "required" }], {
    settings: { ...SETTINGS, assistantProviderKind: "codex-cli" },
    mainSessionProvider: { kind: "claude-code" }
  })} />);
  await settle();
  assert.match(textOf(renderer.root.findByProps({ "data-testid": "new-chat-assistant-note" })), /chosen on the model chip is not ready now: this chat would start on Codex/);
  renderer.unmount();
});
