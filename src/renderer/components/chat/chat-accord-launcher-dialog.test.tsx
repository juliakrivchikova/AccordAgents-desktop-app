// The Accord window (the User, 2026-12-03): what she typed and chose stays
// while the chat updates (every update brings new arrays of the same
// members); the main session's own CLI is the last new agent, unchecked, and
// choosing its model checks it; the model menu works inside the modal window
// and Escape there closes only the menu.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import type { ChatParticipant, ChatProviderKind, EffectiveSubagentProvider, ProviderModelCatalog } from "../../../shared/types";
import { ChatAccordLauncherDialog, type ChatAccordLauncherPayload } from "./chat-accord-launcher-dialog";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { readAccordLauncherPreferences } from "../../app/storage";

const MAIN: ChatParticipant = {
  id: "main-id", handle: "main", roleConfigId: "main-session", kind: "claude-code", model: "claude-opus-5-5", reasoningEffort: "xhigh",
  agentMode: "default", permissions: defaultChatAgentPermissions()
};
const DREW: ChatParticipant = { ...MAIN, id: "drew-id", handle: "drew", roleConfigId: "generic", kind: "codex-cli", model: undefined, reasoningEffort: undefined };
const agent = (kind: ChatProviderKind): EffectiveSubagentProvider => ({ kind, modelFrom: "default", effortFrom: "default" });

const CATALOGS: Partial<Record<ChatProviderKind, ProviderModelCatalog>> = {
  "claude-code": {
    kind: "claude-code", authoritative: true, fetchedAt: "t",
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", recommended: true, source: "cli", supportedReasoningEfforts: [{ id: "high", label: "High" }, { id: "xhigh", label: "Extra High" }] },
      { id: "claude-fable-5-2", label: "Fable 5.2", source: "cli", supportedReasoningEfforts: [{ id: "high", label: "High" }, { id: "xhigh", label: "Extra High" }] }
    ]
  },
  "gemini-cli": { kind: "gemini-cli", authoritative: true, fetchedAt: "t", models: [{ id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)", recommended: true, source: "cli" }] }
} as Partial<Record<ChatProviderKind, ProviderModelCatalog>>;

const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); };
const q = <T extends Element = HTMLElement>(selector: string): T | null => document.querySelector<T>(selector);
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];

test("the Accord window keeps what she typed and chose over the chat's updates; the main session's CLI is last, unchecked, and its model choice checks it", async () => {
  const page = window as unknown as { consensus?: unknown };
  const previous = page.consensus;
  resetMemberModelCatalogs();
  window.localStorage.clear();
  page.consensus = {
    listProviderModels: async (kind: ChatProviderKind) => CATALOGS[kind],
    listMachines: async () => ({ machines: [], status: [] }),
    getCliStartDefaults: async () => ({})
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const started: ChatAccordLauncherPayload[] = [];
  const opens: boolean[] = [];
  const render = async (participants: ChatParticipant[], providers: EffectiveSubagentProvider[]): Promise<void> => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <ChatAccordLauncherDialog open participants={participants} providers={providers} mainSession={MAIN} participantRoleLabel={() => "Member"}
            onOpenChange={(open) => opens.push(open)} onStart={async (payload) => { started.push(payload); return false; }} />
        </TooltipProvider>
      );
    });
    await settle();
  };
  const agentRow = (kind: ChatProviderKind): HTMLElement => q(`[data-testid="chat-accord-new-agent"][data-provider-kind="${kind}"]`)!;
  const checked = (label: string): boolean => q<HTMLInputElement>(`input[aria-label="Select ${label}"]`)!.checked;
  try {
    await render([MAIN, DREW], [agent("claude-code"), agent("gemini-cli")]);
    assert.deepEqual(all("[data-testid=chat-accord-new-agent]").map((row) => row.dataset.providerKind), ["gemini-cli", "claude-code"], "the main session's CLI last");
    assert.equal(checked("Claude Code"), false, "unchecked by default");
    assert.equal(checked("Antigravity"), true);
    assert.equal(checked("@drew"), true);
    // As delegation gives it: the main session's own model and effort for its CLI's agent.
    assert.equal(agentRow("claude-code").querySelector("[data-testid=chat-accord-new-agent-pickers-model]")?.textContent, "Opus 5.5");
    assert.equal(agentRow("claude-code").querySelector("[data-testid=chat-accord-new-agent-pickers-effort]")?.textContent, "Extra High");
    // Antigravity's effort is in its model's name: no effort control.
    assert.equal(agentRow("gemini-cli").querySelector("[data-testid=chat-accord-new-agent-pickers-effort]"), null);

    // She types a subject and unchecks a member and an agent.
    const subject = q<HTMLTextAreaElement>("[data-testid=chat-accord-subject]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(subject, "Как хранить вложения на сервере");
      subject.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { q<HTMLInputElement>("input[aria-label=\"Select @drew\"]")!.click(); });
    await act(async () => { q<HTMLInputElement>("input[aria-label=\"Select Antigravity\"]")!.click(); });
    // The chat updates: the same members and agents, new arrays and objects.
    await render([{ ...MAIN }, { ...DREW }], [agent("claude-code"), agent("gemini-cli")]);
    await render([{ ...MAIN }, { ...DREW }], [agent("claude-code"), agent("gemini-cli")]);
    assert.equal(q<HTMLTextAreaElement>("[data-testid=chat-accord-subject]")!.value, "Как хранить вложения на сервере", "the subject stays");
    assert.equal(checked("@drew"), false, "the member she unchecked stays unchecked");
    assert.equal(checked("Antigravity"), false, "the agent she unchecked stays unchecked");

    // Fable chosen for Claude Code checks it; the effort shown stays.
    const dialog = q("[role=dialog]")!;
    await act(async () => { agentRow("claude-code").querySelector<HTMLButtonElement>("[data-testid=chat-accord-new-agent-pickers-model]")!.click(); });
    await settle();
    const menu = q("[data-testid=chat-accord-new-agent-pickers-model-menu]");
    assert.ok(menu && dialog.contains(menu), "the menu is laid over the modal window, inside it");
    // Escape in the menu closes the menu, not the window.
    await act(async () => { menu!.querySelector<HTMLElement>("[role=menuitemradio]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await settle();
    assert.equal(q("[data-testid=chat-accord-new-agent-pickers-model-menu]"), null, "the menu closed");
    assert.ok(q("[role=dialog]"), "the window stays");
    assert.deepEqual(opens, [], "the window was not asked to close");
    await act(async () => { agentRow("claude-code").querySelector<HTMLButtonElement>("[data-testid=chat-accord-new-agent-pickers-model]")!.click(); });
    await settle();
    const fable = all("[data-testid=chat-model-option]").find((item) => item.dataset.value === "claude-fable-5-2")!;
    await act(async () => { fable.click(); });
    await settle();
    assert.equal(checked("Claude Code"), true, "choosing its model checks it");
    assert.equal(agentRow("claude-code").querySelector("[data-testid=chat-accord-new-agent-pickers-model]")?.textContent, "Fable 5.2");
    assert.equal(agentRow("claude-code").querySelector("[data-testid=chat-accord-new-agent-pickers-effort]")?.textContent, "Extra High");

    await act(async () => { q<HTMLButtonElement>("[data-testid=chat-accord-start]")!.click(); });
    await settle();
    assert.deepEqual(started, [{
      facilitatorParticipantId: "main-id",
      targetParticipantIds: [],
      targetProviderKinds: ["claude-code"],
      targetProviderChoices: [{ kind: "claude-code", model: "claude-fable-5-2", reasoningEffort: "xhigh" }],
      subject: "Как хранить вложения на сервере"
    }]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    page.consensus = previous;
  }
});

test("a start that leaves the screen (New chat opens the chat it made) still keeps the subject among the recent ones", async () => {
  const page = window as unknown as { consensus?: unknown };
  const previous = page.consensus;
  resetMemberModelCatalogs();
  window.localStorage.clear();
  page.consensus = {
    listProviderModels: async (kind: ChatProviderKind) => CATALOGS[kind],
    listMachines: async () => ({ machines: [], status: [] }),
    getCliStartDefaults: async () => ({})
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <ChatAccordLauncherDialog open participants={[MAIN]} providers={[agent("gemini-cli")]} mainSession={MAIN} participantRoleLabel={() => "Member"}
            onOpenChange={() => undefined}
            onStart={async () => { root.render(<TooltipProvider><div /></TooltipProvider>); return true; }} />
        </TooltipProvider>
      );
    });
    await settle();
    const subject = q<HTMLTextAreaElement>("[data-testid=chat-accord-subject]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(subject, "Pick the database");
      subject.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { q<HTMLButtonElement>("[data-testid=chat-accord-start]")!.click(); });
    await settle();
    assert.equal(q("[data-testid=chat-accord-dialog]"), null, "the window left with the screen");
    assert.deepEqual(readAccordLauncherPreferences().subjects, ["Pick the database"]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    page.consensus = previous;
  }
});
