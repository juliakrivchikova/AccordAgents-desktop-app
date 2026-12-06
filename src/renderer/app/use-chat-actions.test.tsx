import { newChatMemberPermissions } from "../../shared/agentPermissions";
import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import type { ChatParticipantInput } from "../../shared/types";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import type { AppState } from "./app-state";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import type { ConversationActions } from "./use-conversation-actions";
import { staleReadyAgent, readyAgent, settings } from "./use-chat-actions.test-helpers";

test("a saved CLI that is not ready gives way to a ready one; with none ready the chat is not created", async () => {
  let createCalls = 0;
  (globalThis as any).window = {
    consensus: {
      createChatConversation: async () => {
        createCalls += 1;
        throw new Error("stop after create request");
      }
    }
  };
  const currentSettings = settings();
  currentSettings.providers = [
    { kind: "claude-code", label: "Claude Code", enabled: true },
    { kind: "codex-cli", label: "Codex", enabled: true }
  ];
  currentSettings.assistantProviderKind = "claude-code";
  for (const [agents, expected] of [
    [[readyAgent("codex-cli")], "stop after create request"],
    [[], "Set up and sign in to at least one CLI provider to start a chat."],
    [[{ ...readyAgent("codex-cli"), authentication: "required" as const }], "Set up and sign in to at least one CLI provider to start a chat."]
  ] as const) {
    let error: string | undefined;
    let refreshed = false;
    const state = {
      question: "Draft",
      agents,
      settings: currentSettings,
      selectedChatParticipantConfigIds: new Set<string>(),
      selectedChatParticipantRuntimeOverrides: {},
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
      actions = useChatActions(state, { refreshAgents: async () => { refreshed = true; return [...agents]; } } as unknown as ConversationActions);
      return null;
    }
    const renderer = create(<Harness />);
    let started: boolean | undefined;
    await act(async () => { started = await actions?.startChat(); });
    assert.equal(started, false);
    assert.equal(error, expected);
    assert.equal(refreshed, agents.length === 0, "a fresh check is used as it is");
    renderer.unmount();
  }
  assert.equal(createCalls, 1, "created only when a CLI is ready");
});

test("stale readiness refreshes before creating without a per-chat provider override", async () => {
  let createRequest: { assistantProviderKind?: string } | undefined;
  (globalThis as any).window = {
    consensus: {
      createChatConversation: async (request: { assistantProviderKind?: string }) => {
        createRequest = request;
        throw new Error("stop after provider selection");
      }
    }
  };
  let refreshCalls = 0;
  let error: string | undefined;
  const currentSettings = settings();
  currentSettings.providers = [
    { kind: "claude-code", label: "Claude Code", enabled: true },
    { kind: "codex-cli", label: "Codex", enabled: true }
  ];
  const state = {
    question: "Draft",
    agents: [staleReadyAgent("claude-code"), staleReadyAgent("codex-cli")],
    settings: currentSettings,
    selectedChatParticipantConfigIds: new Set<string>(),
    selectedChatParticipantRuntimeOverrides: {},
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
    actions = useChatActions(state, {
      refreshAgents: async () => {
        refreshCalls += 1;
        return [readyAgent("codex-cli")];
      }
    } as ConversationActions);
    return null;
  }

  const renderer = create(<Harness />);
  let started: boolean | undefined;
  await act(async () => {
    started = await actions?.startChat();
  });

  assert.equal(started, false);
  assert.equal(refreshCalls, 1);
  assert.equal(createRequest?.assistantProviderKind, undefined);
  assert.equal(error, "stop after provider selection");
  renderer.unmount();
});

test("a new chat is made with its main session alone (ordinary member rights, its New Chat settings), a view stored from before and saved members picked then notwithstanding", async () => {
  let createRequest: { participants: ChatParticipantInput[]; skipDefaultParticipants?: boolean } | undefined;
  (globalThis as any).window = {
    consensus: {
      createChatConversation: async (request: { participants: ChatParticipantInput[]; skipDefaultParticipants?: boolean }) => {
        createRequest = request;
        throw new Error("stop after create request");
      }
    }
  };
  let error: string | undefined;
  const currentSettings = settings();
  // A view Settings once named for new chats: every new chat opens in the
  // sessions view now (the User, 2026-11-22), whose New chat picks no members.
  (currentSettings as unknown as { defaultChatView?: string }).defaultChatView = "classic";
  currentSettings.providers = [{ kind: "codex-cli", label: "Codex", enabled: true }];
  currentSettings.assistantProviderKind = "codex-cli";
  currentSettings.chatRoleConfigs = [
    ...currentSettings.chatRoleConfigs,
    {
      id: "engineer",
      label: "Engineer",
      instructions: "Implement changes.",
      version: 1,
      appToolCapabilities: [],
      builtIn: false,
      updatedAt: "2026-07-13T00:00:00.000Z"
    }
  ];
  currentSettings.chatParticipantConfigs = [{
    id: "member-codex",
    handle: "codex",
    roleConfigId: "engineer",
    behaviorRuleIds: [],
    kind: "codex-cli",
    model: "saved-model",
    reasoningEffort: "medium",
    agentMode: "plan",
    permissions: defaultChatAgentPermissions(),
    remoteExecution: "local",
    skipToolchainPreflight: false,
    autoWatchEnabled: false,
    updatedAt: "2026-07-13T00:00:00.000Z"
  }];
  const memberPermissions = {
    ...defaultChatAgentPermissions(),
    repoRead: true,
    workspaceWrite: true
  };
  const state = {
    question: "Draft",
    agents: [readyAgent("codex-cli")],
    settings: currentSettings,
    selectedChatParticipantConfigIds: new Set<string>(["member-codex"]),
    selectedChatParticipantRuntimeOverrides: {
      "__new-chat-main-session__": {
        model: "main-model",
        reasoningEffort: "high"
      },
      "member-codex": {
        model: "member-model",
        reasoningEffort: "low",
        agentMode: "auto",
        permissions: memberPermissions,
        remoteExecution: "remote",
        skipToolchainPreflight: true,
        autoWatch: true
      }
    },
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
  let started: boolean | undefined;
  await act(async () => {
    started = await actions?.startChat();
  });

  assert.equal(started, false);
  assert.equal(error, "stop after create request");
  assert.equal(createRequest?.skipDefaultParticipants, false);
  assert.equal(createRequest?.participants.length, 1, "the main session alone: it makes members itself");
  const [main] = createRequest?.participants ?? [];
  assert.equal(main?.handle, "main");
  assert.equal(main?.roleConfigId, "main-session");
  assert.equal(main?.model, "main-model");
  assert.equal(main?.reasoningEffort, "high");
  assert.equal(main?.participantConfigId, undefined, "no saved member is behind it");
  assert.equal(main?.permissions?.requestParticipants, "allow", "its role's rights, not the Assistant's");
  assert.equal(main?.permissions?.manageRolesParticipants, "allow");
  assert.equal(main?.permissions?.requestCompaction, "allow", "Settings → General → New chats: compaction without asking unless turned off");
  // An ordinary member's rights for a chat without a project: no repo read.
  assert.equal(main?.permissions?.shell.enabled, newChatMemberPermissions(false).shell.enabled);
  assert.equal(main?.permissions?.repoRead, newChatMemberPermissions(false).repoRead);
  renderer.unmount();
});
