import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import type { ChatParticipantInput } from "../../shared/types";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import type { AppState } from "./app-state";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import type { ConversationActions } from "./use-conversation-actions";
import { readyAgent, settings } from "./use-chat-actions.test-helpers";

for (const scenario of [
  { name: "Claude Code's own sign-in", choice: { kind: "claude-code" as const }, hostId: undefined },
  { name: "an added provider (Z.ai GLM on Claude Code)", choice: { kind: "claude-code" as const, hostId: "zai-host" }, hostId: "zai-host" },
  { name: "an added provider, none chosen and no CLI signed in", choice: undefined, hostId: "zai-host", signedOut: true }
]) {
  test(`in the sessions view a new chat is made with its main session alone, on the provider the chip chose: ${scenario.name}`, async () => {
    let createRequest: { participants: ChatParticipantInput[] } | undefined;
    (globalThis as any).window = {
      consensus: {
        createChatConversation: async (request: { participants: ChatParticipantInput[] }) => {
          createRequest = request;
          throw new Error("stop after create request");
        }
      }
    };
    const currentSettings = settings();
    currentSettings.providers = [
      { kind: "claude-code", label: "Claude Code", enabled: true },
      { kind: "codex-cli", label: "Codex", enabled: true }
    ];
    currentSettings.assistantProviderKind = "codex-cli";
    currentSettings.cliProviderHosts = [{ id: "zai-host", label: "Z.ai GLM", cli: "claude-code", vendor: "zai", baseUrl: "https://api.z.ai/api/anthropic", hasApiKey: true, updatedAt: "2026-11-21T00:00:00.000Z" }];
    currentSettings.chatParticipantConfigs = [{
      id: "member-codex", handle: "codex", roleConfigId: "engineer", behaviorRuleIds: [], kind: "codex-cli",
      agentMode: "default", permissions: defaultChatAgentPermissions(), remoteExecution: "local", skipToolchainPreflight: false,
      autoWatchEnabled: false, updatedAt: "2026-07-13T00:00:00.000Z"
    }];
    let error: string | undefined;
    let providerReset = false;
    const state = {
      question: "@codex please look at the login",
      agents: [readyAgent("claude-code"), readyAgent("codex-cli")].map((agent) => scenario.signedOut ? { ...agent, authentication: "required" as const } : agent),
      settings: currentSettings,
      selectedChatParticipantConfigIds: new Set<string>(["member-codex"]),
      // The machine: a draft kept from before an added provider refused one.
      selectedChatParticipantRuntimeOverrides: { "__new-chat-main-session__": { model: "haiku", reasoningEffort: "low", homeMachineId: "m-1" } },
      newChatMainSessionProvider: scenario.choice,
      setNewChatMainSessionProvider: () => { providerReset = true; },
      startingChatRef: { current: false },
      chatCreationRef: { current: undefined },
      openConversationRequestRef: { current: 0 }, railViewRef: { current: "chats" },
      repoPath: "",
      setError: (value: string | undefined) => { error = value; },
      setWarnings: () => undefined,
      setCurrentRunId: () => undefined,
      setBusy: () => undefined
    } as unknown as AppState;
    let actions: ChatActions | undefined;
    function Harness(): null {
      actions = useChatActions(state, {} as ConversationActions);
      return null;
    }
    const renderer = create(<Harness />);
    await act(async () => { await actions?.startChat(); });
    assert.equal(error, "stop after create request");
    assert.equal(createRequest?.participants.length, 1, "only the main session: no saved member chosen or named with @");
    const [main] = createRequest?.participants ?? [];
    assert.equal(main?.roleConfigId, "main-session");
    assert.equal(main?.kind, "claude-code", "the chip's provider, not Settings → General's Codex");
    assert.equal(main?.hostId, scenario.hostId);
    assert.equal(main?.homeMachineId, scenario.hostId ? undefined : "m-1", "an added provider runs on this computer only");
    assert.equal(main?.model, "haiku");
    assert.equal(main?.reasoningEffort, "low");
    assert.equal(main?.agentMode, "default");
    assert.equal(main?.permissions?.cliApprovals, true, "Claude Code's own Default mode: it asks before edits, commands and web");
    assert.equal(main?.permissions?.workspaceWrite, false);
    assert.equal(currentSettings.assistantProviderKind, "codex-cli", "the setting is not changed");
    assert.equal(providerReset, false, "kept while the chat was not made");
    renderer.unmount();
  });
}

test("a new chat starts as Settings → General → New chats says, and what was chosen on New chat wins for that chat only", async () => {
  const requests: Array<{ participants: ChatParticipantInput[] }> = [];
  (globalThis as any).window = {
    consensus: {
      listMachines: async () => ({ machines: [{ id: "m-1", name: "Studio" }], status: [] }),
      createChatConversation: async (request: { participants: ChatParticipantInput[] }) => {
        requests.push(request);
        throw new Error("stop after create request");
      }
    }
  };
  const currentSettings = settings();
  currentSettings.providers = [{ kind: "codex-cli", label: "Codex", enabled: true }];
  currentSettings.assistantProviderKind = "codex-cli";
  currentSettings.newChatDefaults = { kind: "codex-cli", model: "gpt-5.5", reasoningEffort: "high", access: "auto-review", homeMachineId: "m-1", compactWithoutAsking: false };
  let agentsNow = [readyAgent("codex-cli")];
  const startWith = async (overrides: Record<string, unknown>): Promise<ChatParticipantInput | undefined> => {
    const state = {
      question: "Look at the login",
      agents: agentsNow,
      settings: currentSettings,
      selectedChatParticipantConfigIds: new Set<string>(),
      selectedChatParticipantRuntimeOverrides: overrides,
      startingChatRef: { current: false },
      chatCreationRef: { current: undefined },
      openConversationRequestRef: { current: 0 }, railViewRef: { current: "chats" },
      repoPath: "",
      setError: () => undefined,
      setWarnings: () => undefined,
      setCurrentRunId: () => undefined,
      setBusy: () => undefined
    } as unknown as AppState;
    let actions: ChatActions | undefined;
    function Harness(): null {
      actions = useChatActions(state, {} as ConversationActions);
      return null;
    }
    const renderer = create(<Harness />);
    await act(async () => { await actions?.startChat(); });
    renderer.unmount();
    return requests.at(-1)?.participants[0];
  };

  const fromSettings = await startWith({});
  assert.deepEqual([fromSettings?.kind, fromSettings?.model, fromSettings?.reasoningEffort, fromSettings?.agentMode, fromSettings?.homeMachineId],
    ["codex-cli", "gpt-5.5", "high", "auto", "m-1"], "Settings' model, effort, Codex's Approve for me and the machine");
  assert.equal(fromSettings?.permissions?.cliApprovals, true);
  assert.equal(fromSettings?.permissions?.requestCompaction, "ask", "Compact without asking is off");

  // On New chat she chose the CLI's own model, Local and Ask for approval.
  const chosen = await startWith({ "__new-chat-main-session__": {
    model: undefined, homeMachineId: undefined, cloudRun: undefined, remoteExecution: "local", agentMode: "default",
    permissions: { ...fromSettings!.permissions!, workspaceWrite: true }
  } });
  assert.deepEqual([chosen?.model, chosen?.reasoningEffort, chosen?.agentMode, chosen?.homeMachineId], [undefined, "high", "default", undefined]);
  assert.equal(chosen?.permissions?.requestCompaction, "ask");
  assert.deepEqual(currentSettings.newChatDefaults, { kind: "codex-cli", model: "gpt-5.5", reasoningEffort: "high", access: "auto-review", homeMachineId: "m-1", compactWithoutAsking: false },
    "the choice is that chat's only");

  // Its machine is no longer set up: this computer.
  (globalThis as any).window.consensus.listMachines = async () => ({ machines: [], status: [] });
  assert.equal((await startWith({}))?.homeMachineId, undefined);
  // A machine chosen on New chat that is gone since (the choice outlives a
  // visit to Settings and a restart): no chat is made anywhere.
  const madeBefore = requests.length;
  await startWith({ "__new-chat-main-session__": { homeMachineId: "m-1" } });
  await startWith({ "__new-chat-main-session__": { cloudRun: { instanceId: "i-1" } } });
  assert.equal(requests.length, madeBefore);

  // A machine on her AWS instance: Cloud run on that instance, as New chat's
  // Runs on sets it (its first turn makes it ready and copies the project).
  (globalThis as any).window.consensus.listMachines = async () => ({ machines: [{ id: "m-1", name: "Cloud", awsInstanceId: "i-1" }], status: [] });
  const cloud = await startWith({});
  assert.deepEqual([cloud?.homeMachineId, cloud?.cloudRun], [undefined, { instanceId: "i-1" }]);

  // The machines cannot be read: this computer, as the screen showed it.
  (globalThis as any).window.consensus.listMachines = async () => { throw new Error("no answer"); };
  const unknown = await startWith({});
  assert.deepEqual([unknown?.homeMachineId, unknown?.cloudRun], [undefined, undefined]);

  // Codex's Full Access on a machine whose program cannot run it: the mode
  // Codex starts in there, as the phone does.
  (globalThis as any).window.consensus.listMachines = async () => ({
    machines: [{ id: "m-1", name: "Studio" }], status: [{ machineId: "m-1", name: "Studio", lastHello: { providers: [] } }]
  });
  currentSettings.newChatDefaults = { ...currentSettings.newChatDefaults!, access: "full-access" };
  const older = await startWith({});
  assert.deepEqual([older?.homeMachineId, older?.agentMode], ["m-1", "default"]);
  (globalThis as any).window.consensus.listMachines = async () => ({
    machines: [{ id: "m-1", name: "Studio" }], status: [{ machineId: "m-1", name: "Studio", lastHello: { providers: [], cliModesSupported: true } }]
  });
  assert.equal((await startWith({}))?.agentMode, "full-access", "a machine whose program runs it");

  // Antigravity on the AWS machine: New chat's Runs on does not set it
  // there, so this computer.
  currentSettings.providers = [{ kind: "gemini-cli", label: "Antigravity", enabled: true }];
  currentSettings.assistantProviderKind = "gemini-cli";
  currentSettings.newChatDefaults = { homeMachineId: "m-1", compactWithoutAsking: true };
  (globalThis as any).window.consensus.listMachines = async () => ({ machines: [{ id: "m-1", name: "Cloud", awsInstanceId: "i-1" }], status: [] });
  agentsNow = [readyAgent("gemini-cli")];
  const agy = await startWith({});
  assert.deepEqual([agy?.kind, agy?.homeMachineId, agy?.cloudRun], ["gemini-cli", undefined, undefined]);
});
