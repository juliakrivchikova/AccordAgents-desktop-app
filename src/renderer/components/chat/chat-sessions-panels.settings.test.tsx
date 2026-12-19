import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatMemberComposerControls, type ChatModelAccessPatch } from "./chat-model-access-picker";
import { ChatModelDropdown } from "./chat-model-menu";
import { buildModelMenuEntries } from "./chat-model-groups";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import { applyChatAccessOptionById } from "../../../shared/chatAccessModes";
import { ParticipantRuntimeControls } from "./chat-participant-runtime-controls";
import type { ChatParticipant } from "../../../shared/types";
import { DREW, GERA, MAIN, TAYLOR } from "./chat-sessions-fixtures.test";
import { noop, textOf, byTestId, CODEX_CATALOG, openMenu, renderPicker, mountDom, byTestIdInDom, chooseInDom, openDropdownInDom, openSubmenuInDom, clickInDom } from "./chat-sessions-panels.test-helpers";

test("a member's settings in the sessions view: unified model+effort menu, CLI permission modes, Codex's Plan mode; never member rights, auto-watch or a name", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = {
    listProviderModels: async () => ({ kind: "codex-cli", authoritative: true, fetchedAt: "2026-11-21T00:00:00.000Z",
      models: [{ id: "gpt-5.5", label: "GPT-5.5", recommended: true, source: "cli", description: "Fast and affordable." }, { id: "gpt-5.5-mini", label: "GPT-5.5 mini", source: "cli" }] }),
    listMachines: async () => ({ machines: [] })
  };
  const patches: ChatModelAccessPatch[] = [];
  const view = await mountDom(
    <TooltipProvider>
      <ChatMemberComposerControls value={{ ...DREW, agentMode: "default", permissions: { ...defaultChatAgentPermissions(), workspaceWrite: false, cliApprovals: true } }}
        onChange={(patch) => patches.push(patch)} runsOn={{}} />
    </TooltipProvider>
  );
  try {
    const triggers = [...view.host.querySelectorAll<HTMLButtonElement>("button[aria-haspopup='menu']")].map((node) => node.dataset.testid);
    assert.deepEqual(triggers, ["chat-plan-usage", "chat-model-model", "chat-model-mode"], "usage, unified model+effort, and mode each open their own menu");
    assert.equal(byTestIdInDom("chat-model-effort"), null, "no separate effort chip");
    assert.equal(byTestIdInDom("chat-model-runs-on"), null, "where it runs only once a machine exists");
    assert.equal(byTestIdInDom("chat-model-mode")?.textContent, "Read Only", "the preset it is in, by Codex's name");
    assert.equal(byTestIdInDom("chat-model-model-menu"), null, "menus are closed");
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const modelMenu = byTestIdInDom("chat-model-model-menu")!;
    assert.doesNotMatch(modelMenu.textContent ?? "", /Request other members|Manage members|Auto-watch|Main session|Provider/, "no rights, no auto-watch, no name; its provider is fixed");
    assert.deepEqual(
      [...modelMenu.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].map((row) => row.textContent?.trim()),
      ["GPT-5.5DefaultFast and affordable.", "GPT-5.5 mini"],
      "the CLI's default first, with the vendor's words"
    );
    await domAct(async () => { modelMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await clickInDom(byTestIdInDom("chat-model-mode")!);
    const accessMenu = byTestIdInDom("chat-access-menu")!;
    assert.equal(accessMenu.querySelector(".composer-menu-label")?.textContent, "Permissions", "Codex's own title");
    const modes = [...accessMenu.querySelectorAll<HTMLButtonElement>("[data-testid='chat-access-option']")];
    assert.deepEqual(modes.map((row) => row.querySelector(".composer-menu-item-label")?.textContent),
      ["Ask for approval", "Approve for me", "Full Access", "Read Only"], "Codex's /permissions picker, and Read Only while it is its preset");
    assert.match(modes[2]!.textContent ?? "", /Exercise caution when using\./, "each with Codex's own description");
    assert.doesNotMatch(accessMenu.textContent ?? "", /Plan/, "Plan mode is not a permission");
    assert.equal(modes[3]!.getAttribute("aria-checked"), "true", "Read Only now");
    assert.deepEqual(patches, [], "opening a menu saves nothing");
    await clickInDom(modes[0]!);
    assert.equal(patches.at(-1)?.agentMode, "default");
    assert.equal(patches.at(-1)?.permissions?.workspaceWrite, true);
    assert.equal(patches.at(-1)?.permissions?.cliApprovals, true, "the CLI runs in its own mode, asking for the rest");
    assert.deepEqual(Object.keys(patches.at(-1)!).sort(), ["agentMode", "permissions"], "only what the choice changes");
    assert.equal(byTestIdInDom("chat-model-mode-menu"), null, "a choice closes its menu");
    const plan = byTestIdInDom<HTMLButtonElement>("chat-model-plan")!;
    assert.equal(plan.textContent, "Plan mode");
    assert.equal(plan.getAttribute("aria-pressed"), "false");
    await clickInDom(plan);
    assert.equal(patches.at(-1)?.permissions?.codexPlanMode, true, "Plan mode on top of its preset");
    assert.equal(patches.at(-1)?.permissions?.workspaceWrite, false, "the preset stays (Read Only)");
  } finally {
    await view.done();
    host.consensus = previous;
  }
});

test("Claude Code's permission modes by their names, Antigravity's with what it cannot do here; a member the main session made is held to its mode, the higher ones disabled with the reason", async () => {
  const claude = { ...GERA, kind: "claude-code" as const, agentMode: "default" as const, permissions: { ...defaultChatAgentPermissions(), cliApprovals: true as const } };
  const view = await renderPicker(claude, () => undefined);
  try {
    assert.equal(textOf(view.root.find(byTestId("chat-model-mode"))), "Manual", "Claude Code 2.1.330 calls its Default Manual");
    await openMenu(view.root, "chat-model-mode");
    const menu = view.root.find(byTestId("chat-access-menu"));
    assert.equal(textOf(menu.find((node) => node.props.className === "composer-menu-label")), "Permission mode");
    assert.deepEqual(menu.findAll(byTestId("chat-access-option")).map((row) => textOf(row.find((node) => node.props.className === "composer-menu-item-label"))),
      ["Manual", "Accept edits", "Plan", "Auto", "Bypass permissions"]);
    assert.match(textOf(menu), /Always ask before making changes/);
    assert.equal(view.root.findAll(byTestId("chat-model-plan")).length, 0, "Claude Code's Plan is one of its modes");
  } finally {
    view.done();
  }
  const main = { ...MAIN, kind: "claude-code" as const, ...applyChatAccessOptionById("claude-code", "manual", defaultChatAgentPermissions()) } as ChatParticipant;
  const delegated = { ...claude, id: "p-made", delegatedByParticipantId: MAIN.id };
  const held = await renderPicker(delegated, () => undefined, { mainSession: main });
  try {
    await openMenu(held.root, "chat-model-mode");
    const rows = held.root.findAll(byTestId("chat-access-option"));
    const state = rows.map((row) => [row.props["data-value"], row.props.disabled]);
    assert.deepEqual(state, [["manual", false], ["acceptEdits", true], ["plan", false], ["auto", true], ["bypassPermissions", true]], "never above the main session's Manual");
    assert.match(textOf(rows[3]!), /Not above the chat's mode \(Manual\)/, "the reason in its place, naming no main session");
  } finally {
    held.done();
  }
  const agy = await renderPicker({ ...TAYLOR, kind: "gemini-cli" as const, agentMode: "default" as const, permissions: { ...defaultChatAgentPermissions(), cliApprovals: true as const } }, () => undefined, {},
    { listProviderModels: async () => ({ kind: "gemini-cli", authoritative: true, fetchedAt: "2026-11-21T00:00:00.000Z", models: [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", recommended: true, source: "cli" }] }) });
  try {
    await openMenu(agy.root, "chat-model-mode");
    assert.equal(textOf(agy.root.find(byTestId("chat-access-menu")).find((node) => node.props.className === "composer-menu-label")), "Agent Mode");
    assert.match(textOf(agy.root.find(byTestId("chat-access-note"))), /Antigravity cannot ask for approval here/);
    assert.equal(agy.root.findAll(byTestId("chat-model-effort")).length, 0, "agy folds effort into its models");
  } finally {
    agy.done();
  }
});

test("a long model list: the newest of each family first, the rest under a cascading More models submenu", async () => {
  // Claude Code 2.1.330's initialize answer, in its order.
  const claude = ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5", "Fable 5.1", "Haiku 4.5", "Sonnet 5", "Opus 5", "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Sonnet 4.6"]
    .map((label, index) => ({ id: label.toLowerCase().replace(/ /g, "-"), label, source: "cli" as const, recommended: index === 0 }));
  const [recommended, ...rest] = claude;
  const catalog = { kind: "claude-code" as const, authoritative: true, fetchedAt: "t", models: claude };
  const groups = buildModelMenuEntries({ kind: "claude-code", catalog, model: undefined, defaultModel: recommended, defaultLabel: "Opus 5.5", models: rest, savedEffort: undefined, configEffort: undefined });
  assert.deepEqual(groups.latest.map((entry) => entry.label), ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"], "Opus is the default row");
  assert.deepEqual(groups.older.map((entry) => entry.label), ["Fable 5.1", "Haiku 4.5", "Sonnet 5", "Opus 5", "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Sonnet 4.6"]);
  const codexLong = [{ id: "c", label: "GPT-6-Luna", recommended: true }, { id: "a", label: "GPT-5.6-Terra" }, { id: "gpt-5.6-luna", label: "GPT-5.6-Luna (gpt-5.6-luna)" }, { id: "d", label: "GPT-5-Nano" }, { id: "e", label: "GPT-5-Mini" }, { id: "f", label: "GPT-5-Pro" }, { id: "g", label: "GPT-5-Turbo" }];
  const codexGroups = buildModelMenuEntries({ kind: "codex-cli", catalog: { kind: "codex-cli", authoritative: true, fetchedAt: "t", models: codexLong }, model: undefined, defaultModel: codexLong[0], defaultLabel: "GPT-6-Luna", models: codexLong.slice(1), savedEffort: undefined, configEffort: undefined });
  assert.deepEqual(codexGroups.older.map((entry) => entry.label), ["GPT-5.6-Luna"], "same family regardless of version or brackets");
  const codexShort = codexLong.slice(0, 3);
  assert.deepEqual(buildModelMenuEntries({ kind: "codex-cli", catalog: { kind: "codex-cli", authoritative: true, fetchedAt: "t", models: codexShort }, model: undefined, defaultModel: codexShort[0], defaultLabel: "GPT-6-Luna", models: codexShort.slice(1), savedEffort: undefined, configEffort: undefined }).older, [], "a short list is not split");
  const topView = await mountDom(
    <ChatModelDropdown value={{ kind: "claude-code" }} catalog={catalog} model={undefined} defaultModel={recommended}
      defaultLabel="Opus 5.5" models={rest} savedEffort={undefined} configEffort={undefined}
      title="Model: Opus 5.5" label="Opus 5.5" testId="chat-model-model" onSelect={noop} />
  );
  try {
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    assert.equal(byTestIdInDom("chat-model-more")?.textContent, "More models", "unhighlighted when active model is on top");
  } finally {
    await topView.done();
  }
  const view = await mountDom(
    <ChatModelDropdown
      value={{ kind: "claude-code" }}
      catalog={catalog}
      model="opus-4.8"
      defaultModel={recommended}
      defaultLabel="Opus 5.5"
      models={rest}
      savedEffort={undefined}
      configEffort={undefined}
      title="Model: Opus 4.8"
      label="Opus 4.8"
      testId="chat-model-model"
      onSelect={noop}
    />
  );
  try {
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const topRows = [...byTestIdInDom("chat-model-model-menu")!.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")];
    assert.equal(topRows.length, 4, "the default and the newest of each family on the top level");
    const more = byTestIdInDom("chat-model-more")!;
    assert.match(more.textContent ?? "", /More models.*Opus 4\.8/, "More models highlights the active older model");
    await openSubmenuInDom(more);
    const olderRows = [...byTestIdInDom("chat-model-more-submenu")!.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")];
    assert.equal(olderRows.length, 9, "all older models live inside the cascading submenu");
    assert.equal(olderRows.find((row) => row.dataset.value === "opus-4.8")?.getAttribute("aria-current"), "true");
  } finally {
    await view.done();
  }
});

test("the controls save only an explicit choice: an effort the model lacks reads as Default without a save, and Default really resets", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => CODEX_CATALOG, listMachines: async () => ({ machines: [] }) };
  const patches: ChatModelAccessPatch[] = [];
  const view = await mountDom(
    <TooltipProvider>
      <ChatMemberComposerControls
        value={{ ...DREW, model: "gpt-5.5-mini", reasoningEffort: "xhigh", agentMode: "default", permissions: { ...defaultChatAgentPermissions(), cliApprovals: true } }}
        onChange={(patch) => { patches.push(patch); }}
        runsOn={{}}
      />
    </TooltipProvider>
  );
  try {
    assert.equal(byTestIdInDom("chat-model-model")?.textContent, "GPT-5.5 mini", "xhigh, which mini lacks, is not shown on the chip");
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const miniRow = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].find((row) => row.dataset.value === "gpt-5.5-mini")!;
    await openSubmenuInDom(miniRow);
    const efforts = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-effort-option']")];
    assert.deepEqual(efforts.map((row) => row.textContent?.trim()), ["Default", "Low", "Medium"], "the chosen model's efforts");
    assert.equal(efforts[0]!.getAttribute("aria-checked"), "true");
    assert.deepEqual(patches, [], "nothing is saved by opening a menu");
    await clickInDom(efforts[0]!);
    assert.deepEqual(patches.at(-1), { reasoningEffort: "" }, "Default sends the explicit reset, not undefined (which kept the old effort)");
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const defaultRow = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].find((row) => row.dataset.value === "")!;
    await clickInDom(defaultRow);
    assert.deepEqual(patches.at(-1), { model: "" }, "the default model: the explicit reset; its own efforts have xhigh, so the effort stays");
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const miniAgain = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].find((row) => row.dataset.value === "gpt-5.5-mini")!;
    await clickInDom(miniAgain);
    assert.equal(patches.length, 2, "choosing the model it already has saves nothing");
  } finally {
    await view.done();
    host.consensus = previous;
  }
  const fromDefault: ChatModelAccessPatch[] = [];
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => CODEX_CATALOG, listMachines: async () => ({ machines: [] }) };
  const second = await mountDom(
    <TooltipProvider>
      <ChatMemberComposerControls
        value={{ ...DREW, reasoningEffort: "xhigh", permissions: { ...defaultChatAgentPermissions(), cliApprovals: true } }}
        onChange={(patch) => { fromDefault.push(patch); }}
        runsOn={{}}
      />
    </TooltipProvider>
  );
  try {
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const miniRow = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].find((row) => row.dataset.value === "gpt-5.5-mini")!;
    await clickInDom(miniRow);
    assert.deepEqual(fromDefault, [{ model: "gpt-5.5-mini", reasoningEffort: "" }], "a model without the saved effort clears it in the same save");
  } finally {
    await second.done();
    host.consensus = previous;
  }
});

test("access set in the classic controls is not passed off as one of the CLI's modes", async () => {
  const view = await renderPicker({ ...DREW, agentMode: "default", permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true } }, () => undefined);
  try {
    assert.equal(textOf(view.root.find(byTestId("chat-model-mode"))), "Custom");
    assert.equal(view.root.findAll(byTestId("chat-model-plan")).length, 0, "no Plan mode outside the CLI's own mode");
    await openMenu(view.root, "chat-model-mode");
    assert.equal(view.root.findAll(byTestId("chat-access-option")).filter((row) => row.props["aria-checked"]).length, 0, "no mode marked");
    assert.match(textOf(view.root.find(byTestId("chat-access-custom"))), /Custom access/);
  } finally {
    view.done();
  }
});

test("after a CLI mode was chosen in the picker, a classic toggle ends it: what is off is refused again, and the picker says Custom access", async () => {
  const accept = applyChatAccessOptionById("claude-code", "acceptEdits", { ...defaultChatAgentPermissions(), shell: { enabled: true, rules: [] }, webAccess: true });
  const member = { ...TAYLOR, kind: "claude-code", agentMode: accept.agentMode, permissions: accept.permissions } as ChatParticipant;
  const patches: Array<Partial<ChatParticipant>> = [];
  const controls = await mountDom(<TooltipProvider><ParticipantRuntimeControls participant={member} disabled={false} runLocationLocked={false}
    onUpdate={(_id, patch) => { patches.push(patch); }} /></TooltipProvider>);
  try {
    for (const label of ["Run Shell", "Edit Files", "Access Web"]) {
      const chip = [...controls.host.querySelectorAll<HTMLButtonElement>("button.chat-rt-perm-chip")].find((button) => button.textContent?.trim() === label)!;
      assert.ok(chip, `the ${label} chip`);
      await domAct(async () => { chip.click(); });
      const saved = patches.at(-1)!.permissions!;
      assert.equal(saved.cliApprovals, undefined, `${label} off: Claude Code no longer asks and gets approved`);
    }
    assert.equal(patches.at(-1)!.permissions!.webAccess, false);
  } finally {
    await controls.done();
  }
  const view = await renderPicker({ ...member, permissions: patches.at(-1)!.permissions! }, () => undefined);
  try {
    await openMenu(view.root, "chat-model-mode");
    assert.equal(view.root.findAll(byTestId("chat-access-option")).filter((row) => row.props["aria-checked"]).length, 0, "no mode marked");
    assert.match(textOf(view.root.find(byTestId("chat-access-custom"))), /Custom access/);
  } finally {
    view.done();
  }
});

test("Runs on waits for the save: Cloud run prepares its machine only after the save worked, and a move shows its progress until it ends", async () => {
  const prepared: unknown[] = [];
  const bridge = {
    listMachines: async () => ({ machines: [{ id: "m-cloud", name: "Cloud box", awsInstanceId: "i-1" }, { id: "m-mac", name: "Studio" }] }),
    onMachinesUpdated: () => noop,
    onCloudRunPreparationProgress: () => noop,
    getCloudRunPreparation: async () => undefined,
    prepareCloudRun: async (request: unknown) => { prepared.push(request); }
  };
  const answers: Array<(saved: boolean) => void> = [];
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => CODEX_CATALOG, ...bridge };
  const view = await mountDom(<TooltipProvider><ChatMemberComposerControls value={{ ...DREW, kind: "claude-code", permissions: { ...defaultChatAgentPermissions(), cliApprovals: true } }}
    onChange={() => new Promise<boolean>((resolve) => { answers.push(resolve); })} runsOn={{ moves: true }} /></TooltipProvider>);
  try {
    await domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(byTestIdInDom("chat-model-runs-on")?.textContent, "Local", "once a machine exists, where it runs is a control of its own");
    await domAct(async () => { byTestIdInDom("chat-model-runs-on")!.click(); });
    const select = () => byTestIdInDom<HTMLButtonElement>("participant-run-on")!;
    await chooseInDom(select(), "Cloud box · i-1");
    assert.match(document.body.textContent ?? "", /Moving to Cloud box with its session/, "the move is shown while it is saved, naming nobody");
    assert.equal(select().disabled, true, "no second move meanwhile");
    await domAct(async () => { answers[0]!(false); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.deepEqual(prepared, [], "a failed save prepares nothing");
    assert.doesNotMatch(document.body.textContent ?? "", /Moving/);
    await chooseInDom(select(), "Cloud box · i-1");
    await domAct(async () => { answers[1]!(true); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(prepared.length, 1, "prepared once the save worked");
  } finally {
    await view.done();
    host.consensus = previous;
  }
});
