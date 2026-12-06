import { act, create, type ReactTestInstance } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultChatAgentPermissions } from "../../../shared/agentPermissions";
import type { ChatParticipant } from "../../../shared/types";
import { ChatMemberComposerControls, type ChatModelAccessPatch } from "./chat-model-access-picker";
import { resetMemberModelCatalogs } from "./chat-member-model-name";

export const noop = (): void => undefined;
export const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
export const byTestId = (id: string) => (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === id;

export const CODEX: ChatParticipant = {
  id: "p-codex", handle: "codex", roleConfigId: "r", kind: "codex-cli", agentMode: "default",
  permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true, cliApprovals: true }
};

export async function renderControls(value: ChatParticipant, onChange: (patch: ChatModelAccessPatch) => unknown, bridge: Record<string, unknown> = {}) {
  const host = window as unknown as { consensus?: unknown };
  const previous = host.consensus;
  resetMemberModelCatalogs();
  host.consensus = {
    listProviderModels: async () => ({ kind: "codex-cli", authoritative: true, fetchedAt: "t", models: [{ id: "gpt-6-luna", label: "GPT-6-Luna", recommended: true, source: "cli" }] }),
    listMachines: async () => ({ machines: [], status: [] }),
    ...bridge
  };
  let renderer: ReturnType<typeof create> | undefined;
  await act(async () => {
    renderer = create(<TooltipProvider><ChatMemberComposerControls value={value} onChange={onChange} runsOn={{}} /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { root: renderer!.root, done: () => { act(() => renderer!.unmount()); host.consensus = previous; } };
}
