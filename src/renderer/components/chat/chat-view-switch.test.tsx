import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import { clearProgressStore, flushProgressStoreNow, recordProgress } from "../../app/progress-store";
import { useSessionsMemberSettings } from "../../app/sessions-member-settings";
import type { useAppViewModel } from "../../app/use-app-view-model";
import { ChatViewMainComposer } from "./chat-view-main-composer";
import {
  ChatClassicOnly,
  ChatViewHeaderContext,
  ChatViewHeaderControls,
  ChatViewTitleMenu,
  type ChatViewHeaderState
} from "./chat-view-switch";

const noop = (): void => undefined;
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const byTestId = (id: string) => (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === id;

function renderHeader(state: ChatViewHeaderState | undefined): ReturnType<typeof create> {
  let renderer: ReturnType<typeof create> | undefined;
  // One DOM node for every ref: the icon button's tooltip anchors to it.
  const node = document.createElement("button");
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatViewHeaderContext.Provider value={state}>
          <ChatViewHeaderControls />
        </ChatViewHeaderContext.Provider>
      </TooltipProvider>,
      { createNodeMock: () => node }
    );
  });
  return renderer!;
}

test("an old chat's header has no view switch and no members button", () => {
  const renderer = renderHeader({ view: "classic" });
  assert.equal(renderer.toJSON(), null);
  act(() => renderer.unmount());
});

test("outside a chat view the header shows no view controls", () => {
  const renderer = renderHeader(undefined);
  assert.equal(renderer.toJSON(), null);
  act(() => renderer.unmount());
});

test("the sessions view's header has no text buttons: one icon toggles its side panel, with how many run; the main session's actions are in the title's menu", () => {
  let toggles = 0;
  const state: ChatViewHeaderState = {
    view: "sessions",
    mainSession: { id: "p-main", actions: () => [] },
    members: { runningCount: 2, open: false, onToggle: () => { toggles += 1; } }
  };
  const renderer = renderHeader(state);
  const root = renderer.root;
  const toggle = root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-members-button");
  assert.equal(toggle.props["aria-label"], "Side panel (2 running)");
  assert.equal(textOf(root.find(byTestId("chat-side-panel-badge"))), "2");
  assert.equal(textOf(toggle), "", "an icon, no text");
  act(() => toggle.props.onClick({ defaultPrevented: false, preventDefault: noop }));
  assert.equal(toggles, 1);
  act(() => renderer.unmount());

  const quiet = renderHeader({ ...state, members: { runningCount: 0, accordOpen: true, open: true, onToggle: noop } });
  assert.equal(quiet.root.findAll(byTestId("chat-side-panel-badge")).length, 0);
  assert.equal(quiet.root.findAll(byTestId("chat-side-panel-dot")).length, 1, "an open Accord puts a dot on it");
  act(() => quiet.unmount());

  const anchor = document.createElement("button");
  let menu: ReturnType<typeof create> | undefined;
  act(() => {
    menu = create(
      <TooltipProvider>
        <ChatViewHeaderContext.Provider value={state}>
          <ChatViewTitleMenu />
          <ChatClassicOnly><span data-testid="roster" /></ChatClassicOnly>
        </ChatViewHeaderContext.Provider>
      </TooltipProvider>,
      { createNodeMock: () => anchor }
    );
  });
  assert.equal(menu!.root.findAll(byTestId("roster")).length, 0, "the roster's popover is not in the sessions view");
  assert.equal(menu!.root.findAll((node) => node.type === "button" && node.props["data-testid"] === "chat-title-menu").length, 1, "a chevron by the title");
  act(() => menu!.unmount());
});

test("main session settings chip under ChatViewMainComposer updates immediately on model/effort/context changes and stays stable on unrelated renders", () => {
  const initialMain: ChatParticipant = {
    id: "p-main",
    handle: "main",
    label: "Main",
    kind: "codex",
    model: "gpt-5.3-codex",
    reasoningEffort: "medium",
    agentMode: "default"
  };
  const baseConversation = (participant: ChatParticipant, usedTokens?: number): Conversation => ({
    id: "c-chip",
    kind: "chat",
    title: "Chip test",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:01:00.000Z",
    messages: [],
    findings: [],
    metadata: {
      chatView: "sessions",
      mainSessionParticipantId: participant.id,
      participants: [participant],
      ...(usedTokens !== undefined
        ? {
            agentContextUsageByParticipant: {
              [participant.id]: {
                usedTokens,
                contextWindowTokens: 200_000,
                source: "codex-cli" as const,
                updatedAt: "2026-12-01T10:01:00.000Z"
              }
            }
          }
        : {})
    }
  });

  const capturedControls: Array<(id: string) => JSX.Element | null> = [];
  let setParticipantState!: (next: ChatParticipant) => void;
  let setTokensState!: (next: number | undefined) => void;
  let triggerUnrelatedRender!: () => void;

  const Harness = (): JSX.Element => {
    const [participant, setParticipant] = useState<ChatParticipant>(initialMain);
    const [tokens, setTokens] = useState<number | undefined>(20_000);
    const [, setTick] = useState(0);
    setParticipantState = setParticipant;
    setTokensState = setTokens;
    triggerUnrelatedRender = () => setTick((n) => n + 1);

    const conversation = baseConversation(participant, tokens);
    const view = {
      activeChatConversation: conversation,
      activeChatParticipants: [participant],
      participantStatusById: new Map([[participant.id, "idle"]]),
      participantHasRunById: new Map([[participant.id, false]]),
      busyParticipantIds: new Set<string>()
    } as unknown as ReturnType<typeof useAppViewModel>;

    const sessionsMember = useSessionsMemberSettings({
      view,
      chatActions: {
        updateChatParticipantRuntime: async () => undefined,
        restartChatParticipant: async () => undefined,
        removeChatParticipant: async () => undefined,
        checkChatProviderSwitch: async () => ({ generation: 0, verdicts: [] }),
        switchChatParticipantProvider: async () => undefined
      },
      providerOptions: [],
      forkToNewChat: () => undefined,
      forkToNewChatReason: () => undefined
    });
    capturedControls.push(sessionsMember.controls);

    return (
      <TooltipProvider>
        <ChatViewMainComposer
          conversationId={conversation.id}
          savedPrompts={[]}
          chatRoleConfigs={[]}
          isRunning={false}
          onJumpToParticipantLastMessage={noop}
          participants={[participant]}
          promptSuggestions={[]}
          activeRunSummary={{ runIds: [], participantIds: [], runIdsByParticipantId: new Map(), participantIdsByRunId: new Map() }}
          activeRunParticipantRows={[]}
          stopWaiting={noop}
          waitingTaskRows={[]}
          mainSessionId={participant.id}
          mainContextUsage={conversation.metadata.agentContextUsageByParticipant?.[participant.id]}
          heldAll={false}
          heldLiveRuns={new Map()}
          heldMembers={new Map()}
          working={false}
          setRepo={noop}
          hasPendingParticipantMessage={false}
          openAgentsToAdd={noop}
          sendDraft={async () => false}
          renderMemberChip={sessionsMember.controls}
        />
      </TooltipProvider>
    );
  };

  const domNode = document.createElement("div");
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(<Harness />, { createNodeMock: () => domNode });
  });

  const controlsBefore = capturedControls[capturedControls.length - 1];
  const currentContextTokens = () =>
    renderer.root.find((node) => typeof node.type === "function" && node.props.testId === "chat-member-controls").props.contextUsage?.usedTokens;
  assert.match(textOf(renderer.root), /gpt-5\.3-codex|5\.3/i);
  assert.equal(currentContextTokens(), 20_000);

  // Unrelated App render must keep callback identity stable.
  act(() => { triggerUnrelatedRender(); });
  assert.equal(capturedControls[capturedControls.length - 1], controlsBefore, "unrelated renders keep controls callback stable");

  // Updating participant model/effort must invalidate controls and update the rendered chip immediately.
  act(() => {
    setParticipantState({ ...initialMain, model: "gpt-5.4", reasoningEffort: "high" });
  });
  assert.notEqual(capturedControls[capturedControls.length - 1], controlsBefore);
  assert.match(textOf(renderer.root), /5\.4/);
  assert.match(textOf(renderer.root), /high/i);

  // Updating context usage must update the rendered chip immediately.
  act(() => {
    setTokensState(100_000);
  });
  assert.equal(currentContextTokens(), 100_000);

  act(() => { renderer.unmount(); });
});

test("ChatViewMainComposer renders no empty .chat-composer-status band when working without a displayable progress line", () => {
  clearProgressStore();
  const runId = "run-status-band";
  const domNode = document.createElement("div");
  const heldLiveRuns = new Map([[runId, "p-main"]]);
  const emptyHeld = new Map<string, string>();
  const baseProps = {
    conversationId: "c-status",
    savedPrompts: [],
    chatRoleConfigs: [],
    isRunning: true,
    onJumpToParticipantLastMessage: noop,
    participants: [],
    promptSuggestions: [],
    activeRunSummary: { runIds: [runId], participantIds: ["p-main"], runIdsByParticipantId: new Map([["p-main", [runId]]]), participantIdsByRunId: new Map([[runId, "p-main"]]) },
    activeRunParticipantRows: [],
    stopWaiting: noop,
    waitingTaskRows: [],
    heldAll: false,
    heldLiveRuns,
    heldMembers: emptyHeld,
    working: true,
    setRepo: noop,
    hasPendingParticipantMessage: false,
    openAgentsToAdd: noop,
    sendDraft: async () => false
  };

  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatViewMainComposer {...baseProps} />
      </TooltipProvider>,
      { createNodeMock: () => domNode }
    );
  });

  const statusBands = () => renderer.root.findAll((node) => typeof node.type === "string" && node.props.className === "chat-composer-status");
  assert.equal(statusBands().length, 0, "no empty status band right after Send before progress arrives");

  act(() => {
    recordProgress({
      runId,
      phase: "agent",
      message: "Reading workspace",
      timestamp: "2026-12-01T10:01:00.000Z"
    });
    flushProgressStoreNow();
  });
  assert.equal(statusBands().length, 1, "status band appears once there is a live progress line");
  assert.match(textOf(statusBands()[0]!), /Reading workspace/);

  // Holding the run's member on a card hides the line and removes the band again.
  act(() => {
    renderer.update(
      <TooltipProvider>
        <ChatViewMainComposer {...baseProps} heldMembers={new Map([["p-main", "2026-12-01T10:01:05.000Z"]])} />
      </TooltipProvider>
    );
  });
  assert.equal(statusBands().length, 0, "no empty status band when the only progress belongs to a held member");

  clearProgressStore();
  act(() => { renderer.unmount(); });
});
