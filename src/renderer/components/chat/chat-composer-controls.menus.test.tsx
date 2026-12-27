import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import { chatAccessOptions, selectedChatAccessOption, codexPlanModeOn } from "../../../shared/chatAccessModes";
import type { ChatAgentMode, ChatParticipant } from "../../../shared/types";
import { ChatMemberComposerControls, type ChatModelAccessPatch } from "./chat-model-access-picker";
import { accessHeldReason } from "./chat-access-controls";
import { newChatMainSessionParticipantConfig } from "./chat-main-session-draft";
import { ChatMemberActionsMenu, ChatMemberComposerSettings, type ChatMemberRuntimePatch } from "./chat-member-model-access";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { ChatTitleMenuContent, type ChatViewHeaderState } from "./chat-view-switch";
import { noop, textOf, byTestId, CODEX, renderControls } from "./chat-composer-controls.test-helpers";
import { byTestIdInDom, mountDom, openDropdownInDom, openSubmenuInDom } from "./chat-sessions-panels.test-helpers";

test("a member's … menu: Restart, Fork to new chat and Remove from chat, each doing what it says", async () => {
  const removed: string[] = [];
  const forked: string[] = [];
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(<ChatMemberActionsMenu participant={{ ...CODEX, kind: "claude-code" }} status="idle" onRestart={noop}
      onRemove={() => removed.push("p-codex")} onForkToNewChat={() => forked.push("p-codex")} />);
  });
  const trigger = renderer!.root.find(byTestId("chat-member-actions"));
  assert.equal(trigger.props["aria-label"], "More");
  act(() => trigger.props.onClick());
  const items = renderer!.root.findAll(byTestId("chat-member-action"));
  assert.deepEqual(items.map((item) => textOf(item.find((node) => node.props.className === "composer-menu-item-label"))), ["Restart", "Fork to new chat", "Remove from chat"]);
  act(() => items[2]!.props.onClick());
  assert.deepEqual(removed, ["p-codex"]);
  assert.equal(renderer!.root.findAll(byTestId("chat-member-action")).length, 0, "the menu closes");
  act(() => renderer!.unmount());
  // Nothing to offer: no … at all.
  act(() => { renderer = create(<ChatMemberActionsMenu participant={{ ...CODEX, kind: "gemini-cli" }} status="idle" />); });
  assert.equal(renderer!.root.findAll(byTestId("chat-member-actions")).length, 0);
  act(() => renderer!.unmount());
  assert.deepEqual(forked, []);
});

test("the chat title's menu lists the main session's Restart and Fork to new chat, closing when one is chosen", () => {
  const calls: Array<[string, number]> = [];
  let picked = 0;
  const state: ChatViewHeaderState = {
    view: "sessions",
    mainSession: {
      id: "p-main",
      actions: (id, close, tasks) => {
        calls.push([id, tasks]);
        return [{ label: "Restart", onSelect: close }, { label: "Fork to new chat", detail: "Copies it", onSelect: close }];
      }
    }
  };
  let renderer: ReturnType<typeof create> | undefined;
  act(() => { renderer = create(<ChatTitleMenuContent state={state} onPicked={() => { picked += 1; }} mainSessionBackgroundTasks={2} />); });
  const group = renderer!.root.find(byTestId("chat-title-menu-main-session"));
  assert.doesNotMatch(textOf(group), /main session/i, "no label names the main session: the sessions view names it by nothing");
  assert.deepEqual(group.findAll(byTestId("chat-member-action")).map((item) => textOf(item.find((node) => node.props.className === "composer-menu-item-label"))), ["Restart", "Fork to new chat"]);
  assert.deepEqual(calls[0], ["p-main", 2], "its background work is named to Restart");
  act(() => group.findAll(byTestId("chat-member-action"))[1]!.props.onClick());
  assert.equal(picked, 1, "the menu closes");
  act(() => renderer!.unmount());
  act(() => { renderer = create(<ChatTitleMenuContent state={{ ...state, mainSession: undefined }} onPicked={noop} mainSessionBackgroundTasks={0} />); });
  assert.equal(renderer!.root.findAll(byTestId("chat-title-menu-main-session")).length, 0, "a chat without one: nothing");
  act(() => renderer!.unmount());
});

test("a member the main session made is held only above the main session's mode, said as the chat's mode: Plan, below Manual, stays open", () => {
  const main = { ...CODEX, id: "p-main", kind: "claude-code" as const, agentMode: "default" as ChatAgentMode, permissions: { ...defaultChatAgentPermissions(), workspaceWrite: false, cliApprovals: true as const } };
  const member = { ...CODEX, id: "p-made", kind: "claude-code" as const, delegatedByParticipantId: "p-main", agentMode: "auto" as ChatAgentMode, permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true, cliApprovals: true as const } };
  const held = (id: string) => accessHeldReason(member, chatAccessOptions("claude-code").find((option) => option.id === id)!, main);
  assert.equal(held("manual"), undefined);
  assert.equal(held("plan"), undefined, "Plan edits nothing: not above Manual");
  assert.equal(held("acceptEdits"), "Not above the chat's mode (Manual).");
  assert.match(held("auto") ?? "", /Not above/);
});

test("the model chip names the model that runs: her config's, not the one the CLI's list marks default; the effort her config sets", async () => {
  // As the main process lists it: config.toml's gpt-5.6-luna marked, GPT-6-Luna not.
  const efforts = [{ id: "low" as const, label: "Low" }, { id: "medium" as const, label: "Medium" }];
  const catalog = {
    kind: "codex-cli", authoritative: true, fetchedAt: "t",
    models: [
      { id: "gpt-6-luna", label: "GPT-6-Luna (gpt-6-luna)", recommended: false, source: "cli", supportedReasoningEfforts: efforts },
      { id: "gpt-5.6-luna", label: "GPT-5.6-Luna (gpt-5.6-luna)", recommended: true, source: "cli", supportedReasoningEfforts: efforts }
    ],
    startDefaults: { access: "auto-review", model: "gpt-5.6-luna", modelLabel: "GPT-5.6-Luna", reasoningEffort: "low" }
  };
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => catalog, listMachines: async () => ({ machines: [], status: [] }) };
  const view = await mountDom(<TooltipProvider><ChatMemberComposerControls value={CODEX} onChange={noop} runsOn={{}} /></TooltipProvider>);
  try {
    assert.equal(byTestIdInDom("chat-model-model")?.textContent, "GPT-5.6-LunaLow", "the chip shows her config's model and effort");
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const defaultModelRow = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].find((row) => row.dataset.value === "")!;
    await openSubmenuInDom(defaultModelRow);
    const defaultRow = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-effort-option']")].find((row) => row.dataset.value === "")!;
    assert.equal(defaultRow.getAttribute("aria-checked"), "true", "nothing chosen: Default, which runs at Low");
    assert.match(defaultRow.textContent ?? "", /^DefaultLow$/);
  } finally {
    await view.done();
    host.consensus = previous;
  }
  // A model chosen: its own name, and Default effort is omitted from the chip until picked.
  const chosen = await renderControls({ ...CODEX, model: "gpt-6-luna" }, noop, { listProviderModels: async () => catalog });
  try {
    assert.equal(textOf(chosen.root.find(byTestId("chat-model-model"))), "GPT-6-Luna");
  } finally {
    chosen.done();
  }
});

test("a member on a machine: its chip names the model that machine's own config runs", async () => {
  const onBox = { ...CODEX, homeMachineId: "m-box" };
  const view = await renderControls(onBox, noop, {
    listMachines: async () => ({ machines: [{ id: "m-box", name: "Box" }], status: [{ machineId: "m-box", name: "Box", connected: true,
      lastHello: { cliModesSupported: true, cliStartDefaults: { "codex-cli": { access: "read-only", model: "gpt-5.5", modelLabel: "GPT-5.5" } } } }] })
  });
  try {
    assert.equal(textOf(view.root.find(byTestId("chat-model-model"))), "GPT-5.5");
  } finally {
    view.done();
  }
});

test("choosing Codex's Full Access asks first in Codex's words; only Yes switches, Cancel goes back to the list", async () => {
  const patches: ChatModelAccessPatch[] = [];
  const view = await renderControls(CODEX, (patch) => { patches.push(patch); });
  try {
    await act(async () => { view.root.find(byTestId("chat-model-mode")).props.onClick(); });
    const full = () => view.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "full-access")!;
    await act(async () => { full().props.onClick(); });
    assert.deepEqual(patches, [], "nothing switched yet");
    const confirm = view.root.find(byTestId("chat-full-access-confirm"));
    assert.match(textOf(confirm), /^Enable full access\?When Codex runs with full access, it can edit any file on your computer/);
    assert.equal(view.root.findAll(byTestId("chat-access-option")).length, 0, "in place of the list");
    await act(async () => { view.root.find(byTestId("chat-full-access-confirm-cancel")).props.onClick(); });
    assert.deepEqual(patches, [], "Cancel switches nothing");
    assert.ok(full(), "back to the list");
    await act(async () => { full().props.onClick(); });
    await act(async () => { view.root.find(byTestId("chat-full-access-confirm-yes")).props.onClick(); });
    assert.equal(patches.length, 1);
    assert.equal(selectedChatAccessOption("codex-cli", patches[0]!.agentMode, patches[0]!.permissions)?.label, "Full Access");
    // Another mode switches at once, as Codex's picker does.
    await act(async () => { view.root.find(byTestId("chat-model-mode")).props.onClick(); });
    await act(async () => { view.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "auto-review")!.props.onClick(); });
    assert.equal(patches.length, 2);
  } finally {
    view.done();
  }
});

test("a second quick choice is made on top of the first one not saved yet: Full Access lowered, then Plan clicked, never returns to Full Access", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => undefined, listMachines: async () => ({ machines: [], status: [] }) };
  const full = { ...CODEX, agentMode: "full-access" as ChatAgentMode, permissions: { ...CODEX.permissions, workspaceWrite: true, cliApprovals: true as const } };
  assert.equal(selectedChatAccessOption("codex-cli", full.agentMode, full.permissions)?.label, "Full Access");
  const saves: Array<{ patch: ChatMemberRuntimePatch; resolve: (ok: boolean) => void }> = [];
  const onUpdate = (_id: string, patch: ChatMemberRuntimePatch) => new Promise<boolean>((resolve) => { saves.push({ patch, resolve }); });
  const element = (member: ChatParticipant) => (
    <TooltipProvider><ChatMemberComposerSettings participant={member} working={false} runLocationLocked={false} runLocationMoves={false} onUpdate={onUpdate} /></TooltipProvider>
  );
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(element(full));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const root = renderer!.root;
    await act(async () => { root.find(byTestId("chat-member-controls-mode")).props.onClick(); });
    await act(async () => { root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "workspace-write")!.props.onClick(); });
    assert.equal(saves.length, 1);
    assert.equal(selectedChatAccessOption("codex-cli", saves[0]!.patch.agentMode, saves[0]!.patch.permissions)?.label, "Ask for approval");
    // Shown at once, before it is saved.
    assert.match(root.find(byTestId("chat-member-controls-mode")).props["aria-label"], /Ask for approval/);
    // Plan clicked while the first choice is still being saved.
    await act(async () => { root.find(byTestId("chat-member-controls-plan")).props.onClick(); });
    assert.equal(saves.length, 2);
    const second = saves[1]!.patch;
    assert.equal(selectedChatAccessOption("codex-cli", second.agentMode, second.permissions)?.label, "Ask for approval", "made on top of the first choice, not Full Access");
    assert.equal(codexPlanModeOn("codex-cli", second.agentMode, second.permissions), true);
    // Both saved: the member as stored is shown again.
    const stored = { ...full, agentMode: second.agentMode!, permissions: second.permissions! };
    await act(async () => {
      saves[0]!.resolve(true);
      renderer!.update(element(stored));
      saves[1]!.resolve(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(root.find(byTestId("chat-member-controls-mode")).props["aria-label"], /Ask for approval/);
    assert.equal(root.find(byTestId("chat-member-controls-plan")).props["aria-pressed"], true);
    // A save that fails shows the member as stored.
    await act(async () => { root.find(byTestId("chat-member-controls-mode")).props.onClick(); });
    await act(async () => { root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "auto-review")!.props.onClick(); });
    assert.match(root.find(byTestId("chat-member-controls-mode")).props["aria-label"], /Approve for me/);
    await act(async () => {
      saves[2]!.resolve(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(root.find(byTestId("chat-member-controls-mode")).props["aria-label"], /Ask for approval/, "the failed choice is not left on screen");
  } finally {
    if (renderer) act(() => renderer!.unmount());
    host.consensus = previous;
  }
});

test("while its turn runs, the model menu still lets the user inspect efforts and More models without saving changes", async () => {
  const efforts = [{ id: "low" as const, label: "Low" }, { id: "high" as const, label: "High" }];
  const claudeModels = ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5", "Opus 5", "Opus 4.8", "Sonnet 4.6"]
    .map((label, i) => ({ id: label.toLowerCase().replace(/ /g, "-"), label, source: "cli" as const, recommended: i === 0, supportedReasoningEfforts: efforts }));
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = {
    listProviderModels: async () => ({ kind: "claude-code", authoritative: true, fetchedAt: "t", models: claudeModels }),
    listMachines: async () => ({ machines: [], status: [] })
  };
  const patches: ChatModelAccessPatch[] = [];
  const view = await mountDom(<TooltipProvider><ChatMemberComposerControls value={{ ...CODEX, kind: "claude-code", reasoningEffort: "high" }} onChange={(patch) => patches.push(patch)} disabled runsOn={{}} /></TooltipProvider>);
  try {
    await openDropdownInDom(byTestIdInDom("chat-model-model")!);
    const opusRow = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-model-option']")].find((row) => row.dataset.value === "")!;
    await openSubmenuInDom(opusRow);
    const effortRows = [...document.querySelectorAll<HTMLElement>("[data-testid='chat-effort-option']")];
    assert.ok(effortRows.length >= 3, "effort submenu still opens while a turn runs");
    assert.ok(effortRows.every((row) => row.getAttribute("aria-disabled") === "true"), "effort choices stay disabled");
    await openSubmenuInDom(byTestIdInDom("chat-model-more")!);
    assert.ok(byTestIdInDom("chat-model-more-submenu"), "More models submenu still opens while a turn runs");
    assert.deepEqual(patches, []);
  } finally {
    await view.done();
    host.consensus = previous;
  }
});

test("a new main session in the sessions view starts in the mode her config starts its CLI in, else the CLI's built-in one", () => {
  const made = newChatMainSessionParticipantConfig("codex-cli", true, undefined, true, "auto-review");
  assert.equal(selectedChatAccessOption("codex-cli", made.agentMode, made.permissions)?.label, "Approve for me");
  const claude = newChatMainSessionParticipantConfig("claude-code", true, undefined, true, "acceptEdits");
  assert.equal(selectedChatAccessOption("claude-code", claude.agentMode, claude.permissions)?.label, "Accept edits");
  const unknown = newChatMainSessionParticipantConfig("claude-code", true, undefined, true, undefined);
  assert.equal(selectedChatAccessOption("claude-code", unknown.agentMode, unknown.permissions)?.label, "Manual");
});
