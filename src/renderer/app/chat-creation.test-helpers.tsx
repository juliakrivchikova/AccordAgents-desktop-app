import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { AgentHealth, Conversation, ConversationUpdate, StartReviewResult } from "../../shared/types";
import { useAppState, type AppState } from "./app-state";
import { DEFAULT_SETTINGS } from "./constants";
import { useAppEffects } from "./use-app-effects";
import { useAppViewModel } from "./use-app-view-model";
import { useChatActions, type ChatActions } from "./use-chat-actions";
import { useConversationActions, type ConversationActions } from "./use-conversation-actions";
import { useAppNavigation, type AppNavigation } from "./use-app-navigation";
import { ConversationPanel } from "../components/conversation/conversation-panel";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export const conversation = (): Conversation => ({ id: "created", title: "hello", kind: "chat",
  createdAt: "2026-09-13T00:00:00.000Z", updatedAt: "2026-09-13T00:00:00.000Z",
  messages: [], findings: [], metadata: { running: false, participants: [] } });

export async function harness() {
  const creation = deferred<StartReviewResult>();
  const sent = deferred<StartReviewResult>();
  const opened = deferred<{ conversation: Conversation; revision?: number }>();
  const detect = deferred<AgentHealth[]>();
  const calls: string[] = [];
  let saved = conversation();
  let state!: AppState;
  let actions!: ChatActions;
  let navigation!: ConversationActions;
  let appNavigation!: AppNavigation;
  let createRunId: string | undefined;
  const subscribers = new Set<(update: ConversationUpdate) => void>();
  window.consensus = {
    onConversationDeleted: () => () => {},
    onConversationUpdated: (callback: (update: ConversationUpdate) => void) => {
      subscribers.add(callback);
      return () => { subscribers.delete(callback); };
    },
    onReviewProgress: () => () => {},
    detectAgents: () => { calls.push("detect"); return detect.promise; },
    createChatConversation: request => { calls.push("create"); createRunId = request.runId; return creation.promise; },
    sendChatMessage: request => { calls.push(`send:${request.runId}`); return sent.promise; },
    cancelReview: async runId => { calls.push(`stop:${runId}`); },
    getConversation: async () => saved,
    openConversation: () => opened.promise,
    getSettings: async () => state.settings,
    setChatArchived: async request => {
      assert.equal(request.onlyIfEmpty, true);
      calls.push("archive-if-empty");
      if (saved.messages.every(item => item.role === "system") && !saved.metadata.running) {
        saved = { ...saved, metadata: { ...saved.metadata, archived: true } };
      }
      return saved;
    },
    listConversations: async () => []
  } as unknown as typeof window.consensus;
  function Harness() {
    state = useAppState();
    navigation = useConversationActions(state);
    actions = useChatActions(state, navigation);
    appNavigation = useAppNavigation(state, navigation);
    useAppEffects(state, async () => {}, async () => [], async () => {});
    const view = useAppViewModel(state);
    // The coordinating creation path is real; ChatConversationView itself is
    // covered separately once the created conversation is selected.
    return state.conversation ? null : <ConversationPanel state={state} view={view}
      chatActions={actions} conversationActions={navigation}
      reviewDecisionActions={{} as never} reviewPlanActions={{} as never} settingsActions={{} as never}
      artifacts={{} as never} onOpenAccord={() => {}} />;
  }
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<Harness />); });
  await act(async () => {
    state.setSettings({ ...DEFAULT_SETTINGS, assistantProviderKind: "codex-cli",
      chatRoleConfigs: [{ id: "administrator", label: "Chat Assistant", instructions: "Assist the user.",
        version: 1, builtIn: true, updatedAt: "2026-09-13T00:00:00.000Z" },
      { id: "main-session", label: "Main session", instructions: "Work on the User's requests.",
        version: 1, builtIn: true, updatedAt: "2026-11-20T00:00:00.000Z" }],
      providers: [{ kind: "codex-cli", label: "Codex", enabled: true }] });
    state.setAgents([{ kind: "codex-cli", label: "Codex", installed: true, detection: "detected",
      runnable: "ready", authentication: "ready", lastCheckedAt: new Date().toISOString() }]);
    state.setQuestion("Draft must survive");
    state.setRepoPath("/project");
    state.setNewChatRepoFileMentions([{ path: "src/main.ts" }]);
  });
  return { renderer, creation, sent, opened, detect, calls, state: () => state, actions: () => actions, navigation: () => navigation, appNavigation: () => appNavigation,
    runId: () => createRunId,
    /** The app's snapshot of a chat, as conversations:updated announces it. */
    announce: (update: ConversationUpdate) => { for (const listener of subscribers) listener(update); },
    saved: (value: Conversation) => { saved = value; } };
}
