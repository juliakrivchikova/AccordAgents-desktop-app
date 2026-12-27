import assert from "node:assert/strict";
import { act as domAct, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildSessionsViewIndex, memberSessionMessages } from "../../../shared/mainSession";
import type { AppSettings, ChatMessage } from "../../../shared/types";
import { ChatMemberComposerControls, type ChatModelAccessPatch } from "./chat-model-access-picker";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { ChatMemberSessionPanel } from "./chat-member-session-panel";
import type { ChatParticipantRosterStatus } from "./chat-roster-status";
import { DREW, GERA, MAIN, PARTICIPANTS, TAYLOR, sessionsMessages, disclosure } from "./chat-sessions-fixtures.test";

export const noop = (): void => undefined;
// A click as the DOM gives it; tooltip triggers read it.
export const click = { defaultPrevented: false, preventDefault: noop, stopPropagation: noop };
export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
export const byTestId = (id: string) => (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === id;
/** Opens every provider row of the side panel's Agents, as a click on each does. */
export const openProviders = (root: ReactTestInstance): void => {
  for (const toggle of root.findAll(byTestId("chat-subagent-toggle"))) {
    if (!toggle.props["aria-expanded"]) act(() => toggle.props.onClick());
  }
};

export const STATUSES = new Map<string, ChatParticipantRosterStatus>([[DREW.id, "running"], [GERA.id, "idle"], [TAYLOR.id, "pending"]]);
export const SETTINGS = { chatRoleConfigs: [], chatSavedPrompts: [], chatParticipantConfigs: [], cliProviderHosts: [] } as unknown as AppSettings;

// jsdom gives the composer a document; the bridge answers nothing, and its
// subscriptions (onSomething) hand back a way to stop listening.
(globalThis as { window?: Window }).window ??= globalThis as unknown as Window;
(window as unknown as { consensus: unknown }).consensus = new Proxy({}, {
  get: (_target, name) => (String(name).startsWith("on") ? () => noop : async () => undefined)
});

/** A live (not read-only) member's session, as the right panel gives it. */
export function renderLiveSession(extra: Partial<Parameters<typeof ChatMemberSessionPanel>[0]>): ReturnType<typeof create> {
  const messages = sessionsMessages();
  const index = buildSessionsViewIndex(messages, MAIN.id);
  const messageProps = (message: ChatMessage) => ({
    activityDisclosure: disclosure(), message, conversationId: "chat-sessions", participants: PARTICIPANTS, participantStatusById: STATUSES, busy: false,
    onApproveMentions: noop, onRejectMentions: noop, onRespondToChoice: noop, onToggleReaction: noop
  });
  const sharedNode = document.createElement("textarea");
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMemberSessionPanel
          member={DREW} title="Task for drew" detail="Codex CLI" readOnly={false} mainSessionId={MAIN.id} status="running"
          runIds={["run-drew", "run-drew-queued"]} messages={memberSessionMessages(messages, DREW.id, index)} messageProps={messageProps} appSettings={SETTINGS}
          conversationId="chat-sessions" busy={false} hasOlderMessages={false} olderMessagesLoading={false} onLoadOlderMessages={noop}
          onSend={async () => true} onStopRuns={noop} onBack={noop} onClose={noop}
          {...extra}
        />
      </TooltipProvider>,
      { createNodeMock: () => sharedNode }
    );
  });
  return renderer!;
}

export const sessionHead = (root: ReactTestInstance): ReactTestInstance =>
  root.find((node) => typeof node.type === "string" && typeof node.props.className === "string" && node.props.className.includes("chat-member-session-head"));

export function renderSession(extra: Partial<Parameters<typeof ChatMemberSessionPanel>[0]>): ReturnType<typeof create> {
  const messages = sessionsMessages();
  const index = buildSessionsViewIndex(messages, MAIN.id);
  const messageProps = (message: ChatMessage) => ({
    activityDisclosure: disclosure(), message, conversationId: "chat-sessions", participants: PARTICIPANTS, participantStatusById: STATUSES, busy: false,
    onApproveMentions: noop, onRejectMentions: noop, onRespondToChoice: noop, onToggleReaction: noop
  });
  const sharedNode = document.createElement("textarea");
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ChatMemberSessionPanel
          member={{ id: GERA.id }} title="Task for gera" detail="No longer in this chat" readOnly mainSessionId={MAIN.id} status="done"
          runIds={["run-gera"]} messages={memberSessionMessages(messages, GERA.id, index)} messageProps={messageProps} appSettings={SETTINGS}
          conversationId="chat-sessions" busy={false} hasOlderMessages={false} olderMessagesLoading={false} onLoadOlderMessages={noop}
          onSend={async () => true} onStopRuns={noop} onBack={noop} onClose={noop}
          {...extra}
        />
      </TooltipProvider>,
      { createNodeMock: () => sharedNode }
    );
  });
  return renderer!;
}

export const CODEX_CATALOG = {
  kind: "codex-cli", authoritative: true, fetchedAt: "2026-11-21T00:00:00.000Z",
  models: [
    { id: "gpt-5.5", label: "GPT-5.5", recommended: true, source: "cli", supportedReasoningEfforts: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "xhigh", label: "Extra high" }] },
    { id: "gpt-5.5-mini", label: "GPT-5.5 mini", source: "cli", supportedReasoningEfforts: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }] }
  ]
};

export async function openMenu(root: ReactTestInstance, testId: string): Promise<void> {
  await act(async () => { root.find(byTestId(testId)).props.onClick(); });
}

export async function renderPicker(value: Parameters<typeof ChatMemberComposerControls>[0]["value"], onChange: (patch: ChatModelAccessPatch) => unknown, extra: Record<string, unknown> = {}, bridge: Record<string, unknown> = {}) {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = { listProviderModels: async () => CODEX_CATALOG, listMachines: async () => ({ machines: [] }), ...bridge };
  let renderer: ReturnType<typeof create> | undefined;
  await act(async () => {
    renderer = create(<TooltipProvider><ChatMemberComposerControls value={value} onChange={onChange} runsOn={{}} {...extra} /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { root: renderer!.root, done: () => { act(() => renderer!.unmount()); host.consensus = previous; } };
}

/** Mounts into the jsdom document with react-dom: the kit select (Radix)
 *  renders its list in a portal, which react-test-renderer cannot hold. */
export async function mountDom(element: ReactElement): Promise<{ host: HTMLElement; done: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => { root.render(element); await new Promise((resolve) => setTimeout(resolve, 0)); });
  return { host, done: async () => { await domAct(async () => { root.unmount(); }); host.remove(); } };
}

export const byTestIdInDom = <T extends HTMLElement>(id: string): T | null => document.querySelector<T>(`[data-testid="${id}"]`);

/** Opens a kit select and picks the option with this text, as the keyboard
 *  does (Radix opens and selects on Enter). */
export async function chooseInDom(trigger: HTMLElement, label: string): Promise<void> {
  await domAct(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((item) => item.textContent?.trim() === label);
  assert.ok(option, `"${label}" is offered`);
  await domAct(async () => { option.focus(); option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

/** Opens a kit DropdownMenu via keyboard Enter on its trigger. */
export async function openDropdownInDom(trigger: HTMLElement): Promise<void> {
  await domAct(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

/** Opens a kit DropdownMenuSub via keyboard ArrowRight on its sub-trigger. */
export async function openSubmenuInDom(subTrigger: HTMLElement): Promise<void> {
  await domAct(async () => { subTrigger.focus(); subTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  await domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

/** Selects a Radix DropdownMenuItem in jsdom. */
export async function clickInDom(element: HTMLElement): Promise<void> {
  await domAct(async () => { element.click(); });
  await domAct(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}
