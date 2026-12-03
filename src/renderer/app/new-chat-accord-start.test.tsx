// New chat's Accord window (the User, 2026-12-03): an Accord is a new chat's
// first action. The chat is made, then the Accord started in it, led by its
// main session; New chat and the window stay until it has started.
import assert from "node:assert/strict";
import test from "node:test";
import type { SetStateAction } from "react";
import { act, create } from "react-test-renderer";

import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import type { AgentHealth, AppSettings } from "../../shared/types";
import type { AppState } from "./app-state";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import type { ConversationActions } from "./use-conversation-actions";

test("New chat's Accord window: the chat shows only once the Accord has started; a refusal leaves New chat (and the window's choices) with the empty chat archived", async () => {
  const main = { id: "main-1", handle: "main", roleConfigId: "main-session", kind: "claude-code", agentMode: "default", permissions: defaultChatAgentPermissions() };
  const created = { id: "chat-1", kind: "chat", title: "Pick the database", updatedAt: "2026-12-03T10:00:00.000Z", messages: [], findings: [], metadata: { participants: [main], mainSessionParticipantId: "main-1" } };
  const saved = { ...created, updatedAt: "2026-12-03T10:00:01.000Z", messages: [{ id: "launch", role: "system", content: "Accord" }] };
  let refuse = true;
  const startRequests: unknown[] = [];
  const archived: unknown[] = [];
  let shownAtStart: unknown;
  let conversation: { id: string } | undefined;
  let error: string | undefined;
  (globalThis as any).window = {
    consensus: {
      listMachines: async () => ({ machines: [], status: [] }),
      listProviderModels: async () => undefined,
      getCliStartDefaults: async () => ({}),
      getSettings: async () => settings(),
      createChatConversation: async (request: { title: string }) => ({ conversation: { ...created, title: request.title }, warnings: [] }),
      startChatAccord: async (request: unknown) => {
        startRequests.push(request);
        shownAtStart = conversation;
        if (refuse) throw new Error("Codex is not ready any more.");
        return { runId: "accord-run" };
      },
      getConversation: async () => saved,
      setChatArchived: async (request: unknown) => { archived.push(request); return { ...created, metadata: { ...created.metadata, archived: true } }; }
    }
  };
  const state = {
    question: "",
    agents: [readyAgent("claude-code"), readyAgent("codex-cli")],
    settings: settings(),
    selectedChatParticipantConfigIds: new Set<string>(),
    selectedChatParticipantRuntimeOverrides: {},
    startingChatRef: { current: false },
    chatCreationRef: { current: undefined },
    openConversationRequestRef: { current: 0 },
    openConversationTargetRef: { current: undefined },
    railViewRef: { current: "chats" },
    lastViewedAtRef: { current: {} },
    progressLogRef: { current: [] },
    repoPath: "",
    setConversation: (value: SetStateAction<typeof conversation>) => { conversation = typeof value === "function" ? value(conversation) : value; },
    setUnreadConversationIds: () => undefined,
    setError: (value: string | undefined) => { error = value; },
    setWarnings: () => undefined,
    setCurrentRunId: () => undefined,
    setBusy: () => undefined,
    setQuestion: () => undefined,
    setSettings: () => undefined,
    setSelectedChatParticipantRuntimeOverrides: () => undefined
  } as unknown as AppState;
  let actions: ChatActions | undefined;
  function Harness(): null {
    actions = useChatActions(state, { refreshConversations: async () => undefined } as unknown as ConversationActions);
    return null;
  }
  const renderer = create(<Harness />);
  const accord = { subject: "Pick the database", targetProviderKinds: ["codex-cli" as const], targetProviderChoices: [{ kind: "codex-cli" as const, model: "", reasoningEffort: "low" as const }] };

  let started: boolean | undefined;
  await act(async () => { started = await actions!.startChat({ accord }); });
  assert.equal(started, false, "the window is told it did not start, so it stays with her choices");
  assert.equal(conversation, undefined, "New chat stays: the empty chat was never shown");
  assert.equal(shownAtStart, undefined);
  assert.deepEqual(archived, [{ conversationId: "chat-1", archived: true, onlyIfEmpty: true }]);
  assert.equal(error, "Codex is not ready any more.");

  refuse = false;
  await act(async () => { started = await actions!.startChat({ accord }); });
  assert.equal(started, true);
  assert.equal(shownAtStart, undefined, "nothing shown while the Accord was starting");
  assert.equal(conversation, saved, "then the chat as saved, its Accord in it");
  assert.deepEqual(startRequests.at(-1), {
    conversationId: "chat-1", facilitatorParticipantId: "main-1", targetParticipantIds: [],
    targetProviderKinds: ["codex-cli"], targetProviderChoices: [{ kind: "codex-cli", model: "", reasoningEffort: "low" }], subject: "Pick the database"
  });
  renderer.unmount();
});

function readyAgent(kind: AgentHealth["kind"]): AgentHealth {
  return { kind, label: kind, installed: true, detection: "detected", runnable: "ready", authentication: "ready", lastCheckedAt: new Date().toISOString() };
}

function settings(): AppSettings {
  return {
    providers: [{ kind: "claude-code", label: "Claude Code", enabled: true }, { kind: "codex-cli", label: "Codex", enabled: true }],
    assistantProviderKind: "claude-code",
    chatRoleConfigs: [{
      id: "main-session",
      label: "Main session",
      instructions: "Work on the User's requests.",
      version: 1,
      appToolCapabilities: ["participants.manage", "participants.delegate", "accord.start"],
      builtIn: true,
      updatedAt: "2026-11-20T00:00:00.000Z"
    }],
    chatBehaviorRules: [],
    chatParticipantConfigs: [],
    cliProviderHosts: []
  } as unknown as AppSettings;
}
