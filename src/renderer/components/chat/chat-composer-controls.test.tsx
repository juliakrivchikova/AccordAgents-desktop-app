import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import { chatAccessOptions, selectedChatAccessOption, codexPlanModeOn } from "../../../shared/chatAccessModes";
import type { ChatAgentMode, ChatParticipant } from "../../../shared/types";
import { ChatMemberComposerControls, type ChatModelAccessPatch } from "./chat-model-access-picker";
import { applyChatAccessOptionKeepingPlan, ChatAccessMenu } from "./chat-access-controls";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { noop, textOf, byTestId, CODEX, renderControls } from "./chat-composer-controls.test-helpers";

// The sessions view's composer controls (the User, 2026-11-21): Codex's Plan
// mode kept when a preset is chosen, Full Access and Plan mode held back on
// a machine whose program is older, a member's … menu, and the main session's
// actions in the chat title's menu.

test("choosing a Codex preset keeps its Plan mode as it was, a member saved in Plan from before too", () => {
  const legacy = { kind: "codex-cli" as const, agentMode: "plan" as ChatAgentMode, permissions: { ...defaultChatAgentPermissions(), cliApprovals: true as const } };
  for (const option of chatAccessOptions("codex-cli")) {
    const patch = applyChatAccessOptionKeepingPlan(legacy, option);
    assert.equal(codexPlanModeOn("codex-cli", patch.agentMode, patch.permissions), true, `${option.label}: Plan mode stays on`);
    assert.equal(selectedChatAccessOption("codex-cli", patch.agentMode, patch.permissions)?.id, option.id, `${option.label}: the preset chosen`);
  }
  const off = applyChatAccessOptionKeepingPlan(CODEX, chatAccessOptions("codex-cli")[2]!);
  assert.equal(codexPlanModeOn("codex-cli", off.agentMode, off.permissions), false, "off stays off");
  const claude = applyChatAccessOptionKeepingPlan({ kind: "claude-code", agentMode: "default", permissions: CODEX.permissions }, chatAccessOptions("claude-code")[3]!);
  assert.equal(claude.permissions?.codexPlanMode, undefined, "Claude Code has no Plan toggle");
});

test("on a machine whose program is older, Full Access and Plan mode are disabled with the reason; on an up-to-date one they are offered", async () => {
  const onBox = { ...CODEX, homeMachineId: "m-box" };
  const machines = (supported: boolean) => ({
    listMachines: async () => ({ machines: [{ id: "m-box", name: "Box" }], status: [{ machineId: "m-box", name: "Box", connected: true, lastHello: supported ? { cliModesSupported: true } : {} }] })
  });
  const old = await renderControls(onBox, noop, machines(false));
  try {
    const plan = old.root.find(byTestId("chat-model-plan"));
    assert.equal(plan.props.disabled, true, "Plan mode cannot be turned on there");
    assert.match(plan.props["aria-label"], /Box runs an older program: Settings → Machines → Upgrade runtime\./);
    await act(async () => { old.root.find(byTestId("chat-model-mode")).props.onClick(); });
    const full = old.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "full-access")!;
    assert.equal(full.props.disabled, true);
    assert.match(textOf(full), /Upgrade runtime/, "the reason in its place");
    assert.equal(old.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "auto-review")!.props.disabled, false, "the other presets stay");
  } finally {
    old.done();
  }
  const fresh = await renderControls(onBox, noop, machines(true));
  try {
    assert.equal(fresh.root.find(byTestId("chat-model-plan")).props.disabled, false);
    await act(async () => { fresh.root.find(byTestId("chat-model-mode")).props.onClick(); });
    assert.equal(fresh.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "full-access")!.props.disabled, false);
  } finally {
    fresh.done();
  }
});

test("a Cloud run member is held back by the machine on its AWS instance; its own Full Access or Plan mode there says why its turns are refused", async () => {
  const machines = {
    listMachines: async () => ({ machines: [{ id: "m-old", name: "Old box", awsInstanceId: "i-0123456789abcdef0" }],
      status: [{ machineId: "m-old", name: "Old box", connected: false, lastHello: {} }] })
  };
  const cloud = await renderControls({ ...CODEX, cloudRun: { instanceId: "i-0123456789abcdef0" } }, noop, machines);
  try {
    const plan = cloud.root.find(byTestId("chat-model-plan"));
    assert.equal(plan.props.disabled, true, "Plan mode cannot be turned on for a member that will run there");
    assert.match(plan.props["aria-label"], /Old box runs an older program: Settings → Machines → Upgrade runtime\./);
    await act(async () => { cloud.root.find(byTestId("chat-model-mode")).props.onClick(); });
    const full = cloud.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "full-access")!;
    assert.equal(full.props.disabled, true, "nor Full Access");
  } finally {
    cloud.done();
  }
  // A Cloud run machine still to be set up gets this computer's program.
  const fresh = await renderControls({ ...CODEX, cloudRun: {} }, noop, machines);
  try {
    assert.equal(fresh.root.find(byTestId("chat-model-plan")).props.disabled, false);
  } finally {
    fresh.done();
  }
  // Already in Full Access, with Plan mode on, on the older machine: both
  // can be left, and both say why its turns are refused there.
  const own = { ...CODEX, homeMachineId: "m-old", agentMode: "full-access" as ChatAgentMode, permissions: { ...CODEX.permissions, codexPlanMode: true as const } };
  const stored = await renderControls(own, noop, machines);
  try {
    const plan = stored.root.find(byTestId("chat-model-plan"));
    assert.equal(plan.props.disabled, false, "Plan mode can be turned off");
    assert.match(plan.props["aria-label"], /Old box runs an older program/);
    await act(async () => { stored.root.find(byTestId("chat-model-mode")).props.onClick(); });
    assert.match(textOf(stored.root.find(byTestId("chat-access-machine-outdated"))), /Old box runs an older program: Settings → Machines → Upgrade runtime\./);
    assert.equal(stored.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "auto-review")!.props.disabled, false, "another mode can be chosen");
  } finally {
    stored.done();
  }
});

test("while its turn runs, its permission mode changes where its CLI takes one then (Claude Code); Codex's modes and Plan mode and Antigravity's mode wait", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => undefined, listMachines: async () => ({ machines: [], status: [] }) };
  const claude: ChatParticipant = { ...CODEX, id: "claude-1", handle: "claude", kind: "claude-code", agentMode: "default",
    permissions: { ...CODEX.permissions!, cliApprovals: true, codexPlanMode: undefined, workspaceWrite: false } };
  const agy: ChatParticipant = { ...claude, id: "agy-1", handle: "agy", kind: "gemini-cli" };
  try {
    for (const [member, changes] of [[claude, true], [CODEX, false], [agy, false]] as const) {
      const patches: unknown[] = [];
      let renderer: ReturnType<typeof create> | undefined;
      await act(async () => {
        renderer = create(<TooltipProvider><ChatMemberComposerControls value={member} onChange={(patch) => { patches.push(patch); }} disabled /></TooltipProvider>);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => { renderer!.root.find(byTestId("chat-model-mode")).props.onClick(); });
      const rows = renderer!.root.findAll(byTestId("chat-access-option"));
      assert.equal(rows.every((row) => row.props.disabled), !changes, `${member.kind}: ${changes ? "its modes can be chosen" : "its modes wait"}`);
      assert.equal(renderer!.root.findAll(byTestId("chat-access-busy")).length, changes ? 0 : 1);
      if (member.kind === "codex-cli") {
        assert.equal(renderer!.root.find(byTestId("chat-model-plan")).props.disabled, true, "Codex's Plan mode waits (Shift+Tab does nothing while Codex works)");
      }
      if (changes) {
        const wanted = "acceptEdits";
        const target = rows.find((row) => row.props["data-value"] === wanted && typeof row.props.onClick === "function")!;
        await act(async () => { target.props.onClick(); });
        assert.equal(patches.length, 1, `${member.kind}: the choice is saved at once`);
      }
      act(() => renderer!.unmount());
    }
  } finally {
    host.consensus = previous;
  }
});

test("while its turn runs, a Claude Code member on a machine changes its mode only where the machine's program sets it in the live process; an older program waits", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  const claude: ChatParticipant = { ...CODEX, id: "claude-box", handle: "claude", kind: "claude-code", agentMode: "default", homeMachineId: "m-box",
    permissions: { ...CODEX.permissions!, cliApprovals: true, codexPlanMode: undefined, workspaceWrite: false } };
  try {
    for (const live of [false, true]) {
      resetMemberModelCatalogs();
      host.consensus = {
        listProviderModels: async () => undefined,
        listMachines: async () => ({ machines: [{ id: "m-box", name: "Box" }], status: [{ machineId: "m-box", name: "Box", connected: true,
          lastHello: live ? { cliModesSupported: true, liveModeChangeSupported: true } : { cliModesSupported: true } }] })
      };
      let renderer: ReturnType<typeof create> | undefined;
      await act(async () => {
        renderer = create(<TooltipProvider><ChatMemberComposerControls value={claude} onChange={noop} disabled /></TooltipProvider>);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => { renderer!.root.find(byTestId("chat-model-mode")).props.onClick(); });
      const rows = renderer!.root.findAll(byTestId("chat-access-option"));
      assert.equal(rows.every((row) => row.props.disabled), !live, live ? "its program sets it now" : "an older program: the mode waits for the turn");
      assert.equal(renderer!.root.findAll(byTestId("chat-access-busy")).length, live ? 0 : 1);
      act(() => renderer!.unmount());
    }
  } finally {
    host.consensus = previous;
  }
});

test("while its turn runs, a menu says why its choices wait", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => undefined, listMachines: async () => ({ machines: [], status: [] }) };
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(<TooltipProvider><ChatMemberComposerControls value={{ ...CODEX, kind: "gemini-cli" }} onChange={noop} disabled /></TooltipProvider>);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => { renderer!.root.find(byTestId("chat-model-mode")).props.onClick(); });
    assert.match(textOf(renderer!.root.find(byTestId("chat-access-busy"))), /Its turn is running/);
    assert.ok(renderer!.root.findAll(byTestId("chat-access-option")).every((row) => row.props.disabled), "nothing changes meanwhile");
  } finally {
    if (renderer) act(() => renderer!.unmount());
    host.consensus = previous;
  }
});

test("while its turn runs, Codex's question cannot switch to Full Access", async () => {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => undefined, listMachines: async () => ({ machines: [], status: [] }) };
  const patches: ChatModelAccessPatch[] = [];
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => {
      renderer = create(<TooltipProvider><ChatAccessMenu value={CODEX} onSelect={(option) => patches.push(applyChatAccessOptionKeepingPlan(CODEX, option))} /></TooltipProvider>);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => { renderer!.root.findAll(byTestId("chat-access-option")).find((row) => row.props["data-value"] === "full-access")!.props.onClick(); });
    // The turn starts while the question is open.
    await act(async () => {
      renderer!.update(<TooltipProvider><ChatAccessMenu value={CODEX} disabled onSelect={(option) => patches.push(applyChatAccessOptionKeepingPlan(CODEX, option))} /></TooltipProvider>);
    });
    const yes = renderer!.root.find(byTestId("chat-full-access-confirm-yes"));
    assert.equal(yes.props.disabled, true);
    await act(async () => { yes.props.onClick(); });
    assert.deepEqual(patches, [], "nothing switched");
    assert.match(textOf(renderer!.root.find(byTestId("chat-full-access-confirm-busy"))), /Its turn is running/);
  } finally {
    if (renderer) act(() => renderer!.unmount());
    host.consensus = previous;
  }
});
