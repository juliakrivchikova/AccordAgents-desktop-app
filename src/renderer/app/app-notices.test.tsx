import assert from "node:assert/strict";
import test from "node:test";
import { useRef, useState } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import type { MachineInactivityQuestion } from "../../shared/machineLink";
import type { Conversation, ConversationUpdate } from "../../shared/types";
import { AppNotices } from "./app-notices";
import type { AppState } from "./app-state";
import { DEFAULT_SETTINGS } from "./constants";
import type { DismissedWarningMap } from "./storage";
import { useAppEffects } from "./use-app-effects";

function harness(options: { error?: string; warnings: string[]; dismissFails?: boolean; questions?: MachineInactivityQuestion[]; crashReportsNotice?: boolean }) {
  const calls: string[] = [];
  let error = options.error;
  let crashReportsNotice = options.crashReportsNotice ?? false;
  let warnings = [...options.warnings];
  let dismissed: DismissedWarningMap = {};
  let questions = [...(options.questions ?? [])];
  window.consensus = {
    dismissConversationWarnings: async (request: { warnings: string[] }) => {
      calls.push(`dismiss:${request.warnings.join("|")}`);
      if (options.dismissFails) throw new Error("could not save");
    },
    listMachineInactivityQuestions: async () => questions,
    answerMachineInactivity: async (request: { machineId: string; answer: string }) => {
      calls.push(`answer:${request.machineId}:${request.answer}`);
      questions = questions.filter((question) => question.machineId !== request.machineId);
      return questions;
    },
    onMachineInactivityQuestions: () => () => undefined
  } as unknown as typeof window.consensus;
  let renderer!: ReactTestRenderer;
  const render = (): void => {
    const element = (
      <AppNotices
        error={error}
        warnings={warnings.map((text) => ({ key: text, text }))}
        warningScope="chat:c1"
        conversationId="c1"
        crashReportsNotice={crashReportsNotice}
        onDismissCrashReportsNotice={() => { crashReportsNotice = false; calls.push("crash-notice:ok"); }}
        onOpenCrashReportsSetting={() => { crashReportsNotice = false; calls.push("crash-notice:settings"); }}
        setError={(value) => { error = value; calls.push(`error:${value ?? "-"}`); }}
        setWarnings={(update) => { warnings = typeof update === "function" ? update(warnings) : update; }}
        setDismissedWarningKeysByScope={(update) => { dismissed = typeof update === "function" ? update(dismissed) : update; }}
      />
    );
    if (renderer) renderer.update(element); else renderer = create(element);
  };
  act(() => render());
  const button = (label: string) => renderer.root.findAll((node) => node.type === "button" && (node.props["aria-label"] === label || node.props.children === label))[0];
  const click = async (label: string): Promise<void> => {
    await act(async () => { button(label).props.onClick(); });
    act(() => render());
  };
  return { calls, click, button, renderer: () => renderer, state: () => ({ error, warnings, dismissed }) };
}

test("an empty stack renders nothing, and a lone notice has no Dismiss all", () => {
  assert.equal(harness({ warnings: [] }).renderer().toJSON(), null);
  const lone = harness({ warnings: ["Run was interrupted."] });
  assert.equal(lone.button("Dismiss all"), undefined);
  assert.ok(lone.button("Dismiss warning"));
});

test("the error is the first card, above the warnings, and dismisses on its own", async () => {
  const h = harness({ error: "Send failed.", warnings: ["Run was interrupted."] });
  const cards = h.renderer().root.findAll((node) => node.props.className === "app-notice-card");
  const tone = (card: (typeof cards)[number]) => card.findAll((node) => Boolean(node.props.tone))[0]?.props.tone;
  assert.deepEqual(cards.map(tone), ["error", "warning"], "the error card leads the stack");
  await h.click("Dismiss error");
  assert.equal(h.state().error, undefined);
  assert.deepEqual(h.state().warnings, ["Run was interrupted."], "warnings stay until dismissed");
});

test("Dismiss all clears the error and every warning, and remembers the warnings as dismissed", async () => {
  const h = harness({ error: "Send failed.", warnings: ["Run was interrupted.", "Model fell back."] });
  await h.click("Dismiss all");
  assert.equal(h.state().error, undefined);
  assert.deepEqual(h.state().warnings, []);
  assert.deepEqual(h.state().dismissed["chat:c1"], ["Run was interrupted.", "Model fell back."]);
  assert.ok(h.calls.includes("dismiss:Run was interrupted.|Model fell back."));
  assert.equal(h.renderer().toJSON(), null);
});

test("a dismissal that cannot be saved surfaces as an error", async () => {
  const h = harness({ warnings: ["Run was interrupted.", "Model fell back."], dismissFails: true });
  await h.click("Dismiss all");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(h.state().error, "could not save");
});

test("a machine that stopped being used is asked about, survives Dismiss all, and its answer goes to the desktop", async () => {
  const h = harness({ warnings: ["Run was interrupted.", "Model fell back."], questions: [{ machineId: "m1", name: "cloud-box", inactiveDays: 12 }] });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const question = () => h.renderer().root.findAll((node) => node.props["data-testid"] === "machine-inactivity-question")[0];
  const text = (node: ReturnType<typeof question>): string => node.findAll((child) => typeof child.children?.[0] === "string")
    .map((child) => child.children.join("")).join(" ");
  assert.ok(question(), "the question is shown");
  assert.match(text(question()), /Is cloud-box still in use\?/);
  assert.match(text(question()), /12 days/);
  await h.click("Dismiss all");
  assert.ok(question(), "a question waits for an answer; Dismiss all leaves it");
  await h.click("Keep");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.ok(h.calls.includes("answer:m1:keep"));
  assert.equal(question(), undefined);
});

test("Remove is the other answer", async () => {
  const h = harness({ warnings: [], questions: [{ machineId: "m2", name: "old-box", inactiveDays: 30 }] });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await h.click("Remove");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.ok(h.calls.includes("answer:m2:remove"));
  assert.equal(h.renderer().toJSON(), null);
});

test("the reports notice says what is sent and how to turn it off, and either button closes it", async () => {
  assert.equal(harness({ warnings: [] }).renderer().toJSON(), null, "no notice once it was seen");
  const text = (h: ReturnType<typeof harness>): string => h.renderer().root.findAll((node) => node.props["data-testid"] === "crash-reports-notice")
    .flatMap((card) => card.findAll((child) => typeof child.children?.[0] === "string").map((child) => child.children.join("")))
    .join(" ");
  const ok = harness({ warnings: ["Run was interrupted.", "Model fell back."], crashReportsNotice: true });
  assert.match(text(ok), /Error reports and usage statistics are on/);
  assert.match(text(ok), /random ID of this installation/);
  assert.match(text(ok), /Settings → General/);
  await ok.click("Dismiss all");
  assert.match(text(ok), /are on/, "Dismiss all closes warnings, not this notice");
  await ok.click("OK");
  assert.ok(ok.calls.includes("crash-notice:ok"));
  assert.equal(text(ok), "");
  const settings = harness({ warnings: [], crashReportsNotice: true });
  await settings.click("Open Settings");
  assert.ok(settings.calls.includes("crash-notice:settings"));
  assert.equal(settings.renderer().toJSON(), null);
});

function chatFixture(id: string, updatedAt: string, messageIds: string[], running = false): Conversation {
  return {
    id,
    kind: "chat",
    title: id,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt,
    messages: messageIds.map((messageId, index) => ({
      id: messageId,
      role: "user",
      content: messageId,
      createdAt: `2026-12-01T10:0${index}:00.000Z`,
      status: "done"
    })),
    findings: [],
    metadata: running ? { running: true, runId: `run-${id}`, activeRunIds: [`run-${id}`] } : {}
  };
}

test("conversations:updated after queued setConversation(B) keeps B and does not clobber it with A", () => {
  const chatA = chatFixture("chat-a", "2026-12-01T10:01:00.000Z", ["a1"], true);
  const chatB = chatFixture("chat-b", "2026-12-01T10:02:00.000Z", ["b1"]);
  let emitUpdate: ((update: ConversationUpdate) => void) | undefined;
  const accepted: string[][] = [];
  window.consensus = {
    onConversationDeleted: () => () => undefined,
    onReviewProgress: () => () => undefined,
    acknowledgeConversationPage: (_id: string, ids: string[]) => accepted.push(ids),
    onConversationUpdated: (listener: (update: ConversationUpdate) => void) => {
      emitUpdate = listener;
      return () => { emitUpdate = undefined; };
    }
  } as unknown as typeof window.consensus;

  let latestConversation: Conversation | undefined;
  let latestUnread: ReadonlySet<string> = new Set();
  let triggerSetConversation!: (next: Conversation | ((current: Conversation | undefined) => Conversation | undefined)) => void;

  const Probe = (): null => {
    const [conversation, setConversation] = useState<Conversation | undefined>(chatA);
    const [summaries, setSummaries] = useState(() => [
      { id: chatA.id, kind: chatA.kind, title: chatA.title, createdAt: chatA.createdAt, updatedAt: chatA.updatedAt, messageCount: 1, running: true },
      { id: chatB.id, kind: chatB.kind, title: chatB.title, createdAt: chatB.createdAt, updatedAt: chatB.updatedAt, messageCount: 1, running: false }
    ]);
    const [unread, setUnread] = useState<Set<string>>(() => new Set());
    const [, setMessagePage] = useState<AppState["messagePage"]>(undefined);
    const [, setSelectedThreadId] = useState<string | undefined>(undefined);
    const [, setFocusedThreadId] = useState<string | undefined>(undefined);
    const [, setChatAddParticipantDraft] = useState<AppState["chatAddParticipantDraft"]>(undefined);
    const [, setSelectedIds] = useState<Set<string>>(() => new Set());
    const railViewRef = useRef<"chats" | "settings">("chats");
    const lastViewedAtRef = useRef<Record<string, string>>({ "chat-a": "2026-12-01T10:01:00.000Z" });
    const progressLogRef = useRef([]);
    const activityRevisionByConversationRef = useRef<Record<string, number>>({});
    const optimisticMessagesRef = useRef(new Map());

    const appState = {
      conversation,
      setConversation,
      currentRunId: undefined,
      summaries,
      setSummaries,
      sidebarCollapsed: false,
      settings: DEFAULT_SETTINGS,
      railViewRef,
      lastViewedAtRef,
      progressLogRef,
      activityRevisionByConversationRef,
      optimisticMessagesRef,
      setUnreadConversationIds: setUnread,
      setMessagePage,
      setSelectedThreadId,
      setFocusedThreadId,
      setChatAddParticipantDraft,
      setSelectedChatParticipantConfigIds: setSelectedIds,
      clearChatMessageDraft: () => undefined
    } as unknown as AppState;

    useAppEffects(appState, async () => undefined, async () => undefined);
    latestConversation = conversation;
    latestUnread = unread;
    triggerSetConversation = setConversation;
    return null;
  };

  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(<Probe />); });
  assert.equal(latestConversation?.id, "chat-a");
  assert.ok(emitUpdate);

  // Queue switching to chat B and immediately deliver an update for chat A before React renders.
  act(() => {
    triggerSetConversation(chatB);
    emitUpdate!({
      ...chatFixture("chat-a", "2026-12-01T10:05:00.000Z", ["a1", "a2"], true)
    });
  });

  assert.equal(latestConversation?.id, "chat-b", "B must stay active when an update for A arrives before render");
  assert.ok(latestUnread.has("chat-a"), "A's background update must still be marked unread");

  // Queue an older-page prepend on chat B, then deliver a delta update for chat B before React renders.
  act(() => {
    triggerSetConversation((current) =>
      current
        ? {
            ...current,
            messages: [
              { id: "b0", role: "user", content: "b0", createdAt: "2026-12-01T09:59:00.000Z", status: "done" },
              ...current.messages
            ]
          }
        : current
    );
    emitUpdate!({
      ...chatFixture("chat-b", "2026-12-01T10:06:00.000Z", ["b2"]),
      messageDelta: { totalMessages: 3, tailCount: 1, removedIds: [] }
    });
  });

  assert.deepEqual(
    latestConversation?.messages.map((message) => message.id),
    ["b0", "b1", "b2"],
    "a delta update arriving before render must preserve a queued older-page prepend"
  );
  // Both edits land before one render. Acknowledge only what actually made
  // it into the committed view, and only after React finished the batch.
  act(() => {
    for (const id of ["between-one", "between-two"]) {
      emitUpdate!({ ...chatFixture("chat-b", "2026-12-01T10:07:00.000Z", [id, "b2"]),
        messageDelta: { totalMessages: 5, tailCount: 1, removedIds: [] } });
    }
    assert.deepEqual(accepted, []);
  });
  assert.deepEqual(accepted, [["between-one", "between-two"]]);
  act(() => { renderer.unmount(); });
});
