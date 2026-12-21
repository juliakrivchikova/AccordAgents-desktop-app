import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import type { AppState } from "./app-state";
import { newChatProviderChangedRefusal, useChatActions, type ChatActions } from "./use-chat-actions";
import type { ConversationActions } from "./use-conversation-actions";
import { staleReadyAgent, readyAgent, settings } from "./use-chat-actions.test-helpers";

test("a sessions-view New chat whose chip provider stopped being ready refuses the send and says so, instead of starting on another CLI", async () => {
  let createCalls = 0;
  (globalThis as any).window = { consensus: { createChatConversation: async () => { createCalls += 1; throw new Error("must not be called"); } } };
  const currentSettings = settings();
  currentSettings.providers = [{ kind: "claude-code", label: "Claude Code", enabled: true }, { kind: "codex-cli", label: "Codex", enabled: true }];
  currentSettings.assistantProviderKind = "codex-cli";
  let error: string | undefined;
  let chosen: unknown = { kind: "claude-code" };
  const state = {
    question: "Look at the login",
    agents: [{ ...readyAgent("claude-code"), authentication: "required" }, readyAgent("codex-cli")],
    settings: currentSettings,
    selectedChatParticipantConfigIds: new Set<string>(),
    selectedChatParticipantRuntimeOverrides: { "__new-chat-main-session__": { model: "haiku" } },
    newChatMainSessionProvider: chosen,
    setNewChatMainSessionProvider: (value: unknown) => { chosen = value; },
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
  await act(async () => { started = await actions?.startChat(); });
  assert.equal(started, false);
  assert.equal(createCalls, 0, "no chat is made on Codex behind the User's back");
  assert.match(error ?? "", /Claude Code is not ready any more\. The chat would start on Codex: check the model chip and send again\./);
  assert.equal(chosen, undefined, "the chip now shows the provider it would take");
  renderer.unmount();
});

test("the refusal rule: only a chosen provider that is gone, or a shown one that gave way", () => {
  const codex = { kind: "codex-cli" as const, label: "Codex" };
  const claude = { kind: "claude-code" as const, label: "Claude Code" };
  assert.equal(newChatProviderChangedRefusal(undefined, codex, codex, [codex]), undefined);
  assert.equal(newChatProviderChangedRefusal({ kind: "claude-code" }, claude, claude, [claude, codex]), undefined);
  assert.match(newChatProviderChangedRefusal(undefined, claude, codex, [codex]) ?? "", /^Claude Code is not ready any more/);
  assert.match(newChatProviderChangedRefusal({ kind: "claude-code", hostId: "zai" }, undefined, codex, [codex]) ?? "", /The chat would start on Codex/);
  const zai = { kind: "claude-code" as const, hostId: "zai", label: "Z.ai GLM" };
  assert.match(newChatProviderChangedRefusal(undefined, claude, zai, [zai]) ?? "", /The chat would start on Z\.ai GLM/, "the same CLI on the User's key is another provider");
});

test("stale New Chat readiness refresh failure fails closed and preserves the complete draft", async () => {
  let createCalls = 0;
  (globalThis as any).window = {
    consensus: {
      createChatConversation: async () => {
        createCalls += 1;
        throw new Error("must not create");
      }
    }
  };
  let error: string | undefined;
  const state = {
    question: "/office-hours #src/main.ts Draft",
    agents: [staleReadyAgent()],
    settings: { ...settings(), assistantProviderKind: "claude-code" },
    selectedChatParticipantConfigIds: new Set<string>(),
    selectedChatParticipantRuntimeOverrides: {},
    newChatPendingImages: [{ id: "image", filename: "qa.png", mimeType: "image/png", sizeBytes: 3, dataBase64: "YWJj", status: "ready" }],
    newChatRepoFileMentions: [{ path: "src/main.ts" }],
    newChatSkillMentions: [{ frontmatterName: "office-hours" }],
    newChatPluginMentions: [{ name: "fixture-plugin", displayName: "Fixture" }],
    startingChatRef: { current: false },
    chatCreationRef: { current: undefined },
    openConversationRequestRef: { current: 0 }, railViewRef: { current: "chats" },
    setError: (value: string | undefined) => { error = value; },
    setWarnings: () => undefined,
    setCurrentRunId: () => undefined,
    setBusy: () => undefined
  } as unknown as AppState;
  const conversationActions = {
    refreshAgents: async () => { throw new Error("probe failed"); }
  } as unknown as ConversationActions;
  let actions: ChatActions | undefined;

  function Harness(): null {
    actions = useChatActions(state, conversationActions);
    return null;
  }

  const renderer = create(<Harness />);
  let started: boolean | undefined;
  await act(async () => {
    started = await actions?.startChat({
      repoFileMentions: state.newChatRepoFileMentions,
      imageAttachments: [{ filename: "qa.png", mimeType: "image/png", dataBase64: "YWJj" }],
      skillMentions: []
    });
  });

  assert.equal(started, false);
  assert.equal(createCalls, 0);
  assert.equal(error, "Could not verify CLI readiness. Check again and retry.");
  assert.equal(state.question, "/office-hours #src/main.ts Draft");
  assert.equal(state.newChatPendingImages.length, 1);
  assert.deepEqual(state.newChatRepoFileMentions, [{ path: "src/main.ts" }]);
  assert.equal(state.startingChatRef.current, false, "a failed check leaves New chat ready for the next press");
  renderer.unmount();
});
