// New chat's Accord button (the User, 2026-12-03): Accord is a new chat's
// first action. The window lists the CLIs ready here as new agents, the main
// session's own CLI last and unchecked, as an open chat's window does.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import type { AgentHealth, AppSettings, ChatParticipant, ChatProviderKind } from "../../../shared/types";
import { resetMemberModelCatalogs } from "./chat-member-model-name";
import { NewChatAccordButton } from "./new-chat-accord";

const MAIN: ChatParticipant = {
  id: "__new-chat-main-session__", handle: "main", roleConfigId: "main-session", kind: "claude-code", model: "haiku",
  agentMode: "default", permissions: defaultChatAgentPermissions()
};
const ready = (kind: ChatProviderKind): AgentHealth => ({
  kind, label: kind, installed: true, detection: "detected", runnable: "ready", authentication: "ready", lastCheckedAt: new Date().toISOString()
});
const SETTINGS = {
  providers: [{ kind: "claude-code", label: "Claude Code", enabled: true }, { kind: "codex-cli", label: "Codex", enabled: true }],
  cliProviderHosts: []
} as unknown as AppSettings;

test("New chat's Accord button opens the window for the main session it will make: the CLIs ready here, its own last and unchecked", async () => {
  const page = window as unknown as { consensus?: unknown };
  const previous = page.consensus;
  resetMemberModelCatalogs();
  page.consensus = {
    listProviderModels: async () => undefined,
    listMachines: async () => ({ machines: [], status: [] }),
    getCliStartDefaults: async () => ({})
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = async (main: ChatParticipant | undefined): Promise<void> => {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <NewChatAccordButton main={main} agents={[ready("claude-code"), ready("codex-cli")]} settings={SETTINGS} busy={false}
            participantRoleLabel={() => "Main session"} onStart={async () => false} />
        </TooltipProvider>
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  };
  const button = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>("[data-testid=new-chat-accord-button]")!;
  try {
    await render(undefined);
    assert.equal(button().disabled, true, "no CLI ready: no main session, no Accord");
    await render(MAIN);
    assert.equal(button().disabled, false);
    await act(async () => { button().click(); });
    const rows = [...document.querySelectorAll<HTMLElement>("[data-testid=chat-accord-new-agent]")];
    assert.deepEqual(rows.map((row) => row.dataset.providerKind), ["codex-cli", "claude-code"]);
    assert.deepEqual(rows.map((row) => row.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked), [true, false]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    page.consensus = previous;
  }
});
